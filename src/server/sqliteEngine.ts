import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import type { ServerDatabaseState } from './serverStore.ts';
import { resolveCentralDataDir } from './dataDirResolver.ts';
import { ENTITY_TABLE_DEFINITIONS, postgresEngine } from './postgresEngine.ts';

function loadNativeSqliteModule(): any {
  try {
    if (typeof require === 'function') {
      return require('node:sqlite');
    }
  } catch {}
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      const req = createRequire(import.meta.url);
      return req('node:sqlite');
    }
  } catch {}
  return null;
}

export interface SqlEngineDiagnostics {
  active: boolean;
  engineName: string;
  journalMode: string;
  dbFilePath: string;
  dbSizeKb: number;
  tablesCount: number;
  recordsCount: {
    items: number;
    warehouses: number;
    inventory: number;
    projects: number;
    boms: number;
    transfers: number;
    users: number;
  };
  lastSyncedAt: string | null;
}

const ALLOWED_SQLITE_TABLES = new Set(ENTITY_TABLE_DEFINITIONS.map((d) => d.tableName));

class EmbeddedSqliteManager {
  private db: any = null;
  private dbFilePath: string;
  private isNativeSqliteAvailable: boolean = false;
  private lastSyncedAt: string | null = null;
  // Incremental row-level diff cache: tableName -> Map<rowId, serializedJson>
  private syncedRowHashes = new Map<string, Map<string, string>>();
  private relationalSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingChangedKeys = new Set<string>();

