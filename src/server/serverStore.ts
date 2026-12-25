import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { 
  INITIAL_ITEMS, INITIAL_ITEM_GROUPS, INITIAL_WAREHOUSES, INITIAL_CONTRACTORS, 
  INITIAL_INVENTORY, INITIAL_BOMS, INITIAL_PROJECTS, INITIAL_OPERATORS, 
  INITIAL_USERS, INITIAL_STOCK_COUNTINGS, INITIAL_STOCK_IN_DOCS, 
  INITIAL_STOCK_OUT_DOCS, INITIAL_TRANSFERS, INITIAL_PURCHASE_REQUESTS, 
  INITIAL_PRODUCTION_LOGS, INITIAL_MATERIAL_HANDOVERS, INITIAL_NOTIFICATIONS, 
  INITIAL_TRACEABILITY, INITIAL_AUDIT_LOGS, INITIAL_CHANNELS, INITIAL_MESSAGES,
  INITIAL_FISCAL_YEARS
} from '../data/mockData';
import {
  Item, ItemGroup, Warehouse, InventoryBalance, BOM, Project, Operator, User,
  StockInDoc, StockOutDoc, WarehouseTransfer, PurchaseRequest, ProductionLog,
  MaterialHandover, TraceabilityEvent, SystemNotification, AuditLog, Contractor,
  StockCountingSession, ChatMessage, ChatChannel, MessengerBackupConfig, FiscalYear
} from '../types';
import { resolveCentralDataDir } from './dataDirResolver.ts';
import { sqliteEngine } from './sqliteEngine.ts';
import {
  postgresEngine,
  generateCompressedSqlBackup,
  generateCompressedSqlBackupAsync,
  generateBestPostgresqlBackupAsync,
  parseEnterpriseSqlDump,
  type SqlDumpOptions,
} from './postgresEngine.ts';
import { toEnglishDigits } from '../utils/security.ts';

export const MASKED_SECRET_SENTINEL = '__MASKED_SECRET__';

function mergeUsersPreservingPasswords(incomingUsers: User[], existingUsers: User[] = []): User[] {
  if (!Array.isArray(incomingUsers)) return existingUsers;
  const byId = new Map(existingUsers.map((u) => [u.id, u]));
  const byUsername = new Map(existingUsers.map((u) => [String(u.username || '').trim().toLowerCase(), u]));
  return incomingUsers.map((incoming) => {
    const rawPass = typeof incoming?.password === 'string' ? incoming.password : '';
    if (rawPass && rawPass !== MASKED_SECRET_SENTINEL) {
      return incoming;
    }
    const existing =
      (incoming?.id ? byId.get(incoming.id) : undefined) ||
      (incoming?.username ? byUsername.get(String(incoming.username).trim().toLowerCase()) : undefined);
    return {
      ...incoming,
      password: existing?.password || '',
    };
  });
}

function mergeMessengerConfigPreservingSecrets(
  incomingConfig: MessengerBackupConfig | undefined,
  existingConfig: MessengerBackupConfig | undefined
): MessengerBackupConfig | undefined {
  if (!incomingConfig) return existingConfig;
  const resolveToken = (incomingTok: unknown, existingTok: unknown): string => {
    const val = typeof incomingTok === 'string' ? incomingTok.trim() : '';
    if (val && val !== MASKED_SECRET_SENTINEL) return val;
    return typeof existingTok === 'string' ? existingTok : '';
  };

  return {
    ...(existingConfig || {}),
    ...incomingConfig,
    telegram: {
      ...(existingConfig?.telegram || { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true }),
      ...(incomingConfig.telegram || {}),
      botToken: resolveToken(incomingConfig.telegram?.botToken, existingConfig?.telegram?.botToken),
    },
    bale: {
      ...(existingConfig?.bale || { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true }),
      ...(incomingConfig.bale || {}),
      botToken: resolveToken(incomingConfig.bale?.botToken, existingConfig?.bale?.botToken),
    },
  };
}

export interface ServerDatabaseState {
  version: number;
  lastUpdated: string;
  isInstalled: boolean;
  companyName: string;
  autoBackupIntervalHours: number;
  lastBackupTimestamp: string;
  backupHistory: Array<{ id: string; timestamp: string; fileName: string; sizeKb: number; type: 'Manual' | 'Auto' }>;
  messengerConfig?: MessengerBackupConfig;
  users: User[];
  items: Item[];
  itemGroups: ItemGroup[];
  warehouses: Warehouse[];
  contractors: Contractor[];
  contractorContracts?: any[];
  contractorTransactions?: any[];
  inventory: InventoryBalance[];
  boms: BOM[];
  projects: Project[];
  operators: Operator[];
  stockCountings: StockCountingSession[];
  stockInDocs: StockInDoc[];
  stockOutDocs: StockOutDoc[];
  transfers: WarehouseTransfer[];
  purchaseRequests: PurchaseRequest[];
  productionLogs: ProductionLog[];
  materialHandovers: MaterialHandover[];
  notifications: SystemNotification[];
  messages: ChatMessage[];
  channels: ChatChannel[];
  traceabilityEvents: TraceabilityEvent[];
  auditLogs: AuditLog[];
  fiscalYears?: FiscalYear[];
}

export function getDefaultServerState(freshInstall: boolean = false): ServerDatabaseState {
  const adminUser: User = {
    id: 'usr-1',
    username: 'admin',
    password: '123',
    fullName: 'مدیر ارشد سیستم',
    role: 'SystemAdmin',
    department: 'مدیریت',
    email: 'admin@local.host',
    allowedTabs: ['*'],
    isActive: true,
    canAdd: true,
    canEdit: true,
    canDelete: true,
    canExport: true,
    canViewPrices: true
  };

  const hasTgEnv = Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
  const hasBaleEnv = Boolean(process.env.BALE_BOT_TOKEN && process.env.BALE_CHAT_ID);

  return {
    version: Date.now(),
    lastUpdated: new Date().toISOString(),
    isInstalled: !freshInstall,
    companyName: freshInstall ? '' : 'سامانه یکپارچه مدیریت انبار و تولید انبارمه',
    autoBackupIntervalHours: 24,
    lastBackupTimestamp: new Date().toISOString(),
    backupHistory: [],
    messengerConfig: {
      telegram: {
        enabled: hasTgEnv,
        botToken: process.env.TELEGRAM_BOT_TOKEN || '',
        adminChatId: process.env.TELEGRAM_CHAT_ID || '',
        proxyUrl: process.env.TELEGRAM_PROXY_URL || '',
        apiBaseUrl: process.env.TELEGRAM_API_BASE_URL || '',
        sendAutoBackups: true,
        sendAlerts: true
      },
      bale: {
        enabled: hasBaleEnv,
        botToken: process.env.BALE_BOT_TOKEN || '',
        adminChatId: process.env.BALE_CHAT_ID || '',
        apiBaseUrl: process.env.BALE_API_BASE_URL || '',
        sendAutoBackups: true,
        sendAlerts: true
      },
      autoSendIntervalHours: 24,
      includeSummaryText: true,
      lastSentTelegramTimestamp: null,
      lastSentBaleTimestamp: null,
      lastTelegramStatus: null,
      lastBaleStatus: null,
    },
    users: freshInstall ? [] : ((INITIAL_USERS && INITIAL_USERS.length > 0) ? INITIAL_USERS : [adminUser]),
    items: freshInstall ? [] : (INITIAL_ITEMS || []),
    itemGroups: freshInstall ? [] : (INITIAL_ITEM_GROUPS || []),
    warehouses: freshInstall ? [] : (INITIAL_WAREHOUSES || []),
    contractors: freshInstall ? [] : (INITIAL_CONTRACTORS || []),
    contractorContracts: [],
    contractorTransactions: [],
    inventory: freshInstall ? [] : (INITIAL_INVENTORY || []),
    boms: freshInstall ? [] : (INITIAL_BOMS || []),
    projects: freshInstall ? [] : (INITIAL_PROJECTS || []),
    operators: freshInstall ? [] : (INITIAL_OPERATORS || []),
    stockCountings: freshInstall ? [] : (INITIAL_STOCK_COUNTINGS || []),
    stockInDocs: freshInstall ? [] : (INITIAL_STOCK_IN_DOCS || []),
    stockOutDocs: freshInstall ? [] : (INITIAL_STOCK_OUT_DOCS || []),
    transfers: freshInstall ? [] : (INITIAL_TRANSFERS || []),
    purchaseRequests: freshInstall ? [] : (INITIAL_PURCHASE_REQUESTS || []),
    productionLogs: freshInstall ? [] : (INITIAL_PRODUCTION_LOGS || []),
    materialHandovers: freshInstall ? [] : (INITIAL_MATERIAL_HANDOVERS || []),
    notifications: freshInstall ? [] : (INITIAL_NOTIFICATIONS || []),
    messages: freshInstall ? [] : (INITIAL_MESSAGES || []),
    channels: INITIAL_CHANNELS || [],
    traceabilityEvents: freshInstall ? [] : (INITIAL_TRACEABILITY || []),
    auditLogs: freshInstall ? [] : (INITIAL_AUDIT_LOGS || []),
    fiscalYears: INITIAL_FISCAL_YEARS || [],
  };
}

