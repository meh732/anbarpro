'use strict';

/**
 * AnbarMeh Enterprise Server - Persistent 24/7 Headless Service Supervisor
 * Runs in Windows Session 0 (NT AUTHORITY\SYSTEM ONSTART Scheduled Task) or background daemon mode
 * using Electron's embedded Node runtime (ELECTRON_RUN_AS_NODE=1).
 * Keeps Embedded PostgreSQL 16 + Node Express Backend API running continuously after Windows reboot
 * even when no user has logged into Desktop/RDP or GUI window is closed.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');

let activePort = 3000;
let activePgPort = null;
let serverProcess = null;
let isShuttingDown = false;
let embeddedPgBinDir = null;
let embeddedPgDataDir = null;
let supervisorPidFile = null;
let supervisorLogFile = null;
let supervisorStateFile = null;
let missingPgBinaries = [];
let lastWrittenStateKey = '';
let lastStateWriteMs = 0;

function appendSupervisorLog(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}\n`;
  if (level === 'ERR') console.error(line.trim());
  else console.log(line.trim());
  if (!supervisorLogFile) return;
  try {
    if (fs.existsSync(supervisorLogFile) && fs.statSync(supervisorLogFile).size > 2 * 1024 * 1024) {
      try {
        const rotated = `${supervisorLogFile}.old`;
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(supervisorLogFile, rotated);
      } catch {}
    }
    fs.appendFileSync(supervisorLogFile, line, 'utf-8');
  } catch {}
}

function isPidAlive(pid) {
  if (!pid || !Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function resolveAppDataDir() {
  if (process.env.DATA_DIR && String(process.env.DATA_DIR).trim()) {
    const resolved = path.resolve(String(process.env.DATA_DIR).trim());
    fs.mkdirSync(resolved, { recursive: true });
    return resolved;
  }

  const exeDir = path.dirname(process.execPath);
  const exeBase = path.basename(process.execPath).toLowerCase();
  const isNodeCli = exeBase === 'node' || exeBase === 'node.exe';

  // 1. Check portable <exeDir>\data when executed from packaged Electron installation
  if (!isNodeCli) {
    const portableData = path.join(exeDir, 'data');
    if (
      fs.existsSync(path.join(portableData, 'server_database.json')) ||
      fs.existsSync(path.join(portableData, 'pgdata'))
    ) {
      fs.mkdirSync(portableData, { recursive: true });
      return portableData;
    }
  }

  // 2. Check source checkout dev folder if running via dev Node/repo
  const repoCandidates = [
    process.cwd(),
    path.resolve(__dirname, '..'),
  ];
  for (const candidate of repoCandidates) {
    try {
      if (
        fs.existsSync(path.join(candidate, 'package.json')) &&
        fs.existsSync(path.join(candidate, 'src-tauri')) &&
        fs.existsSync(path.join(candidate, 'electron-builder-server.json'))
      ) {
        const devData = path.join(candidate, 'data');
        fs.mkdirSync(devData, { recursive: true });
        return devData;
      }
    } catch {}
  }

  // 3. Machine-wide Windows ProgramData pointer & central directory (shared by SYSTEM + all RDP Admins)
  const programDataRoot = process.env.ProgramData || process.env.ALLUSERSPROFILE;
  if (process.platform === 'win32' && programDataRoot) {
    const sharedRoot = path.join(programDataRoot, 'AnbarMeh Enterprise Server');
    const pointerFile = path.join(sharedRoot, 'data_path.txt');
    if (fs.existsSync(pointerFile)) {
      try {
        const target = fs.readFileSync(pointerFile, 'utf-8').replace(/^\uFEFF/, '').trim();
        if (target) {
          fs.mkdirSync(target, { recursive: true });
          return target;
        }
      } catch {}
    }

    const machineData = path.join(sharedRoot, 'data');
    if (fs.existsSync(machineData) || !isNodeCli) {
      fs.mkdirSync(machineData, { recursive: true });
      return machineData;
    }
  }

  // 4. Legacy %APPDATA% fallback
  if (process.env.APPDATA) {
    const appDataDir = path.join(process.env.APPDATA, 'AnbarMeh Enterprise Server', 'data');
    fs.mkdirSync(appDataDir, { recursive: true });
    return appDataDir;
  }

  const fallback = path.resolve(process.cwd(), 'data');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

function acquireSupervisorLock(dataDir) {
  supervisorPidFile = path.join(dataDir, 'service-supervisor.pid');
  supervisorLogFile = path.join(dataDir, 'supervisor.log');
  supervisorStateFile = path.join(dataDir, 'supervisor_state.json');

  if (fs.existsSync(supervisorPidFile)) {
    try {
      const existingPid = parseInt(fs.readFileSync(supervisorPidFile, 'utf-8').trim(), 10);
      if (existingPid && existingPid !== process.pid && isPidAlive(existingPid)) {
        appendSupervisorLog('INFO', `Another live supervisor (PID ${existingPid}) already manages the service. Exiting cleanly.`);
        process.exit(0);
      }
    } catch {}
  }

  fs.writeFileSync(supervisorPidFile, String(process.pid), 'utf-8');
}

function writeSupervisorState(extra = {}) {
  if (!supervisorStateFile) return;
  try {
    const coreKey = JSON.stringify({
      pid: process.pid,
      activePort,
      activePgPort,
      childPid: serverProcess?.pid || null,
      extra,
    });
    const now = Date.now();
    // Skip redundant disk writes every 30s if supervisor state hasn't changed (refreshes at least every 5 min)
    if (coreKey === lastWrittenStateKey && now - lastStateWriteMs < 5 * 60 * 1000) {
      return;
    }
    const payload = {
      pid: process.pid,
      mode: 'windows-boot-supervisor',
      dataDir: path.dirname(supervisorStateFile),
      activePort,
      activePgPort,
      pgBinDir: embeddedPgBinDir,
      missingPgBinaries,
      childPid: serverProcess?.pid || null,
      updatedAt: new Date().toISOString(),
      ...extra,
    };
    fs.writeFileSync(supervisorStateFile, JSON.stringify(payload, null, 2), 'utf-8');
    lastWrittenStateKey = coreKey;
    lastStateWriteMs = now;
  } catch {}
}

function resolveConfiguredPort(dataDir) {
  try {
    const cfgPath = path.join(dataDir, 'server_node_config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8').replace(/^\uFEFF/, ''));
      const p = Number(parsed?.configuredPort);
      if (!isNaN(p) && p >= 1024 && p <= 65535 && p !== 5432 && p !== 5439) {
        return p;
      }
    }
  } catch {}
  return 3000;
}

function persistConfiguredPort(dataDir, newPort) {
  try {
    const cfgPath = path.join(dataDir, 'server_node_config.json');
    let existing = {};
    if (fs.existsSync(cfgPath)) {
      existing = JSON.parse(fs.readFileSync(cfgPath, 'utf-8').replace(/^\uFEFF/, '')) || {};
    }
    existing.configuredPort = newPort;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(existing, null, 2), 'utf-8');
  } catch (err) {
    appendSupervisorLog('WARN', `Could not persist configuredPort: ${err?.message}`);
  }
}

function resolveBundledServerPath() {
  const exeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(exeDir, 'resources', 'dist', 'server.cjs'),
    path.join(process.resourcesPath || '', 'dist', 'server.cjs'),
    path.join(__dirname, 'dist', 'server.cjs'),
    path.join(__dirname, '..', 'dist', 'server.cjs'),
    path.join(exeDir, 'dist', 'server.cjs'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function resolveServerBundlePath(dataDir) {
  const overridePath = path.join(dataDir, 'updates', 'server.cjs');
  if (fs.existsSync(overridePath)) {
    try {
      const stat = fs.statSync(overridePath);
      if (stat.size > 50 * 1024) {
        return { path: overridePath, isOverride: true };
      }
    } catch {}
  }
  return { path: resolveBundledServerPath(), isOverride: false };
}

function rollbackFailedOverrideBundle(dataDir) {
  const updatesDir = path.join(dataDir, 'updates');
  const activeOverride = path.join(updatesDir, 'server.cjs');
  const prevOverride = path.join(updatesDir, 'server.cjs.prev');
  const failedCopy = path.join(updatesDir, `server.cjs.failed-${Date.now()}`);
  try {
    if (fs.existsSync(activeOverride)) fs.renameSync(activeOverride, failedCopy);
    if (fs.existsSync(prevOverride)) fs.renameSync(prevOverride, activeOverride);
  } catch (err) {
    appendSupervisorLog('ERR', `Auto-rollback failed: ${err?.message}`);
  }
}

function resolveBundledPostgresBinDir() {
  const exeName = process.platform === 'win32' ? 'postgres.exe' : 'postgres';
  const exeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(exeDir, 'resources', 'pgsql', 'bin'),
    path.join(process.resourcesPath || '', 'pgsql', 'bin'),
    path.join(__dirname, 'pgsql', 'bin'),
    path.join(__dirname, '..', 'vendor', 'pgsql', 'bin'),
    path.join(exeDir, 'pgsql', 'bin'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, exeName))) {
      return dir;
    }
  }
  return null;
}

function isLocalTcpPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (free) => {
      if (settled) return;
      settled = true;
      try { probe.destroy(); } catch {}
      resolve(free);
    };
    probe.setTimeout(350);
    probe.once('connect', () => finish(false));
    probe.once('timeout', () => finish(false));
    probe.once('error', () => {
      const srv = net.createServer();
      srv.once('error', () => finish(false));
      srv.once('listening', () => {
        srv.close(() => finish(true));
      });
      srv.listen(port, '127.0.0.1');
    });
  });
}

async function pickAvailablePostgresPort(preferredPort = 5439) {
  const candidates = Array.from(new Set([preferredPort, 5439, 5440, 5441, 5442, 5443, 5444, 5432]));
  for (const p of candidates) {
    if (await isLocalTcpPortFree(p)) return p;
  }
  return preferredPort;
}

function readPostmasterPidInfo(pgDataDir) {
  const pidFile = path.join(pgDataDir, 'postmaster.pid');
  if (!fs.existsSync(pidFile)) return { exists: false, pid: null, port: null };
  try {
    const lines = fs.readFileSync(pidFile, 'utf-8').split(/\r?\n/);
    const pid = parseInt((lines[0] || '').trim(), 10);
    const port = parseInt((lines[3] || '').trim(), 10);
    return {
      exists: true,
      pid: Number.isFinite(pid) ? pid : null,
      port: Number.isFinite(port) ? port : null,
    };
  } catch {
    return { exists: true, pid: null, port: null };
  }
}

function updatePostgresConfPort(confPath, newPort) {
  try {
    if (!fs.existsSync(confPath)) return;
    const raw = fs.readFileSync(confPath, 'utf-8');
    if (/^\s*port\s*=/m.test(raw)) {
      fs.writeFileSync(confPath, raw.replace(/^\s*port\s*=.*$/gm, `port = ${newPort}`), 'utf-8');
    } else {
      fs.appendFileSync(confPath, `\nport = ${newPort}\n`, 'utf-8');
    }
  } catch {}
}

function runCommandAsync(exePath, args, extraEnv = {}, timeoutMs = 45000) {
  const exeDir = path.dirname(process.execPath);
  const binDir = path.dirname(exePath);
  const currentPath = process.env.PATH || process.env.Path || '';
  const mergedPath = [binDir, exeDir, currentPath].filter(Boolean).join(path.delimiter);
  return new Promise((resolve) => {
    execFile(
      exePath,
      args,
      {
        env: { ...process.env, PATH: mergedPath, Path: mergedPath, ...extraEnv },
        windowsHide: true,
        timeout: timeoutMs,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? err.code || 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      }
    );
  });
}

function sanitizePgIdentifier(raw, fallback) {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_]/g, '');
  if (!cleaned || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned)) return fallback;
  return cleaned;
}

async function ensureEmbeddedPostgresReady(dataDir) {
  const pgBin = resolveBundledPostgresBinDir();
  if (!pgBin) {
    if (process.platform === 'win32') {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          "Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'Running' } | Start-Service -ErrorAction SilentlyContinue",
        ],
        { windowsHide: true, timeout: 6000 },
        () => {}
      );
    }
    return false;
  }

  const ext = process.platform === 'win32' ? '.exe' : '';
  const requiredExes = ['postgres', 'initdb', 'pg_ctl', 'psql', 'pg_dump'];
  const missing = requiredExes
    .map((name) => `${name}${ext}`)
    .filter((file) => !fs.existsSync(path.join(pgBin, file)));
  missingPgBinaries = missing;

  const initdbExe = path.join(pgBin, `initdb${ext}`);
  const pgCtlExe = path.join(pgBin, `pg_ctl${ext}`);
  const psqlExe = path.join(pgBin, `psql${ext}`);

  const pgDataDir = path.join(dataDir, 'pgdata');
  const pgLogFile = path.join(dataDir, 'postgres.log');
  const pgConfigFile = path.join(dataDir, 'postgres_config.json');

  embeddedPgBinDir = pgBin;
  embeddedPgDataDir = pgDataDir;

  if (missing.length > 0) {
    appendSupervisorLog(
      'ERR',
      `Embedded PostgreSQL 16 bundle in "${pgBin}" is INCOMPLETE! Missing: ${missing.join(', ')}. Rebuild Server Setup installer with full vendor/pgsql binaries.`
    );
    writeSupervisorState({ pgReady: false, missingPgBinaries: missing });
    return false;
  }

  let existingCfg = null;
  if (fs.existsSync(pgConfigFile)) {
    try {
      existingCfg = JSON.parse(fs.readFileSync(pgConfigFile, 'utf-8').replace(/^\uFEFF/, ''));
    } catch {}
  }

  if (existingCfg && existingCfg.enabled && existingCfg.managedByEmbeddedServer === false) {
    activePgPort = Number(existingCfg.port || 5432);
    return true;
  }

  const pgVersionFile = path.join(pgDataDir, 'PG_VERSION');
  const isFirstInit = !fs.existsSync(pgVersionFile);

  const pgUser = sanitizePgIdentifier(existingCfg?.user, 'anbarmeh_admin');
  const pgDatabase = sanitizePgIdentifier(existingCfg?.database, 'anbarmeh_erp');
  const pgPassword = existingCfg?.password || crypto.randomBytes(24).toString('hex');
  let pgPort = Number(existingCfg?.port || 0);

  if (isFirstInit) {
    appendSupervisorLog('INFO', 'Initializing Embedded PostgreSQL 16 cluster (127.0.0.1 loopback-only)...');
    if (fs.existsSync(pgDataDir)) {
      try {
        fs.rmSync(pgDataDir, { recursive: true, force: true });
      } catch {}
    }
    fs.mkdirSync(pgDataDir, { recursive: true });
    if (process.platform === 'win32') {
      try {
        execFileSync(
          'icacls',
          [
            pgDataDir,
            '/grant', '*S-1-5-18:(OI)(CI)F',
            '/grant', '*S-1-5-32-544:(OI)(CI)F',
            '/grant', '*S-1-5-32-545:(OI)(CI)F',
            '/grant', '*S-1-5-11:(OI)(CI)F',
            '/T', '/C', '/Q',
          ],
          { windowsHide: true, timeout: 10000, stdio: 'ignore' }
        );
      } catch {}
    }
    pgPort = await pickAvailablePostgresPort(5439);

    const tmpPwFile = path.join(dataDir, `.pginit_${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmpPwFile, pgPassword, { encoding: 'utf-8', mode: 0o600 });
      const initRes = await runCommandAsync(
        initdbExe,
        ['-D', pgDataDir, '-U', pgUser, '-E', 'UTF8', '--locale=C', '--auth=scram-sha-256', `--pwfile=${tmpPwFile}`],
        {},
        60000
      );
      if (!initRes.ok) {
        const isMissingDll = initRes.code === 3221225781 || initRes.code === -1073741515;
        appendSupervisorLog(
          'ERR',
          isMissingDll
            ? 'initdb failed with 0xC0000135 (missing Visual C++ 2015-2022 Redistributable x64 / vcruntime140.dll).'
            : `initdb failed (code ${initRes.code}): ${initRes.stderr || initRes.stdout}`
        );
        return false;
      }
    } finally {
      try {
        if (fs.existsSync(tmpPwFile)) fs.unlinkSync(tmpPwFile);
      } catch {}
    }

    const cpuCount = Math.max(1, os.cpus()?.length || 1);
    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const pgSharedBuffers = totalMemMb <= 4096 ? '128MB' : totalMemMb <= 8192 ? '256MB' : '512MB';
    const pgEffectiveCache = totalMemMb <= 4096 ? '512MB' : totalMemMb <= 8192 ? '1GB' : '2GB';
    const isLowCoreServer = cpuCount <= 2;

    const confPath = path.join(pgDataDir, 'postgresql.conf');
    const hardenedConf = [
      '',
      '# AnbarMeh Enterprise Security Hardening — LOOPBACK ISOLATION & 1-vCPU / 500-USER TUNING',
      "listen_addresses = '127.0.0.1'",
      `port = ${pgPort}`,
      'max_connections = 200',
      `shared_buffers = ${pgSharedBuffers}`,
      `effective_cache_size = ${pgEffectiveCache}`,
      'work_mem = 4MB',
      'maintenance_work_mem = 64MB',
      `max_worker_processes = ${isLowCoreServer ? 2 : 4}`,
      `max_parallel_workers = ${isLowCoreServer ? 0 : 2}`,
      `max_parallel_workers_per_gather = ${isLowCoreServer ? 0 : 1}`,
      `autovacuum_max_workers = ${isLowCoreServer ? 1 : 2}`,
      'autovacuum_naptime = 60s',
      'checkpoint_timeout = 15min',
      'checkpoint_completion_target = 0.9',
      'max_wal_size = 1GB',
      'wal_level = minimal',
      'wal_compression = pglz',
      'max_wal_senders = 0',
      'synchronous_commit = on',
      'commit_delay = 5000',
      'logging_collector = off',
      "password_encryption = 'scram-sha-256'",
      '',
    ].join('\n');
    fs.appendFileSync(confPath, hardenedConf, 'utf-8');

    const hbaPath = path.join(pgDataDir, 'pg_hba.conf');
    const hardenedHba = [
      '# AnbarMeh Enterprise Security Policy — Loopback ONLY',
      'host    all             all             127.0.0.1/32            scram-sha-256',
      'host    all             all             ::1/128                 scram-sha-256',
      '',
    ].join('\n');
    fs.writeFileSync(hbaPath, hardenedHba, 'utf-8');
  } else {
    pgPort = pgPort || 5439;
    // Upgrade legacy 60/120-connection & 64MB/256MB buffer configs safely + tune for 1-vCPU servers
    try {
      const cpuCount = Math.max(1, os.cpus()?.length || 1);
      const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
      const pgSharedBuffers = totalMemMb <= 4096 ? '128MB' : totalMemMb <= 8192 ? '256MB' : '512MB';
      const pgEffectiveCache = totalMemMb <= 4096 ? '512MB' : totalMemMb <= 8192 ? '1GB' : '2GB';
      const isLowCoreServer = cpuCount <= 2;

      const confPath = path.join(pgDataDir, 'postgresql.conf');
      if (fs.existsSync(confPath)) {
        const rawConf = fs.readFileSync(confPath, 'utf-8');
        let nextConf = rawConf
          .replace(/^\s*max_connections\s*=\s*(?:60|120)\b/gm, 'max_connections = 200')
          .replace(/^\s*shared_buffers\s*=\s*(?:64MB|256MB|512MB)\b/gm, `shared_buffers = ${pgSharedBuffers}`)
          .replace(/^\s*effective_cache_size\s*=\s*(?:192MB|1GB|2GB)\b/gm, `effective_cache_size = ${pgEffectiveCache}`)
          .replace(/^\s*maintenance_work_mem\s*=\s*32MB\b/gm, 'maintenance_work_mem = 64MB');

        if (isLowCoreServer && !/^\s*max_parallel_workers_per_gather\s*=/m.test(nextConf)) {
          nextConf += [
            '',
            '# 1-vCPU Low-Contention PostgreSQL Tuning',
            'max_worker_processes = 2',
            'max_parallel_workers = 0',
            'max_parallel_workers_per_gather = 0',
            'autovacuum_max_workers = 1',
            'checkpoint_completion_target = 0.9',
            'wal_compression = pglz',
            '',
          ].join('\n');
        }
        if (nextConf !== rawConf) {
          fs.writeFileSync(confPath, nextConf, 'utf-8');
        }
      }
    } catch {}
  }

  activePgPort = pgPort;

  const pidFile = path.join(pgDataDir, 'postmaster.pid');
  const pidInfo = readPostmasterPidInfo(pgDataDir);
  let pgAlreadyRunning = false;

  if (pidInfo.exists && pidInfo.pid && isPidAlive(pidInfo.pid)) {
    const runningPort = pidInfo.port || pgPort;
    if (!(await isLocalTcpPortFree(runningPort))) {
      const quickStatus = await runCommandAsync(pgCtlExe, ['-D', pgDataDir, 'status'], {}, 5000);
      if (quickStatus.ok) {
        pgAlreadyRunning = true;
        pgPort = runningPort;
        activePgPort = pgPort;
      }
    }
  }

  if (!pgAlreadyRunning) {
    if (fs.existsSync(pidFile)) {
      try { fs.unlinkSync(pidFile); } catch {}
    }

    if (!(await isLocalTcpPortFree(pgPort))) {
      const freePort = await pickAvailablePostgresPort(5439);
      if (freePort !== pgPort) {
        appendSupervisorLog('WARN', `Port ${pgPort} occupied; switching Embedded PG to ${freePort}.`);
        pgPort = freePort;
        activePgPort = pgPort;
        updatePostgresConfPort(path.join(pgDataDir, 'postgresql.conf'), pgPort);
      }
    }

    const startRes = await runCommandAsync(
      pgCtlExe,
      ['-D', pgDataDir, '-l', pgLogFile, '-o', `-h 127.0.0.1 -p ${pgPort}`, '-w', '-t', '15', 'start'],
      {},
      25000
    );
    if (!startRes.ok) {
      appendSupervisorLog('ERR', `pg_ctl start failed: ${startRes.stderr || startRes.stdout}`);
      return false;
    }
  }

  let dbInitialized = Boolean(existingCfg?.dbInitialized && existingCfg?.database === pgDatabase);
  if (!dbInitialized) {
    const checkDbRes = await runCommandAsync(
      psqlExe,
      ['-h', '127.0.0.1', '-p', String(pgPort), '-U', pgUser, '-d', 'postgres', '-tAc', `SELECT 1 FROM pg_database WHERE datname='${pgDatabase}'`],
      { PGPASSWORD: pgPassword },
      10000
    );
    if (checkDbRes.ok && checkDbRes.stdout.trim() !== '1') {
      await runCommandAsync(
        psqlExe,
        ['-h', '127.0.0.1', '-p', String(pgPort), '-U', pgUser, '-d', 'postgres', '-c', `CREATE DATABASE "${pgDatabase}" ENCODING 'UTF8';`],
        { PGPASSWORD: pgPassword },
        12000
      );
      dbInitialized = true;
    } else if (checkDbRes.ok) {
      dbInitialized = true;
    }
  }

  if (
    !existingCfg ||
    existingCfg.port !== pgPort ||
    existingCfg.database !== pgDatabase ||
    existingCfg.user !== pgUser ||
    existingCfg.password !== pgPassword ||
    existingCfg.dbInitialized !== dbInitialized ||
    !existingCfg.enabled
  ) {
    const configPayload = {
      enabled: true,
      host: '127.0.0.1',
      port: pgPort,
      database: pgDatabase,
      user: pgUser,
      password: pgPassword,
      ssl: false,
      managedByEmbeddedServer: true,
      dbInitialized,
    };
    fs.writeFileSync(pgConfigFile, JSON.stringify(configPayload, null, 2), { encoding: 'utf-8', mode: 0o600 });
  }

  appendSupervisorLog('INFO', `Embedded PostgreSQL 16 active on 127.0.0.1:${pgPort} (Database: ${pgDatabase})`);
  return true;
}

function stopEmbeddedPostgresSync() {
  if (!embeddedPgBinDir || !embeddedPgDataDir) return;
  const ext = process.platform === 'win32' ? '.exe' : '';
  const pgCtlExe = path.join(embeddedPgBinDir, `pg_ctl${ext}`);
  if (!fs.existsSync(pgCtlExe) || !fs.existsSync(path.join(embeddedPgDataDir, 'PG_VERSION'))) return;
  try {
    execFileSync(pgCtlExe, ['-D', embeddedPgDataDir, '-m', 'fast', 'stop'], {
      windowsHide: true,
      timeout: 10000,
      stdio: 'ignore',
    });
    appendSupervisorLog('INFO', 'Embedded PostgreSQL 16 stopped cleanly.');
  } catch {}
}

function probePortIdentity(port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status) => {
      if (settled) return;
      settled = true;
      resolve(status);
    };

    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        if (body.length < 16384) body += String(chunk);
      });
      res.on('end', () => {
        if (res.statusCode === 200) {
          try {
            const json = JSON.parse(body);
            if (
              json &&
              (json.service === 'AnbarMeh-Central-Server' ||
                json.serverMode === 'centralized_multiuser' ||
                json.app === 'AnbarMeh')
            ) {
              return finish('anbarmeh');
            }
          } catch {}
        }
        finish('occupied_other');
      });
    });
    req.on('error', async (err) => {
      if (err && err.code === 'ECONNREFUSED') {
        const free = await isLocalTcpPortFree(port);
        return finish(free ? 'free' : 'busy');
      }
      finish('busy');
    });
    req.on('timeout', () => {
      req.destroy();
      finish('busy');
    });
  });
}

async function probePortWithRetries(port, attempts = 4, delayMs = 700) {
  let lastStatus = 'busy';
  for (let i = 0; i < attempts; i++) {
    lastStatus = await probePortIdentity(port, 2500);
    if (lastStatus === 'anbarmeh' || lastStatus === 'free') {
      return lastStatus;
    }
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return lastStatus;
}

async function waitForServerReady(port, maxAttempts = 60) {
  for (let i = 0; i < maxAttempts; i++) {
    if ((await probePortIdentity(port, 2000)) === 'anbarmeh') return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function stopCentralServerProcess() {
  if (!serverProcess) return;
  const proc = serverProcess;
  serverProcess = null;
  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    proc.once('exit', done);
    try { proc.kill('SIGTERM'); } catch { done(); }
    setTimeout(() => {
      try { if (!proc.killed) proc.kill('SIGKILL'); } catch {}
      done();
    }, 3500);
  });
}

async function startCentralServer(dataDir) {
  // Always honor the exact configuredPort saved in server_node_config.json.
  // NEVER auto-switch to 3010 or overwrite server_node_config.json!
  activePort = resolveConfiguredPort(dataDir);
  const identity = await probePortWithRetries(activePort, 4, 700);
  if (identity === 'anbarmeh') {
    writeSupervisorState({ portStatus: 'active' });
    return true;
  }
  if (identity === 'busy') {
    appendSupervisorLog(
      'WARN',
      `Configured port ${activePort} is temporarily busy/starting; keeping configured port ${activePort} and waiting for next health check without switching ports.`
    );
    writeSupervisorState({ portStatus: 'busy_waiting' });
    return false;
  }
  if (identity === 'occupied_other') {
    appendSupervisorLog(
      'ERR',
      `Configured port ${activePort} is currently occupied by another non-AnbarMeh service. Refusing to silently switch ports or overwrite server_node_config.json; please free port ${activePort} or change the port explicitly in Settings.`
    );
    writeSupervisorState({ portStatus: 'occupied_conflict' });
    return false;
  }

  const resolved = resolveServerBundlePath(dataDir);
  const serverPath = resolved.path;
  if (!fs.existsSync(serverPath)) {
    appendSupervisorLog('ERR', `Server bundle not found at ${serverPath}`);
    return false;
  }

  const cpuCount = Math.max(1, os.cpus()?.length || 1);
  const uvPoolSize = String(Math.min(16, Math.max(4, cpuCount * 2)));
  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    UV_THREADPOOL_SIZE: uvPoolSize,
    PORT: String(activePort),
    DATA_DIR: dataDir,
    ANBARMEH_INSTALL_DIR: path.dirname(process.execPath),
    ...(embeddedPgBinDir ? { ANBARMEH_PG_BIN_DIR: embeddedPgBinDir } : {}),
  };
  delete childEnv.NODE_OPTIONS;

  let earlyExitCode = null;
  const spawnedProc = spawn(process.execPath, [serverPath], {
    cwd: resolved.isOverride ? path.dirname(resolveBundledServerPath()) : path.dirname(path.dirname(serverPath)),
    env: childEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProcess = spawnedProc;
  writeSupervisorState({ portStatus: 'starting' });

  spawnedProc.stdout?.on('data', (chunk) => {
    appendSupervisorLog('API', String(chunk).trim());
  });
  spawnedProc.stderr?.on('data', (chunk) => {
    appendSupervisorLog('ERR', String(chunk).trim());
  });

  spawnedProc.on('exit', (code) => {
    if (serverProcess === spawnedProc) {
      serverProcess = null;
      earlyExitCode = code;
      writeSupervisorState({ lastExitCode: code });
      if (!isShuttingDown) {
        setTimeout(() => {
          if (!isShuttingDown && !serverProcess) {
            void ensureEmbeddedPostgresReady(dataDir).then(() => startCentralServer(dataDir));
          }
        }, 2500);
      }
    }
  });

  const ready = await waitForServerReady(activePort, 60);
  if ((!ready || earlyExitCode !== null) && resolved.isOverride) {
    appendSupervisorLog('ERR', 'Updated server.cjs failed healthcheck. Rolling back...');
    await stopCentralServerProcess();
    rollbackFailedOverrideBundle(dataDir);
    return await startCentralServer(dataDir);
  }
  if (ready) {
    writeSupervisorState({ portStatus: 'active' });
  }
  return ready;
}

async function shutdownSupervisor(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  appendSupervisorLog('INFO', `Supervisor shutting down on signal ${signal}...`);
  await stopCentralServerProcess();
  stopEmbeddedPostgresSync();
  try {
    if (supervisorPidFile && fs.existsSync(supervisorPidFile)) {
      fs.unlinkSync(supervisorPidFile);
    }
  } catch {}
  process.exit(0);
}

function isTcpPortAccepting(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

async function isEmbeddedPostgresHealthyFast(dataDir) {
  if (!activePgPort) return false;
  const pidInfo = readPostmasterPidInfo(path.join(dataDir, 'pgdata'));
  if (!pidInfo.exists || !pidInfo.pid || !isPidAlive(pidInfo.pid)) {
    return false;
  }
  return await isTcpPortAccepting(pidInfo.port || activePgPort, 600);
}

async function main() {
  const dataDir = resolveAppDataDir();
  const isPgInitOnly = process.argv.includes('--init-pg-only');
  if (isPgInitOnly) {
    supervisorLogFile = path.join(dataDir, 'supervisor.log');
    appendSupervisorLog('INFO', `Installer pre-provisioning Embedded PostgreSQL 16 in: ${dataDir}`);
    const pgReady = await ensureEmbeddedPostgresReady(dataDir);
    appendSupervisorLog(pgReady ? 'INFO' : 'WARN', `Installer PostgreSQL pre-provisioning finished (ready=${pgReady})`);
    process.exit(pgReady ? 0 : 1);
    return;
  }

  acquireSupervisorLock(dataDir);
  appendSupervisorLog('INFO', `AnbarMeh 24/7 Boot Supervisor started (PID ${process.pid}, DataDir: ${dataDir})`);

  await ensureEmbeddedPostgresReady(dataDir);
  await startCentralServer(dataDir);

  // Zero-spawn lightweight self-healing watchdog (only spawns pg_ctl/recovery if PG or API stops responding)
  setInterval(async () => {
    if (isShuttingDown) return;
    try {
      const configuredPort = resolveConfiguredPort(dataDir);
      if (configuredPort && configuredPort !== activePort) {
        if ((await probePortIdentity(configuredPort)) === 'anbarmeh') {
          activePort = configuredPort;
        }
      }
      let pgReady = await isEmbeddedPostgresHealthyFast(dataDir);
      if (!pgReady) {
        pgReady = await ensureEmbeddedPostgresReady(dataDir);
      }
      if (pgReady && !serverProcess) {
        const identity = await probePortIdentity(configuredPort);
        if (identity !== 'anbarmeh') {
          await startCentralServer(dataDir);
        }
      }
      writeSupervisorState();
    } catch (err) {
      appendSupervisorLog('WARN', `Watchdog tick error: ${err?.message}`);
    }
  }, 30000);

  process.on('SIGTERM', () => void shutdownSupervisor('SIGTERM'));
  process.on('SIGINT', () => void shutdownSupervisor('SIGINT'));
  process.on('SIGBREAK', () => void shutdownSupervisor('SIGBREAK'));
}

main().catch((err) => {
  appendSupervisorLog('ERR', `Fatal supervisor error: ${err?.stack || err}`);
  process.exit(1);
});