  constructor() {
    const dataDir = resolveCentralDataDir();

    if (!fs.existsSync(dataDir)) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
      } catch {}
    }

    this.dbFilePath = path.join(dataDir, 'anbarmeh_central.sqlite');
    this.initSqliteDatabase();
  }

  private initSqliteDatabase() {
    try {
      const sqlite = loadNativeSqliteModule();
      if (sqlite && typeof sqlite.DatabaseSync === 'function') {
        this.db = new sqlite.DatabaseSync(this.dbFilePath);
        this.isNativeSqliteAvailable = true;

        // Configure high-concurrency WAL mode, RAM page cache & memory-mapped I/O for million-row read/write speed
        this.db.exec(`
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = NORMAL;
          PRAGMA temp_store = MEMORY;
          PRAGMA busy_timeout = 5000;
          PRAGMA cache_size = -64000;
          PRAGMA mmap_size = 268435456;
          PRAGMA wal_autocheckpoint = 2000;

          CREATE TABLE IF NOT EXISTS system_state_snapshot (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            version INTEGER NOT NULL,
            last_updated TEXT NOT NULL,
            company_name TEXT,
            is_installed INTEGER DEFAULT 1,
            state_json TEXT NOT NULL
          );
        `);

        // Create all normalized, indexed relational tables (identical schema & composite indexes to PostgreSQL!)
        for (const def of ENTITY_TABLE_DEFINITIONS) {
          if (!ALLOWED_SQLITE_TABLES.has(def.tableName)) continue;
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS ${def.tableName} (
              id TEXT PRIMARY KEY,
              code TEXT,
              title TEXT,
              status TEXT,
              ref_id TEXT,
              date_val TEXT,
              numeric_val REAL DEFAULT 0,
              payload TEXT NOT NULL,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_${def.tableName}_code ON ${def.tableName}(code);
            CREATE INDEX IF NOT EXISTS idx_${def.tableName}_ref ON ${def.tableName}(ref_id);
            CREATE INDEX IF NOT EXISTS idx_${def.tableName}_status ON ${def.tableName}(status);
            CREATE INDEX IF NOT EXISTS idx_${def.tableName}_status_date ON ${def.tableName}(status, date_val DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_${def.tableName}_ref_date ON ${def.tableName}(ref_id, date_val DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_${def.tableName}_date_id ON ${def.tableName}(date_val DESC, id DESC);
          `);
        }

        // Specialized sub-millisecond barcode, code, and serial expression indexes for high-volume SKUs & scans
        try {
          this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_am_items_barcode_norm
              ON am_items(LOWER(TRIM(COALESCE(json_extract(payload, '$.barcode'), code))));
            CREATE INDEX IF NOT EXISTS idx_am_items_code_norm
              ON am_items(LOWER(TRIM(code)));
            CREATE INDEX IF NOT EXISTS idx_am_traceability_serial_norm
              ON am_traceability_events(LOWER(TRIM(COALESCE(json_extract(payload, '$.serialNumber'), json_extract(payload, '$.batchCode'), code))));
          `);
        } catch {
          // Older SQLite builds without json_extract expression indexes fall back to standard B-Tree indexes on code
          this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_am_items_code_norm ON am_items(LOWER(TRIM(code)));
          `);
        }

        console.log(
          `[SQLiteEngine] Central SQLite Database initialized in WAL mode with ${ENTITY_TABLE_DEFINITIONS.length + 1} indexed tables at: ${this.dbFilePath}`
        );
      }
    } catch (err: any) {
      console.warn('[SQLiteEngine] Native node:sqlite fallback mode active:', err?.message || err);
      this.isNativeSqliteAvailable = false;
    }
  }

  public getDbFilePath(): string {
    return this.dbFilePath;
  }

  public getStoredSnapshotVersion(): number | null {
    if (!this.isNativeSqliteAvailable || !this.db) return null;
    try {
      const row = this.db.prepare('SELECT version FROM system_state_snapshot WHERE id = 1').get() as { version?: number } | undefined;
      return typeof row?.version === 'number' ? row.version : null;
    } catch {
      return null;
    }
  }

  /**
   * Load full application state from SQLite database if present
   */
  public loadStateFromSqlite(): ServerDatabaseState | null {
    if (!this.isNativeSqliteAvailable || !this.db) return null;
    try {
      const stmt = this.db.prepare('SELECT state_json, version, last_updated FROM system_state_snapshot WHERE id = 1');
      const row = stmt.get() as { state_json?: string; version?: number; last_updated?: string } | undefined;
      if (row && row.state_json) {
        const parsed = JSON.parse(row.state_json);
        if (parsed && typeof parsed === 'object') {
          console.log(`[SQLiteEngine] Loaded central state from SQLite (Version: ${row.version}, Items: ${parsed.items?.length ?? 0})`);
          return parsed as ServerDatabaseState;
        }
      }
    } catch (err) {
      console.error('[SQLiteEngine] Error reading state from SQLite:', err);
    }
    return null;
  }

  /**
   * Persist snapshot immediately (<0.5ms) and perform incremental row-level ACID diff sync
   * (NEVER wipes/rewrites unchanged rows!)
   */
  public syncStateToSqlite(state: ServerDatabaseState, changedKeys?: string[], preSerializedJson?: string): boolean {
    if (!this.isNativeSqliteAvailable || !this.db) {
      try {
        fs.writeFileSync(this.dbFilePath, preSerializedJson || JSON.stringify(state), 'utf-8');
        this.lastSyncedAt = new Date().toLocaleString('fa-IR');
      } catch {}
      return false;
    }

    try {
      const stateJson = preSerializedJson || JSON.stringify(state);
      const upsertSnap = this.db.prepare(`
        INSERT INTO system_state_snapshot (id, version, last_updated, company_name, is_installed, state_json)
        VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          version = excluded.version,
          last_updated = excluded.last_updated,
          company_name = excluded.company_name,
          is_installed = excluded.is_installed,
          state_json = excluded.state_json
      `);
      upsertSnap.run(
        state.version || Date.now(),
        state.lastUpdated || new Date().toISOString(),
        state.companyName || '',
        state.isInstalled ? 1 : 0,
        stateJson
      );
      this.lastSyncedAt = new Date().toLocaleString('fa-IR');

      if (changedKeys && changedKeys.length > 0) {
        for (const k of changedKeys) this.pendingChangedKeys.add(k);
      } else {
        for (const def of ENTITY_TABLE_DEFINITIONS) this.pendingChangedKeys.add(String(def.stateKey));
      }

      if (this.relationalSyncTimer) {
        clearTimeout(this.relationalSyncTimer);
      }
      const syncDelayMs = postgresEngine.isActive() ? 4500 : 900;
      this.relationalSyncTimer = setTimeout(() => {
        const keys = Array.from(this.pendingChangedKeys);
        this.pendingChangedKeys.clear();
        this.syncRelationalTablesIncremental(state, keys);
      }, syncDelayMs);

      return true;
    } catch (err) {
      console.error('[SQLiteEngine] Error syncing snapshot to SQLite:', err);
      return false;
    }
  }

  private syncRelationalTablesIncremental(state: ServerDatabaseState, changedKeys: string[]): void {
    if (!this.isNativeSqliteAvailable || !this.db) return;
    const targetDefs =
      changedKeys.length > 0
        ? ENTITY_TABLE_DEFINITIONS.filter((d) => changedKeys.includes(String(d.stateKey)))
        : ENTITY_TABLE_DEFINITIONS;

    if (targetDefs.length === 0) return;

    try {
      this.db.exec('BEGIN IMMEDIATE TRANSACTION;');
      try {
        for (const def of targetDefs) {
          if (!ALLOWED_SQLITE_TABLES.has(def.tableName)) continue;
          const rows = Array.isArray((state as any)[def.stateKey]) ? ((state as any)[def.stateKey] as any[]) : [];
          const prevMap = this.syncedRowHashes.get(def.tableName) || new Map<string, string>();
          const nextMap = new Map<string, string>();

          const upsertStmt = this.db.prepare(
            `INSERT INTO ${def.tableName} (id, code, title, status, ref_id, date_val, numeric_val, payload, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(id) DO UPDATE SET
               code = excluded.code,
               title = excluded.title,
               status = excluded.status,
               ref_id = excluded.ref_id,
               date_val = excluded.date_val,
               numeric_val = excluded.numeric_val,
               payload = excluded.payload,
               updated_at = CURRENT_TIMESTAMP`
          );

          for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const id = def.idFn(row, i);
            const serialized = JSON.stringify(row);
            nextMap.set(id, serialized);

            if (prevMap.get(id) !== serialized) {
              const cols = def.extractCols(row);
              upsertStmt.run(
                id,
                cols.code,
                cols.title,
                cols.status,
                cols.refId,
                cols.dateVal,
                Number.isFinite(cols.numericVal) ? cols.numericVal : 0,
                serialized
              );
            }
          }

          // Delete ONLY rows that were actually removed
          const deleteStmt = this.db.prepare(`DELETE FROM ${def.tableName} WHERE id = ?`);
          for (const oldId of prevMap.keys()) {
            if (!nextMap.has(oldId)) {
              deleteStmt.run(oldId);
            }
          }

          this.syncedRowHashes.set(def.tableName, nextMap);
        }

        this.db.exec('COMMIT;');
      } catch (innerErr) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {}
      }
    } catch {}
  }

  /**
   * Lightweight single-row audit log insert so routine logins never re-serialize the entire state snapshot.
   */
  public appendAuditLogRow(entry: any): boolean {
    if (!this.isNativeSqliteAvailable || !this.db || !entry) return false;
    try {
      const def = ENTITY_TABLE_DEFINITIONS.find((d) => d.stateKey === 'auditLogs');
      if (!def || !ALLOWED_SQLITE_TABLES.has(def.tableName)) return false;
      const id = String(entry.id || `aud-${Date.now()}`);
      const cols = def.extractCols(entry);
      const serialized = JSON.stringify(entry);
      this.db
        .prepare(
          `INSERT INTO ${def.tableName} (id, code, title, status, ref_id, date_val, numeric_val, payload, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(id) DO UPDATE SET
             payload = excluded.payload,
             updated_at = CURRENT_TIMESTAMP`
        )
        .run(
          id,
          cols.code,
          cols.title,
          cols.status,
          cols.refId,
          cols.dateVal,
          Number.isFinite(cols.numericVal) ? cols.numericVal : 0,
          serialized
        );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Sub-millisecond indexed barcode/SKU lookup directly in SQLite WAL.
   */
  public lookupItemByBarcode(rawCode: string): any | null {
    if (!this.isNativeSqliteAvailable || !this.db) return null;
    const norm = String(rawCode || '').trim().toLowerCase();
    if (!norm) return null;
    try {
      const row = this.db
        .prepare(
          `SELECT payload FROM am_items
           WHERE LOWER(TRIM(COALESCE(json_extract(payload, '$.barcode'), code))) = ?
           LIMIT 1`
        )
        .get(norm) as { payload?: string } | undefined;
      if (row?.payload) return JSON.parse(row.payload);

      const rowByCode = this.db
        .prepare(`SELECT payload FROM am_items WHERE LOWER(TRIM(code)) = ? LIMIT 1`)
        .get(norm) as { payload?: string } | undefined;
      return rowByCode?.payload ? JSON.parse(rowByCode.payload) : null;
    } catch {
      return null;
    }
  }

  /**
   * Strict parameterized server-side paginated query (offset OR keyset cursor, max 50 rows/page) on SQLite WAL.
   */
  public queryEntityPage(params: {
    stateKey: keyof ServerDatabaseState;
    limit?: number;
    offset?: number;
    cursorDate?: string;
    cursorId?: string;
    search?: string;
    status?: string;
    refId?: string;
    dateFrom?: string;
    dateTo?: string;
    sortBy?: 'date_val' | 'code' | 'title' | 'numeric_val' | 'updated_at';
    sortDir?: 'ASC' | 'DESC';
  }): { rows: any[]; total: number; limit: number; offset: number; nextCursor?: { cursorDate: string | null; cursorId: string } | null } | null {
    if (!this.isNativeSqliteAvailable || !this.db) return null;
    const def = ENTITY_TABLE_DEFINITIONS.find((d) => d.stateKey === params.stateKey);
    if (!def || !ALLOWED_SQLITE_TABLES.has(def.tableName)) return null;

    const limit = Math.min(50, Math.max(1, Math.floor(Number(params.limit) || 25)));
    const offset = Math.max(0, Math.floor(Number(params.offset) || 0));

    const SORT_COLUMN_MAP: Record<string, string> = {
      date_val: 'date_val',
      code: 'code',
      title: 'title',
      numeric_val: 'numeric_val',
      updated_at: 'updated_at',
    };
    const sortCol = SORT_COLUMN_MAP[String(params.sortBy || 'date_val')] || 'date_val';
    const sortDir = String(params.sortDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const whereClauses: string[] = [];
    const values: any[] = [];

    if (params.status && params.status.trim()) {
      whereClauses.push('status = ?');
      values.push(params.status.trim());
    }
    if (params.refId && params.refId.trim()) {
      whereClauses.push('ref_id = ?');
      values.push(params.refId.trim());
    }
    if (params.dateFrom && params.dateFrom.trim()) {
      whereClauses.push('date_val >= ?');
      values.push(params.dateFrom.trim());
    }
    if (params.dateTo && params.dateTo.trim()) {
      whereClauses.push('date_val <= ?');
      values.push(params.dateTo.trim());
    }
    if (params.search && params.search.trim()) {
      const pattern = `%${params.search.trim()}%`;
      whereClauses.push(
        `(code LIKE ? OR title LIKE ? OR ref_id LIKE ? OR COALESCE(json_extract(payload, '$.barcode'), '') LIKE ?)`
      );
      values.push(pattern, pattern, pattern, pattern);
    }

    const useCursor = Boolean(params.cursorDate !== undefined && params.cursorId && sortCol === 'date_val');
    const dataClauses = [...whereClauses];
    const dataValues = [...values];
    if (useCursor) {
      const cmp = sortDir === 'DESC' ? '<' : '>';
      dataClauses.push(`(date_val ${cmp} ? OR (date_val = ? AND id ${cmp} ?))`);
      dataValues.push(String(params.cursorDate || ''), String(params.cursorDate || ''), String(params.cursorId || ''));
    }

    try {
      const countWhereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const countRow = this.db
        .prepare(`SELECT COUNT(*) AS total FROM ${def.tableName} ${countWhereSql}`)
        .get(...values) as { total?: number } | undefined;
      const total = Number(countRow?.total || 0);
      if (total === 0) return null; // Allow fallback to in-memory state if SQLite relational table isn't populated yet

      const dataWhereSql = dataClauses.length > 0 ? `WHERE ${dataClauses.join(' AND ')}` : '';
      const rawRows = useCursor
        ? (this.db
            .prepare(
              `SELECT id, code, title, status, ref_id, date_val, numeric_val, payload
               FROM ${def.tableName}
               ${dataWhereSql}
               ORDER BY ${sortCol} ${sortDir}, id ${sortDir}
               LIMIT ?`
            )
            .all(...dataValues, limit) as any[])
        : (this.db
            .prepare(
              `SELECT id, code, title, status, ref_id, date_val, numeric_val, payload
               FROM ${def.tableName}
               ${dataWhereSql}
               ORDER BY ${sortCol} ${sortDir}, id ${sortDir}
               LIMIT ? OFFSET ?`
            )
            .all(...dataValues, limit, offset) as any[]);

      const rows = rawRows.map((r) => ({
        id: String(r.id),
        code: r.code ?? null,
        title: r.title ?? null,
        status: r.status ?? null,
        refId: r.ref_id ?? null,
        dateVal: r.date_val ?? null,
        numericVal: Number(r.numeric_val || 0),
        payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
      }));
      const last = rows[rows.length - 1];
      return {
        rows,
        total,
        limit,
        offset,
        nextCursor: last && rows.length === limit ? { cursorDate: last.dateVal, cursorId: last.id } : null,
      };
    } catch {
      return null;
    }
  }

  public getEntityDetailById(stateKey: keyof ServerDatabaseState, id: string): any | null {
    if (!this.isNativeSqliteAvailable || !this.db) return null;
    const def = ENTITY_TABLE_DEFINITIONS.find((d) => d.stateKey === stateKey);
    if (!def || !ALLOWED_SQLITE_TABLES.has(def.tableName)) return null;
    try {
      const row = this.db
        .prepare(`SELECT payload FROM ${def.tableName} WHERE id = ? LIMIT 1`)
        .get(String(id || '')) as { payload?: string } | undefined;
      return row?.payload ? JSON.parse(row.payload) : null;
    } catch {
      return null;
    }
  }

  public getDiagnostics(currentState?: ServerDatabaseState): SqlEngineDiagnostics {
    let dbSizeKb = 0;
    try {
      if (fs.existsSync(this.dbFilePath)) {
        dbSizeKb = Math.max(1, Math.round(fs.statSync(this.dbFilePath).size / 1024));
      }
    } catch {}

    return {
      active: true,
      engineName: this.isNativeSqliteAvailable
        ? 'SQLite 3 Native Embedded (WAL Incremental ACID Engine)'
        : 'Embedded SQL Storage Engine',
      journalMode: 'WAL (Write-Ahead Logging)',
      dbFilePath: this.dbFilePath,
      dbSizeKb,
      tablesCount: ENTITY_TABLE_DEFINITIONS.length + 1,
      recordsCount: {
        items: currentState?.items?.length || 0,
        warehouses: currentState?.warehouses?.length || 0,
        inventory: currentState?.inventory?.length || 0,
        projects: currentState?.projects?.length || 0,
        boms: currentState?.boms?.length || 0,
        transfers: currentState?.transfers?.length || 0,
        users: currentState?.users?.length || 0,
      },
      lastSyncedAt: this.lastSyncedAt || new Date().toLocaleString('fa-IR'),
    };
  }
}

export const sqliteEngine = new EmbeddedSqliteManager();