function resolveInstallBackupsDir(dataDir: string): string | null {
  try {
    const explicitDir = process.env.ANBARMEH_BACKUPS_DIR?.trim();
    if (explicitDir) {
      const resolved = path.resolve(explicitDir);
      if (path.resolve(dataDir, 'backups') !== resolved) {
        return resolved;
      }
      return null;
    }

    const explicitInstallRoot = process.env.ANBARMEH_INSTALL_DIR?.trim();
    const exeBase = path.basename(process.execPath).toLowerCase();
    const isNodeCli = exeBase === 'node' || exeBase === 'node.exe';
    const installRoot = explicitInstallRoot
      ? path.resolve(explicitInstallRoot)
      : !isNodeCli
        ? path.dirname(process.execPath)
        : null;

    if (!installRoot) return null;

    // Avoid creating backups/ inside system runtime directories
    const normalizedRoot = installRoot.toLowerCase();
    if (
      normalizedRoot === '/' ||
      normalizedRoot.endsWith('\\windows\\system32') ||
      normalizedRoot.endsWith('/usr/bin') ||
      normalizedRoot.endsWith('/usr/local/bin')
    ) {
      return null;
    }

    const candidate = path.resolve(path.join(installRoot, 'backups'));
    const archiveResolved = path.resolve(path.join(dataDir, 'backups'));
    if (candidate.toLowerCase() === archiveResolved.toLowerCase()) return null;
    return candidate;
  } catch {
    return null;
  }
}

class ServerStoreManager {
  private dataDir: string;
  private backupsDir: string;
  private installBackupsDir: string | null;
  private didInitialBackupMirror = false;
  private filePath: string;
  private state: ServerDatabaseState;
  private writeTimer: NodeJS.Timeout | null = null;
  private lastAutoBackupMs: number = 0;
  private emitter = new EventEmitter();

  constructor() {
    this.dataDir = resolveCentralDataDir();
    this.backupsDir = path.join(this.dataDir, 'backups');
    this.installBackupsDir = resolveInstallBackupsDir(this.dataDir);
    this.filePath = path.join(this.dataDir, 'server_database.json');
    this.state = this.loadFromDisk();
  }

  /**
   * Initializes PostgreSQL primary engine on boot if configured via env or data/postgres_config.json.
   * If PostgreSQL contains a strictly newer version, hydrates memory & local cache from PostgreSQL;
   * otherwise syncs current state into PostgreSQL atomically so zero data is ever lost.
   */
  public async initPostgresOnBoot(): Promise<boolean> {
    try {
      const connected = await postgresEngine.connectAndInitialize();
      if (!connected) return false;

      const pgState = await postgresEngine.loadStateFromPostgres();
      const pgHasSetup = Boolean(
        pgState &&
          (pgState.isInstalled === true ||
            (pgState.isInstalled === undefined &&
              ((pgState.users && pgState.users.length > 0) || (pgState.items && pgState.items.length > 0))))
      );
      if (pgState && ((pgState.version || 0) > (this.state.version || 0) || (!this.state.isInstalled && pgHasSetup))) {
        const defaultState = getDefaultServerState(!pgHasSetup);
        this.state = {
          ...defaultState,
          ...this.state,
          ...pgState,
          isInstalled: pgHasSetup,
          version: pgState.version || Date.now(),
          lastUpdated: pgState.lastUpdated || new Date().toISOString(),
        };
        this.saveToDiskSync(this.state, false, undefined, true);
        console.log(`[ServerStore] Hydrated authoritative state from PostgreSQL (Version: ${this.state.version}, Installed: ${this.state.isInstalled}, Items: ${this.state.items?.length || 0})`);
      } else {
        // Seed or reconcile PostgreSQL from current authoritative local state
        await postgresEngine.migrateFullState(this.state);
        console.log(`[ServerStore] Synchronized central state to PostgreSQL (Version: ${this.state.version}, Installed: ${this.state.isInstalled}, Items: ${this.state.items?.length || 0})`);
      }
      return true;
    } catch (err) {
      console.error('[ServerStore] initPostgresOnBoot error:', err);
      return false;
    }
  }

  private ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      try {
        fs.mkdirSync(this.dataDir, { recursive: true });
      } catch (e) {
        console.error('[ServerStore] Failed to create data directory:', e);
      }
    }
    if (!fs.existsSync(this.backupsDir)) {
      try {
        fs.mkdirSync(this.backupsDir, { recursive: true });
      } catch (e) {
        console.error('[ServerStore] Failed to create backups directory:', e);
      }
    }
    if (this.installBackupsDir) {
      try {
        if (!fs.existsSync(this.installBackupsDir)) {
          fs.mkdirSync(this.installBackupsDir, { recursive: true });
        }
        if (!this.didInitialBackupMirror) {
          this.didInitialBackupMirror = true;
          this.syncExistingBackupsToInstallDir();
        }
      } catch (e) {
        console.warn('[ServerStore] Visible install backups directory not writable; falling back to data/backups:', e);
        this.installBackupsDir = null;
      }
    }
  }

  private syncExistingBackupsToInstallDir() {
    if (!this.installBackupsDir || !fs.existsSync(this.backupsDir)) return;
    try {
      const files = fs.readdirSync(this.backupsDir).filter((f) => this.isBackupFileName(f));
      for (const file of files) {
        const src = path.join(this.backupsDir, file);
        const dst = path.join(this.installBackupsDir, file);
        if (!fs.existsSync(dst)) {
          try {
            fs.copyFileSync(src, dst);
          } catch {}
        }
      }
    } catch {}
  }

  private mirrorBackupBuffer(fileName: string, buffer: Buffer) {
    if (!this.installBackupsDir) return;
    try {
      fs.mkdirSync(this.installBackupsDir, { recursive: true });
      fs.writeFileSync(path.join(this.installBackupsDir, fileName), buffer);
    } catch (err) {
      console.warn('[ServerStore] Could not mirror backup into installDir/backups:', err);
    }
  }

  private async mirrorBackupBufferAsync(fileName: string, buffer: Buffer): Promise<void> {
    if (!this.installBackupsDir) return;
    try {
      await fs.promises.mkdir(this.installBackupsDir, { recursive: true });
      await fs.promises.writeFile(path.join(this.installBackupsDir, fileName), buffer);
    } catch (err) {
      console.warn('[ServerStore] Could not mirror async backup into installDir/backups:', err);
    }
  }

  /**
   * Create an automated timestamped compact SQL snapshot backup (.sql.gz) on disk
   */
  public createSnapshotBackup(reason: string = 'auto', customState?: ServerDatabaseState): string | null {
    this.ensureDir();
    try {
      const stateToDump = customState || this.state;
      if (!stateToDump) return null;
      const now = new Date();
      const timeStr = now.toISOString().replace(/[:.]/g, '-');
      const filename = `backup_${reason}_${timeStr}.sql.gz`;
      const targetPath = path.join(this.backupsDir, filename);
      const { gzBuffer, gzBytes, rawBytes } = generateCompressedSqlBackup(stateToDump, 'postgresql', {
        includeChats: true,
        includeAttachments: false,
      });
      fs.writeFileSync(targetPath, gzBuffer);
      this.mirrorBackupBuffer(filename, gzBuffer);
      console.log(
        `[ServerStore] Saved compact SQL snapshot backup: ${filename} (${Math.max(1, Math.round(gzBytes / 1024))} KB compressed from ${Math.max(1, Math.round(rawBytes / 1024))} KB, Reason: ${reason})`
      );
      
      // Rotate backups to keep max 15 ultra-compact snapshots
      this.rotateBackups(15);
      return this.installBackupsDir ? path.join(this.installBackupsDir, filename) : targetPath;
    } catch (err) {
      console.error('[ServerStore] Error creating SQL snapshot backup:', err);
      return null;
    }
  }

  public async createSnapshotBackupAsync(reason: string = 'auto', customState?: ServerDatabaseState): Promise<string | null> {
    this.ensureDir();
    try {
      const stateToDump = customState || this.state;
      if (!stateToDump) return null;
      const now = new Date();
      const timeStr = now.toISOString().replace(/[:.]/g, '-');
      const { gzBuffer, gzBytes, rawBytes, engine } = await generateBestPostgresqlBackupAsync(stateToDump, {
        includeChats: true,
        includeAttachments: false,
      });
      const filename =
        engine === 'pg_dump'
          ? `backup_pgdump_${reason}_${timeStr}.sql.gz`
          : `backup_${reason}_${timeStr}.sql.gz`;
      const targetPath = path.join(this.backupsDir, filename);
      await fs.promises.writeFile(targetPath, gzBuffer);
      await this.mirrorBackupBufferAsync(filename, gzBuffer);
      console.log(
        `[ServerStore] Saved async SQL snapshot backup (${engine}): ${filename} (${Math.max(1, Math.round(gzBytes / 1024))} KB compressed from ${Math.max(1, Math.round(rawBytes / 1024))} KB, Reason: ${reason})`
      );
      this.rotateBackups(15);
      return this.installBackupsDir ? path.join(this.installBackupsDir, filename) : targetPath;
    } catch (err) {
      console.error('[ServerStore] Error creating async SQL snapshot backup:', err);
      return null;
    }
  }

  private isBackupFileName(fileName: string): boolean {
    const lower = fileName.toLowerCase();
    return lower.endsWith('.sql.gz') || lower.endsWith('.sql') || lower.endsWith('.json');
  }

  private rotateSingleDir(dirPath: string, maxFiles: number) {
    try {
      if (!fs.existsSync(dirPath)) return;
      const files = fs.readdirSync(dirPath).filter((f) => this.isBackupFileName(f));
      if (files.length > maxFiles) {
        files.sort((a, b) => {
          return fs.statSync(path.join(dirPath, a)).mtimeMs - fs.statSync(path.join(dirPath, b)).mtimeMs;
        });
        const toDelete = files.slice(0, files.length - maxFiles);
        toDelete.forEach((f) => {
          try {
            fs.unlinkSync(path.join(dirPath, f));
          } catch {}
        });
      }
    } catch {}
  }

  private rotateBackups(maxFiles: number = 30) {
    this.rotateSingleDir(this.backupsDir, maxFiles);
    if (this.installBackupsDir) {
      this.rotateSingleDir(this.installBackupsDir, maxFiles);
    }
  }

  private loadFromDisk(): ServerDatabaseState {
    this.ensureDir();
    const sqliteState = sqliteEngine.loadStateFromSqlite();

    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          // If SQLite has a strictly newer state snapshot, prefer SQLite
          const activeSource =
            sqliteState && (sqliteState.version || 0) > (parsed.version || 0)
              ? sqliteState
              : parsed;

          const resolvedIsInstalled =
            activeSource.isInstalled !== undefined
              ? Boolean(activeSource.isInstalled)
              : Boolean(
                  (activeSource.users && activeSource.users.length > 0) ||
                    (activeSource.items && activeSource.items.length > 0)
                );
          const defaultState = getDefaultServerState(!resolvedIsInstalled);

          console.log(`[ServerStore] Successfully loaded central database from ${this.filePath} (Version: ${activeSource.version || 'initial'}, Installed: ${resolvedIsInstalled}, Items: ${activeSource.items?.length ?? 0}, Warehouses: ${activeSource.warehouses?.length ?? 0})`);
          
          const loadedState: ServerDatabaseState = {
            ...defaultState,
            ...activeSource,
            items: activeSource.items !== undefined ? activeSource.items : defaultState.items,
            itemGroups: activeSource.itemGroups !== undefined ? activeSource.itemGroups : defaultState.itemGroups,
            warehouses: activeSource.warehouses !== undefined ? activeSource.warehouses : defaultState.warehouses,
            contractors: activeSource.contractors !== undefined ? activeSource.contractors : defaultState.contractors,
            contractorContracts: activeSource.contractorContracts !== undefined ? activeSource.contractorContracts : (defaultState.contractorContracts || []),
            contractorTransactions: activeSource.contractorTransactions !== undefined ? activeSource.contractorTransactions : (defaultState.contractorTransactions || []),
            inventory: activeSource.inventory !== undefined ? activeSource.inventory : defaultState.inventory,
            boms: activeSource.boms !== undefined ? activeSource.boms : defaultState.boms,
            projects: activeSource.projects !== undefined ? activeSource.projects : defaultState.projects,
            operators: activeSource.operators !== undefined ? activeSource.operators : defaultState.operators,
            stockCountings: activeSource.stockCountings !== undefined ? activeSource.stockCountings : defaultState.stockCountings,
            stockInDocs: activeSource.stockInDocs !== undefined ? activeSource.stockInDocs : defaultState.stockInDocs,
            stockOutDocs: activeSource.stockOutDocs !== undefined ? activeSource.stockOutDocs : defaultState.stockOutDocs,
            transfers: activeSource.transfers !== undefined ? activeSource.transfers : defaultState.transfers,
            purchaseRequests: activeSource.purchaseRequests !== undefined ? activeSource.purchaseRequests : defaultState.purchaseRequests,
            productionLogs: activeSource.productionLogs !== undefined ? activeSource.productionLogs : defaultState.productionLogs,
            materialHandovers: activeSource.materialHandovers !== undefined ? activeSource.materialHandovers : defaultState.materialHandovers,
            notifications: activeSource.notifications !== undefined ? activeSource.notifications : defaultState.notifications,
            messages: activeSource.messages !== undefined ? activeSource.messages : defaultState.messages,
            channels: activeSource.channels !== undefined ? activeSource.channels : defaultState.channels,
            traceabilityEvents: activeSource.traceabilityEvents !== undefined ? activeSource.traceabilityEvents : defaultState.traceabilityEvents,
            auditLogs: activeSource.auditLogs !== undefined ? activeSource.auditLogs : defaultState.auditLogs,
            fiscalYears: activeSource.fiscalYears !== undefined ? activeSource.fiscalYears : (defaultState.fiscalYears || []),
            users: activeSource.users !== undefined ? activeSource.users : defaultState.users,
            companyName: activeSource.companyName !== undefined ? activeSource.companyName : defaultState.companyName,
            isInstalled: resolvedIsInstalled,
            version: activeSource.version || Date.now(),
            lastUpdated: activeSource.lastUpdated || new Date().toISOString(),
          };
          const storedSqliteVer = sqliteEngine.getStoredSnapshotVersion();
          if (storedSqliteVer !== loadedState.version) {
            sqliteEngine.syncStateToSqlite(loadedState);
          }
          return loadedState;
        }
      } catch (err) {
        console.error('[ServerStore] Error reading existing server database file, falling back to SQLite/default seed:', err);
      }
    }

    if (sqliteState && typeof sqliteState === 'object') {
      const resolvedIsInstalled =
        sqliteState.isInstalled !== undefined
          ? Boolean(sqliteState.isInstalled)
          : Boolean(
              (sqliteState.users && sqliteState.users.length > 0) ||
                (sqliteState.items && sqliteState.items.length > 0)
            );
      const defaultState = getDefaultServerState(!resolvedIsInstalled);
      const mergedSqlite: ServerDatabaseState = {
        ...defaultState,
        ...sqliteState,
        isInstalled: resolvedIsInstalled,
        version: sqliteState.version || Date.now(),
        lastUpdated: sqliteState.lastUpdated || new Date().toISOString(),
      };
      this.saveToDiskSync(mergedSqlite, true);
      return mergedSqlite;
    }

    // If file doesn't exist, also try recovering from backups first
    const recovered = this.tryRecoverFromBackups();
    if (recovered) {
      console.log('[ServerStore] Recovered database from backup archive on initial boot.');
      this.saveToDiskSync(recovered);
      return recovered;
    }

    const freshState = getDefaultServerState(true);
    this.saveToDiskSync(freshState);
    return freshState;
  }

  private tryRecoverFromBackups(): ServerDatabaseState | null {
    try {
      if (!fs.existsSync(this.backupsDir)) return null;
      const files = fs.readdirSync(this.backupsDir).filter((f) => this.isBackupFileName(f));
      if (files.length === 0) return null;

      // Sort newest first
      files.sort((a, b) => {
        return fs.statSync(path.join(this.backupsDir, b)).mtimeMs - fs.statSync(path.join(this.backupsDir, a)).mtimeMs;
      });

      for (const file of files) {
        try {
          const fullPath = path.join(this.backupsDir, file);
          const rawBuf = fs.readFileSync(fullPath);
          let stateData: any = null;
          if (file.toLowerCase().endsWith('.sql.gz') || file.toLowerCase().endsWith('.sql')) {
            stateData = parseEnterpriseSqlDump(rawBuf);
          } else {
            const json = JSON.parse(rawBuf.toString('utf-8'));
            stateData = json.data ? json.data : json;
          }
          if (stateData && Array.isArray(stateData.items) && stateData.items.length > 0) {
            console.log(`[ServerStore] Found valid non-empty backup: ${file} with ${stateData.items.length} items`);
            return {
              ...getDefaultServerState(),
              ...stateData,
              version: Date.now(),
              lastUpdated: new Date().toISOString()
            };
          }
        } catch {
          continue;
        }
      }
    } catch {
      // Ignore
    }
    return null;
  }

  private isFlushingAsync = false;
  private pendingFlushKeys: string[] | null = null;
  private hasQueuedFlush = false;

  private saveToDiskSync(
    stateToSave: ServerDatabaseState,
    _allowEmptyWipe = false,
    changedKeys?: string[],
    skipPostgresSync = false
  ) {
    this.ensureDir();

    if (!Array.isArray(stateToSave.items)) {
      stateToSave.items = this.state?.items || [];
    }

    const tempPath = `${this.filePath}.tmp`;
    try {
      const serialized = JSON.stringify(stateToSave);
      fs.writeFileSync(tempPath, serialized, 'utf-8');
      fs.renameSync(tempPath, this.filePath);
      sqliteEngine.syncStateToSqlite(stateToSave, changedKeys, serialized);
      if (!skipPostgresSync && postgresEngine.isActive()) {
        void postgresEngine.enqueueDeltaSync(stateToSave, changedKeys);
      }
      console.log(
        `[ServerStore] Central database saved (${postgresEngine.isActive() ? 'PostgreSQL + SQLite WAL' : 'SQLite WAL + Disk'}). Version: ${stateToSave.version} (Items: ${stateToSave.items?.length || 0})`
      );

      // Automatically create a non-blocking disk backup snapshot every 10 minutes or when items exist
      const now = Date.now();
      if (now - this.lastAutoBackupMs > 10 * 60 * 1000 && (stateToSave.items?.length || 0) > 0) {
        this.lastAutoBackupMs = now;
        setImmediate(() => { void this.createSnapshotBackupAsync('auto_sync', stateToSave); });
      }
    } catch (err) {
      console.error('[ServerStore] Error saving database to disk:', err);
    }
  }

  private async enqueueAsyncDiskFlush(changedKeys?: string[]): Promise<void> {
    if (changedKeys && changedKeys.length > 0) {
      this.pendingFlushKeys = Array.from(new Set([...(this.pendingFlushKeys || []), ...changedKeys]));
    }
    this.hasQueuedFlush = true;
    if (this.isFlushingAsync) return;

    this.isFlushingAsync = true;
    try {
      while (this.hasQueuedFlush) {
        this.hasQueuedFlush = false;
        const keys = this.pendingFlushKeys ? [...this.pendingFlushKeys] : undefined;
        this.pendingFlushKeys = null;
        const stateSnapshot = this.state;
        this.ensureDir();

        if (!Array.isArray(stateSnapshot.items)) {
          stateSnapshot.items = [];
        }

        const serialized = JSON.stringify(stateSnapshot);
        const tempPath = `${this.filePath}.tmp`;
        await fs.promises.writeFile(tempPath, serialized, 'utf-8');
        await fs.promises.rename(tempPath, this.filePath);
        sqliteEngine.syncStateToSqlite(stateSnapshot, keys, serialized);
        if (postgresEngine.isActive()) {
          void postgresEngine.enqueueDeltaSync(stateSnapshot, keys);
        }

        const now = Date.now();
        if (now - this.lastAutoBackupMs > 10 * 60 * 1000 && (stateSnapshot.items?.length || 0) > 0) {
          this.lastAutoBackupMs = now;
          void this.createSnapshotBackupAsync('auto_sync', stateSnapshot);
        }
      }
    } catch (err) {
      console.error('[ServerStore] Async flush error:', err);
    } finally {
      this.isFlushingAsync = false;
    }
  }

  public getState(): ServerDatabaseState {
    return this.state;
  }

  public getVersion(): { version: number; lastUpdated: string; counts: Record<string, number> } {
    return {
      version: this.state.version,
      lastUpdated: this.state.lastUpdated,
      counts: {
        items: this.state.items?.length || 0,
        warehouses: this.state.warehouses?.length || 0,
        transfers: this.state.transfers?.length || 0,
        stockInDocs: this.state.stockInDocs?.length || 0,
        stockOutDocs: this.state.stockOutDocs?.length || 0,
        projects: this.state.projects?.length || 0,
        users: this.state.users?.length || 0,
      }
    };
  }

  public onStateChange(listener: (state: ServerDatabaseState, partialUpdates?: Partial<ServerDatabaseState>, sourceClientId?: string) => void) {
    this.emitter.on('state_change', listener);
    return () => {
      this.emitter.off('state_change', listener);
    };
  }

  private pendingChangedKeys = new Set<string>();

  public updateState(
    partial: Partial<ServerDatabaseState>,
    sourceClientId?: string,
    options?: { skipSse?: boolean }
  ): ServerDatabaseState {
    const newVersion = Math.max(Date.now(), (this.state.version || 0) + 1);
    const safePartial: Partial<ServerDatabaseState> = { ...partial };
    if (safePartial.users !== undefined) {
      safePartial.users = mergeUsersPreservingPasswords(safePartial.users, this.state.users);
    }
    if (safePartial.messengerConfig !== undefined) {
      safePartial.messengerConfig = mergeMessengerConfigPreservingSecrets(
        safePartial.messengerConfig,
        this.state.messengerConfig
      );
    }

    this.state = {
      ...this.state,
      ...safePartial,
      version: newVersion,
      lastUpdated: new Date().toISOString(),
    };

    for (const k of Object.keys(safePartial || {})) {
      this.pendingChangedKeys.add(k);
    }

    // Broadcast instant state change to all SSE subscribers (skipped for routine login audit logs at 500-user scale)
    if (!options?.skipSse) {
      this.emitter.emit('state_change', this.state, safePartial, sourceClientId);
    }

    // Debounced incremental ACID sync to disk, SQLite WAL & PostgreSQL (coalesced adaptively for 1-vCPU hosts)
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
    }
    const flushDelayMs = (os.cpus()?.length || 1) <= 2 ? 1200 : 800;
    this.writeTimer = setTimeout(() => {
      const keys = Array.from(this.pendingChangedKeys);
      this.pendingChangedKeys.clear();
      void this.enqueueAsyncDiskFlush(keys);
    }, flushDelayMs);

    return this.state;
  }

  /**
   * Appends a single audit log row (e.g. routine login) WITHOUT bumping state.version,
   * invalidating /api/data snapshots, rebuilding barcode Maps, or re-serializing the entire database JSON.
   */
  public appendAuditLogFast(entry: AuditLog): void {
    if (!entry) return;
    const prevLogs = Array.isArray(this.state.auditLogs) ? this.state.auditLogs : [];
    const nextLogs = [entry, ...prevLogs.slice(0, 499)];
    this.state = {
      ...this.state,
      auditLogs: nextLogs,
    };
    sqliteEngine.appendAuditLogRow(entry);
    if (postgresEngine.isActive()) {
      void postgresEngine.enqueueDeltaSync(this.state, ['auditLogs']);
    }
  }

  public replaceState(newState: Partial<ServerDatabaseState>): ServerDatabaseState {
    const newVersion = Math.max(Date.now(), (this.state.version || 0) + 1);
    const nextIsInstalled =
      newState.isInstalled !== undefined ? Boolean(newState.isInstalled) : this.state.isInstalled;
    const defaultState = getDefaultServerState(!nextIsInstalled);
    const mergedMessenger =
      newState.messengerConfig !== undefined
        ? mergeMessengerConfigPreservingSecrets(newState.messengerConfig, this.state.messengerConfig)
        : (this.state.messengerConfig || defaultState.messengerConfig);
    const mergedUsers =
      newState.users !== undefined && Array.isArray(newState.users) && (newState.users.length > 0 || !nextIsInstalled)
        ? mergeUsersPreservingPasswords(newState.users, this.state.users)
        : (this.state.users?.length ? this.state.users : defaultState.users);

    this.state = {
      ...defaultState,
      ...newState,
      isInstalled: nextIsInstalled,
      companyName:
        newState.companyName !== undefined
          ? newState.companyName
          : (this.state.companyName || defaultState.companyName),
      messengerConfig: mergedMessenger,
      users: mergedUsers,
      items: newState.items !== undefined ? newState.items : (this.state.items || defaultState.items),
      itemGroups: newState.itemGroups !== undefined ? newState.itemGroups : (this.state.itemGroups || defaultState.itemGroups),
      warehouses: newState.warehouses !== undefined ? newState.warehouses : (this.state.warehouses || defaultState.warehouses),
      contractors: newState.contractors !== undefined ? newState.contractors : (this.state.contractors || defaultState.contractors),
      contractorContracts: newState.contractorContracts !== undefined ? newState.contractorContracts : (this.state.contractorContracts || []),
      contractorTransactions: newState.contractorTransactions !== undefined ? newState.contractorTransactions : (this.state.contractorTransactions || []),
      inventory: newState.inventory !== undefined ? newState.inventory : (this.state.inventory || defaultState.inventory),
      boms: newState.boms !== undefined ? newState.boms : (this.state.boms || defaultState.boms),
      projects: newState.projects !== undefined ? newState.projects : (this.state.projects || defaultState.projects),
      operators: newState.operators !== undefined ? newState.operators : defaultState.operators,
      stockCountings: newState.stockCountings !== undefined ? newState.stockCountings : defaultState.stockCountings,
      stockInDocs: newState.stockInDocs !== undefined ? newState.stockInDocs : defaultState.stockInDocs,
      stockOutDocs: newState.stockOutDocs !== undefined ? newState.stockOutDocs : defaultState.stockOutDocs,
      transfers: newState.transfers !== undefined ? newState.transfers : defaultState.transfers,
      purchaseRequests: newState.purchaseRequests !== undefined ? newState.purchaseRequests : defaultState.purchaseRequests,
      productionLogs: newState.productionLogs !== undefined ? newState.productionLogs : defaultState.productionLogs,
      materialHandovers: newState.materialHandovers !== undefined ? newState.materialHandovers : defaultState.materialHandovers,
      notifications: newState.notifications !== undefined ? newState.notifications : defaultState.notifications,
      messages: newState.messages !== undefined ? newState.messages : defaultState.messages,
      channels: newState.channels !== undefined ? newState.channels : defaultState.channels,
      traceabilityEvents: newState.traceabilityEvents !== undefined ? newState.traceabilityEvents : defaultState.traceabilityEvents,
      auditLogs: newState.auditLogs !== undefined ? newState.auditLogs : defaultState.auditLogs,
      fiscalYears: newState.fiscalYears !== undefined ? newState.fiscalYears : (this.state.fiscalYears || defaultState.fiscalYears || []),
      version: newVersion,
      lastUpdated: new Date().toISOString(),
    };
    this.saveToDiskSync(this.state);
    this.emitter.emit('state_change', this.state);
    return this.state;
  }

  public resetToDefault(): ServerDatabaseState {
    // Before resetting, create an emergency safety backup snapshot!
    this.createSnapshotBackup('before_reset_to_default');

    const defaultState = getDefaultServerState();
    defaultState.version = Math.max(Date.now(), (this.state.version || 0) + 1);
    defaultState.lastUpdated = new Date().toISOString();
    // Preserve existing messenger configuration and backup history
    if (this.state.messengerConfig) {
      defaultState.messengerConfig = this.state.messengerConfig;
    }
    if (this.state.backupHistory) {
      defaultState.backupHistory = this.state.backupHistory;
    }

    this.state = defaultState;
    this.saveToDiskSync(this.state);
    this.emitter.emit('state_change', this.state);
    return this.state;
  }

  public resetToEmpty(keepUsers = true, companyName?: string): ServerDatabaseState {
    // Before resetting, create an emergency safety backup snapshot!
    this.createSnapshotBackup('before_reset_to_empty');

    const adminUser = this.state.users?.find(u => u.role === 'SystemAdmin') || {
      id: 'usr-1',
      username: 'admin',
      fullName: 'مدیر ارشد سیستم',
      role: 'SystemAdmin',
      department: 'مدیریت',
      email: 'admin@local.host',
      allowedTabs: ['*'],
      isActive: true,
      canAdd: true,
      canEdit: true,
      canDelete: true,
      canExport: true
    };

    const emptyState: ServerDatabaseState = {
      version: Math.max(Date.now(), (this.state.version || 0) + 1),
      lastUpdated: new Date().toISOString(),
      isInstalled: true,
      companyName: companyName || this.state.companyName || 'سامانه مدیریت انبار و تولید',
      autoBackupIntervalHours: 24,
      lastBackupTimestamp: new Date().toISOString(),
      backupHistory: this.state.backupHistory || [],
      messengerConfig: this.state.messengerConfig,
      users: keepUsers ? (this.state.users?.length ? this.state.users : [adminUser]) : [adminUser],
      items: [],
      itemGroups: [],
      warehouses: [],
      contractors: [],
      contractorContracts: [],
      contractorTransactions: [],
      inventory: [],
      boms: [],
      projects: [],
      operators: [],
      stockCountings: [],
      stockInDocs: [],
      stockOutDocs: [],
      transfers: [],
      purchaseRequests: [],
      productionLogs: [],
      materialHandovers: [],
      notifications: [],
      messages: [],
      channels: [],
      traceabilityEvents: [],
      fiscalYears: INITIAL_FISCAL_YEARS || [],
      auditLogs: [{
        id: `log-${Date.now()}-wipe`,
        timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
        userId: adminUser.id,
        userName: adminUser.fullName,
        role: adminUser.role,
        action: 'تخلیه و خام‌سازی دیتابیس',
        targetEntity: 'System',
        targetId: 'DATABASE_WIPED',
        details: 'کلیه داده‌های موقت و تستی حذف شدند و پایگاه داده در وضعیت خام قرار گرفت.'
      }],
    };

    this.state = emptyState;
    this.saveToDiskSync(this.state, true);
    this.emitter.emit('state_change', this.state);
    return this.state;
  }

  public getStorageInfo() {
    let sizeBytes = 0;
    let exists = false;
    try {
      if (fs.existsSync(this.filePath)) {
        const stat = fs.statSync(this.filePath);
        sizeBytes = stat.size;
        exists = true;
      }
    } catch {
      // ignore
    }

    return {
      filePath: this.filePath,
      dataDir: this.dataDir,
      backupsDir: this.getBackupsDir(),
      archiveBackupsDir: this.backupsDir,
      exists,
      sizeBytes,
      sizeKb: Math.round(sizeBytes / 1024),
      version: this.state.version,
      lastUpdated: this.state.lastUpdated,
    };
  }

  public getBackupsDir(): string {
    this.ensureDir();
    return this.installBackupsDir || this.backupsDir;
  }

  public getArchiveBackupsDir(): string {
    this.ensureDir();
    return this.backupsDir;
  }

  public resolveBackupFilePath(fileName: string): string | null {
    this.ensureDir();
    const safeName = path.basename(String(fileName || ''));
    if (!safeName || !this.isBackupFileName(safeName)) return null;
    const dirs = [this.installBackupsDir, this.backupsDir].filter(Boolean) as string[];
    for (const dir of dirs) {
      const resolvedDir = path.resolve(dir);
      const targetPath = path.resolve(path.join(resolvedDir, safeName));
      if (targetPath.startsWith(resolvedDir + path.sep) && fs.existsSync(targetPath)) {
        return targetPath;
      }
    }
    return null;
  }

  public async createOfficialBackupFileAsync(
    type: 'Manual' | 'Auto' = 'Manual',
    options?: SqlDumpOptions & { dialect?: 'postgresql' | 'sqlite'; customState?: ServerDatabaseState }
  ): Promise<{
    record: { id: string; timestamp: string; fileName: string; sizeKb: number; type: 'Manual' | 'Auto' };
    filePath: string;
    gzBuffer: Buffer;
    rawBytes: number;
    gzBytes: number;
    engine: 'pg_dump' | 'sql_generator';
  }> {
    this.ensureDir();
    const now = new Date();
    const isoStamp = now.toISOString().replace(/[:.]/g, '-').substring(0, 19);
    const dialect: 'postgresql' | 'sqlite' = options?.dialect === 'sqlite' ? 'sqlite' : 'postgresql';
    const stateToExport = options?.customState || this.state;

    let gzBuffer: Buffer;
    let rawBytes: number;
    let gzBytes: number;
    let engine: 'pg_dump' | 'sql_generator' = 'sql_generator';

    if (dialect === 'postgresql') {
      const pgArtifact = await generateBestPostgresqlBackupAsync(stateToExport, {
        includeChats: options?.includeChats !== false,
        includeAttachments: options?.includeAttachments === true,
      });
      gzBuffer = pgArtifact.gzBuffer;
      rawBytes = pgArtifact.rawBytes;
      gzBytes = pgArtifact.gzBytes;
      engine = pgArtifact.engine;
    } else {
      const sqliteArtifact = await generateCompressedSqlBackupAsync(stateToExport, 'sqlite', {
        includeChats: options?.includeChats !== false,
        includeAttachments: options?.includeAttachments === true,
      });
      gzBuffer = sqliteArtifact.gzBuffer;
      rawBytes = sqliteArtifact.rawBytes;
      gzBytes = sqliteArtifact.gzBytes;
    }

    const fileName =
      engine === 'pg_dump'
        ? `AnbarMeh_PostgreSQL_pgdump_${type}_${isoStamp}.sql.gz`
        : `AnbarMeh_SQL_Backup_${type}_${isoStamp}.sql.gz`;
    const filePath = path.join(this.backupsDir, fileName);

    await fs.promises.writeFile(filePath, gzBuffer);
    await this.mirrorBackupBufferAsync(fileName, gzBuffer);
    this.rotateBackups(30);
    const visiblePath = this.installBackupsDir ? path.join(this.installBackupsDir, fileName) : filePath;

    const sizeKb = Math.max(1, Math.round(gzBytes / 1024));
    const faTimestamp =
      now.toLocaleDateString('fa-IR') +
      ' ' +
      now.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });

    const record = {
      id: `bk-${Date.now()}`,
      timestamp: faTimestamp,
      fileName,
      sizeKb,
      type,
    };

    const existingHistory = (this.state.backupHistory || []).filter((h) => h.fileName !== fileName);
    const updatedHistory = [record, ...existingHistory].slice(0, 50);

    this.updateState({
      lastBackupTimestamp: faTimestamp,
      backupHistory: updatedHistory,
    });

    return { record, filePath: visiblePath, gzBuffer, rawBytes, gzBytes, engine };
  }

  public createOfficialBackupFile(
    type: 'Manual' | 'Auto' = 'Manual',
    options?: SqlDumpOptions & { dialect?: 'postgresql' | 'sqlite'; customState?: ServerDatabaseState }
  ): {
    record: { id: string; timestamp: string; fileName: string; sizeKb: number; type: 'Manual' | 'Auto' };
    filePath: string;
    gzBuffer: Buffer;
    rawBytes: number;
    gzBytes: number;
  } {
    this.ensureDir();
    const now = new Date();
    const isoStamp = now.toISOString().replace(/[:.]/g, '-').substring(0, 19);
    const dialect: 'postgresql' | 'sqlite' = options?.dialect === 'sqlite' ? 'sqlite' : 'postgresql';
    const fileName = `AnbarMeh_SQL_Backup_${type}_${isoStamp}.sql.gz`;
    const filePath = path.join(this.backupsDir, fileName);

    const stateToExport = options?.customState || this.state;
    const { gzBuffer, rawBytes, gzBytes } = generateCompressedSqlBackup(stateToExport, dialect, {
      includeChats: options?.includeChats !== false,
      includeAttachments: options?.includeAttachments === true,
    });

    fs.writeFileSync(filePath, gzBuffer);
    this.mirrorBackupBuffer(fileName, gzBuffer);
    this.rotateBackups(30);
    const visiblePath = this.installBackupsDir ? path.join(this.installBackupsDir, fileName) : filePath;

    const sizeKb = Math.max(1, Math.round(gzBytes / 1024));
    const faTimestamp =
      now.toLocaleDateString('fa-IR') +
      ' ' +
      now.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });

    const record = {
      id: `bk-${Date.now()}`,
      timestamp: faTimestamp,
      fileName,
      sizeKb,
      type,
    };

    const existingHistory = (this.state.backupHistory || []).filter((h) => h.fileName !== fileName);
    const updatedHistory = [record, ...existingHistory].slice(0, 50);

    this.updateState({
      lastBackupTimestamp: faTimestamp,
      backupHistory: updatedHistory,
    });

    return { record, filePath: visiblePath, gzBuffer, rawBytes, gzBytes };
  }

  public listDiskBackups(): Array<{
    fileName: string;
    filePath: string;
    sizeKb: number;
    mtimeMs: number;
    timestamp: string;
    type: 'Manual' | 'Auto';
    format: 'sql.gz' | 'sql' | 'json';
  }> {
    this.ensureDir();
    try {
      const dirs = [this.installBackupsDir, this.backupsDir].filter(Boolean) as string[];
      const seen = new Map<string, {
        fileName: string;
        filePath: string;
        sizeKb: number;
        mtimeMs: number;
        timestamp: string;
        type: 'Manual' | 'Auto';
        format: 'sql.gz' | 'sql' | 'json';
      }>();

      for (const dir of dirs) {
        if (!fs.existsSync(dir)) continue;
        const files = fs.readdirSync(dir).filter((f) => this.isBackupFileName(f));
        for (const fileName of files) {
          if (seen.has(fileName)) continue;
          const fullPath = path.join(dir, fileName);
          const stat = fs.statSync(fullPath);
          const d = new Date(stat.mtimeMs);
          const lower = fileName.toLowerCase();
          const isManual = lower.includes('manual');
          const format: 'sql.gz' | 'sql' | 'json' = lower.endsWith('.sql.gz')
            ? 'sql.gz'
            : lower.endsWith('.sql')
            ? 'sql'
            : 'json';
          seen.set(fileName, {
            fileName,
            filePath: fullPath,
            sizeKb: Math.max(1, Math.round(stat.size / 1024)),
            mtimeMs: stat.mtimeMs,
            timestamp:
              d.toLocaleDateString('fa-IR') +
              ' ' +
              d.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
            type: (isManual ? 'Manual' : 'Auto') as 'Manual' | 'Auto',
            format,
          });
        }
      }
      const items = Array.from(seen.values());
      items.sort((a, b) => b.mtimeMs - a.mtimeMs);
      return items;
    } catch {
      return [];
    }
  }

  public restoreFromUploadedBackup(
    rawBuffer: Buffer,
    fileName: string = 'backup.sql.gz'
  ): { state: ServerDatabaseState; format: 'sql.gz' | 'sql' | 'json' } | null {
    try {
      if (!rawBuffer || rawBuffer.length === 0) return null;
      const lower = fileName.toLowerCase();
      const isGzip = rawBuffer.length >= 2 && rawBuffer[0] === 0x1f && rawBuffer[1] === 0x8b;

      // Primary path: Standard SQL / Compressed SQL (.sql.gz or .sql)
      if (isGzip || lower.endsWith('.sql.gz') || lower.endsWith('.sql')) {
        const parsedSqlState = parseEnterpriseSqlDump(rawBuffer);
        if (!parsedSqlState) return null;
        this.createSnapshotBackup('before_sql_restore');
        const restored = this.replaceState(parsedSqlState);
        return { state: restored, format: isGzip || lower.endsWith('.sql.gz') ? 'sql.gz' : 'sql' };
      }

      // Check if raw text is SQL even if extension was omitted
      const asText = rawBuffer.toString('utf-8').trimStart();
      if (asText.startsWith('--') || asText.startsWith('BEGIN') || asText.includes('INSERT INTO am_') || asText.includes('INSERT OR REPLACE INTO am_')) {
        const parsedSqlState = parseEnterpriseSqlDump(asText);
        if (!parsedSqlState) return null;
        this.createSnapshotBackup('before_sql_restore');
        const restored = this.replaceState(parsedSqlState);
        return { state: restored, format: 'sql' };
      }

      // Legacy fallback: allow restoring pre-existing old JSON archives without data loss
      if (asText.startsWith('{')) {
        const parsed = JSON.parse(asText);
        const actualState = parsed.data || parsed;
        if (!actualState || typeof actualState !== 'object') return null;
        this.createSnapshotBackup('before_legacy_restore');
        const restored = this.replaceState(actualState);
        return { state: restored, format: 'json' };
      }

      return null;
    } catch (e) {
      console.error('[ServerStore] Failed to restore from uploaded backup:', e);
      return null;
    }
  }

  public restoreFromDiskBackup(fileName: string): ServerDatabaseState | null {
    const targetPath = this.resolveBackupFilePath(fileName);
    if (!targetPath) return null;
    try {
      const rawBuf = fs.readFileSync(targetPath);
      const res = this.restoreFromUploadedBackup(rawBuf, path.basename(targetPath));
      return res ? res.state : null;
    } catch (e) {
      console.error('[ServerStore] Failed to restore from disk backup:', e);
      return null;
    }
  }

  // =========================================================================
  //  HIGH-CONCURRENCY IN-MEMORY INDEXES, SEQUENCES & PAGINATION FALLBACKS
  // =========================================================================

  private indexedItemsRef: Item[] | null = null;
  private indexedInventoryRef: InventoryBalance[] | null = null;
  private indexedWarehousesRef: Warehouse[] | null = null;
  private barcodeMap = new Map<string, Item>();
  private codeMap = new Map<string, Item>();
  private stockByItemMap = new Map<string, Array<{ warehouseId: string; warehouseName: string; quantity: number }>>();
  private fallbackSequences = new Map<string, number>();

  private monthlyStockInRef: StockInDoc[] | null = null;
  private monthlyStockOutRef: StockOutDoc[] | null = null;
  private monthlyItemsRef: Item[] | null = null;
  private monthlySummaryCache: Array<{
    periodYm: string;
    warehouseId: string;
    itemId: string;
    inQty: number;
    outQty: number;
    netQty: number;
    inValue: number;
    outValue: number;
    docCount: number;
  }> = [];

  private ensureBarcodeIndexes(): void {
    const curItems = this.state.items || [];
    const curInv = this.state.inventory || [];
    const curWh = this.state.warehouses || [];
    if (
      this.indexedItemsRef === curItems &&
      this.indexedInventoryRef === curInv &&
      this.indexedWarehousesRef === curWh
    ) {
      return;
    }

    if (this.indexedItemsRef !== curItems) {
      this.barcodeMap.clear();
      this.codeMap.clear();
      for (const item of curItems) {
        if (!item) continue;
        if (item.barcode) {
          const bKey = toEnglishDigits(String(item.barcode)).trim().toLowerCase();
          if (bKey) this.barcodeMap.set(bKey, item);
        }
        if (item.code) {
          const cKey = toEnglishDigits(String(item.code)).trim().toLowerCase();
          if (cKey) this.codeMap.set(cKey, item);
        }
      }
      this.indexedItemsRef = curItems;
    }

    if (this.indexedInventoryRef !== curInv || this.indexedWarehousesRef !== curWh) {
      this.stockByItemMap.clear();
      const whNameById = new Map<string, string>();
      for (const w of curWh) {
        if (w?.id) whNameById.set(w.id, w.name || w.id);
      }

      for (const inv of curInv) {
        if (!inv?.itemId) continue;
        const list = this.stockByItemMap.get(inv.itemId) || [];
        list.push({
          warehouseId: inv.warehouseId,
          warehouseName: whNameById.get(inv.warehouseId) || inv.warehouseId,
          quantity: Number(inv.quantity || 0),
        });
        this.stockByItemMap.set(inv.itemId, list);
      }
      this.indexedInventoryRef = curInv;
      this.indexedWarehousesRef = curWh;
    }
  }

  /**
   * O(1) barcode/SKU lookup with real-time per-warehouse stock breakdown.
   */
  public lookupBarcodeFast(rawCode: string): {
    item: Item | null;
    totalStock: number;
    warehousesBreakdown: Array<{ warehouseId: string; warehouseName: string; quantity: number }>;
  } {
    const norm = toEnglishDigits(String(rawCode || '')).trim().toLowerCase();
    if (!norm) {
      return { item: null, totalStock: 0, warehousesBreakdown: [] };
    }
    this.ensureBarcodeIndexes();
    const item = this.barcodeMap.get(norm) || this.codeMap.get(norm) || null;
    if (!item) {
      return { item: null, totalStock: 0, warehousesBreakdown: [] };
    }
    const breakdown = this.stockByItemMap.get(item.id) || [];
    const totalStock = breakdown.reduce((acc, row) => acc + row.quantity, 0);
    return { item, totalStock, warehousesBreakdown: breakdown };
  }

  /**
   * Atomic in-memory fallback sequence counter when PostgreSQL is unavailable.
   */
  public nextSequenceFallback(seqKey: string, minFloor = 0): number {
    const cleanKey = String(seqKey || '').trim().toLowerCase().replace(/[^a-z0-9:_-]/g, '').slice(0, 64);
    const floor = Math.max(0, Math.floor(Number(minFloor) || 0));
    const current = this.fallbackSequences.get(cleanKey) || 0;
    const nextVal = Math.max(current, floor) + 1;
    this.fallbackSequences.set(cleanKey, nextVal);
    return nextVal;
  }

  /**
   * Version-cached monthly movement rollups (exact parity with PostgreSQL am_inventory_monthly_summary).
   */
  public getMonthlyMovementSummaryFast(filters?: {
    periodYm?: string;
    warehouseId?: string;
    itemId?: string;
  }): Array<{
    periodYm: string;
    warehouseId: string;
    itemId: string;
    inQty: number;
    outQty: number;
    netQty: number;
    inValue: number;
    outValue: number;
    docCount: number;
  }> {
    const curStockIn = this.state.stockInDocs || [];
    const curStockOut = this.state.stockOutDocs || [];
    const curItemsForSummary = this.state.items || [];
    if (
      this.monthlyStockInRef !== curStockIn ||
      this.monthlyStockOutRef !== curStockOut ||
      this.monthlyItemsRef !== curItemsForSummary
    ) {
      const agg = new Map<string, {
        periodYm: string;
        warehouseId: string;
        itemId: string;
        inQty: number;
        outQty: number;
        inValue: number;
        outValue: number;
        docCount: number;
      }>();

      const itemPriceById = new Map<string, number>();
      for (const it of this.state.items || []) {
        const p = Number((it as any)?.unitPrice ?? (it as any)?.price ?? 0) || 0;
        if (it?.id) itemPriceById.set(String(it.id), p);
      }

      const extractYm = (rawDate: unknown): string => {
        const str = toEnglishDigits(String(rawDate || '').trim());
        const m = str.match(/(\d{4})[-/](\d{1,2})/);
        if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      };

      const add = (ym: string, whId: string, itemId: string, dir: 'in' | 'out', qty: number, unitPrice: number) => {
        if (!whId || !itemId || !Number.isFinite(qty) || qty === 0) return;
        const key = `${ym}__${whId}__${itemId}`;
        let b = agg.get(key);
        if (!b) {
          b = { periodYm: ym, warehouseId: whId, itemId, inQty: 0, outQty: 0, inValue: 0, outValue: 0, docCount: 0 };
          agg.set(key, b);
        }
        const val = qty * (Number.isFinite(unitPrice) && unitPrice > 0 ? unitPrice : itemPriceById.get(itemId) || 0);
        if (dir === 'in') {
          b.inQty += qty;
          b.inValue += val;
        } else {
          b.outQty += qty;
          b.outValue += val;
        }
        b.docCount += 1;
      };

      for (const doc of this.state.stockInDocs || []) {
        if ((doc as any)?.status === 'Draft') continue;
        const ym = extractYm(doc?.date);
        const whId = String(doc?.warehouseId || '');
        for (const line of doc?.items || []) {
          add(ym, whId, String(line?.itemId || ''), 'in', Number(line?.quantity || 0), Number(line?.unitPrice || 0));
        }
      }
      for (const doc of this.state.stockOutDocs || []) {
        if ((doc as any)?.status === 'Draft') continue;
        const ym = extractYm(doc?.date);
        const whId = String(doc?.warehouseId || '');
        for (const line of doc?.items || []) {
          add(ym, whId, String(line?.itemId || ''), 'out', Number(line?.quantity || 0), Number(line?.unitPrice || 0));
        }
      }

      this.monthlySummaryCache = Array.from(agg.values())
        .map((r) => ({ ...r, netQty: r.inQty - r.outQty }))
        .sort((a, b) => b.periodYm.localeCompare(a.periodYm) || a.warehouseId.localeCompare(b.warehouseId));
      this.monthlyStockInRef = curStockIn;
      this.monthlyStockOutRef = curStockOut;
      this.monthlyItemsRef = curItemsForSummary;
    }

    let list = this.monthlySummaryCache;
    if (filters?.periodYm) list = list.filter((r) => r.periodYm === filters.periodYm);
    if (filters?.warehouseId) list = list.filter((r) => r.warehouseId === filters.warehouseId);
    if (filters?.itemId) list = list.filter((r) => r.itemId === filters.itemId);
    return list.slice(0, 2000);
  }

  /**
   * Server-side paginated collection query fallback when PostgreSQL is offline (strict max 50 rows/page).
   */
  public queryCollectionFallback(params: {
    stateKey: keyof ServerDatabaseState;
    limit?: number;
    offset?: number;
    search?: string;
    status?: string;
    refId?: string;
    dateFrom?: string;
    dateTo?: string;
    sortBy?: 'date_val' | 'code' | 'title' | 'numeric_val' | 'updated_at';
    sortDir?: 'ASC' | 'DESC';
  }): { rows: Array<{ id: string; code: string | null; title: string | null; status: string | null; refId: string | null; dateVal: string | null; numericVal: number; payload: any }>; total: number; limit: number; offset: number } {
    const limit = Math.min(50, Math.max(1, Math.floor(Number(params.limit) || 25)));
    const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
    const rawList = (this.state as any)[params.stateKey];
    if (!Array.isArray(rawList)) {
      return { rows: [], total: 0, limit, offset };
    }

    const normSearch = params.search ? toEnglishDigits(params.search).trim().toLowerCase() : '';
    const statusFilter = params.status ? params.status.trim() : '';
    const refFilter = params.refId ? params.refId.trim() : '';
    const dateFrom = params.dateFrom ? params.dateFrom.trim() : '';
    const dateTo = params.dateTo ? params.dateTo.trim() : '';

    const normalized = rawList.map((row: any, idx: number) => {
      const id = String(row?.id || `${String(params.stateKey)}-${idx}`);
      const code = row?.code ?? row?.docNumber ?? row?.barcode ?? row?.requestNumber ?? row?.serialNumber ?? null;
      const title = row?.name ?? row?.title ?? row?.fullName ?? row?.action ?? row?.description ?? null;
      const status = row?.status ?? row?.eventType ?? row?.type ?? null;
      const refId = row?.warehouseId ?? row?.projectId ?? row?.itemId ?? row?.contractorId ?? row?.userId ?? null;
      const dateVal = row?.date ?? row?.timestamp ?? row?.createdAt ?? row?.startDate ?? null;
      const numericVal = Number(row?.quantity ?? row?.totalAmount ?? row?.unitPrice ?? row?.amount ?? 0) || 0;
      return {
        id,
        code: code != null ? String(code) : null,
        title: title != null ? String(title) : null,
        status: status != null ? String(status) : null,
        refId: refId != null ? String(refId) : null,
        dateVal: dateVal != null ? String(dateVal) : null,
        numericVal,
        payload: row,
      };
    });

    const filtered = normalized.filter((r) => {
      if (statusFilter && r.status !== statusFilter) return false;
      if (refFilter && r.refId !== refFilter) return false;
      if (dateFrom && (!r.dateVal || r.dateVal < dateFrom)) return false;
      if (dateTo && (!r.dateVal || r.dateVal > dateTo)) return false;
      if (normSearch) {
        const hay = toEnglishDigits(
          `${r.code || ''} ${r.title || ''} ${r.refId || ''} ${r.payload?.barcode || ''} ${r.payload?.serialNumber || ''}`
        ).toLowerCase();
        if (!hay.includes(normSearch)) return false;
      }
      return true;
    });

    const dir = String(params.sortDir || 'DESC').toUpperCase() === 'ASC' ? 1 : -1;
    const sortBy = params.sortBy || 'date_val';
    filtered.sort((a, b) => {
      if (sortBy === 'numeric_val') {
        return (a.numericVal - b.numericVal) * dir;
      }
      const av =
        sortBy === 'code'
          ? a.code || ''
          : sortBy === 'title'
          ? a.title || ''
          : a.dateVal || '';
      const bv =
        sortBy === 'code'
          ? b.code || ''
          : sortBy === 'title'
          ? b.title || ''
          : b.dateVal || '';
      return av.localeCompare(bv) * dir;
    });

    const total = filtered.length;
    const rows = filtered.slice(offset, offset + limit);
    return { rows, total, limit, offset };
  }
}

export const serverStore = new ServerStoreManager();
