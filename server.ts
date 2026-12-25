import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import net from 'net';
import zlib from 'zlib';
import { execFile, execFileSync } from 'child_process';
import { resolveCentralDataDir } from './src/server/dataDirResolver.ts';

function execFileAsync(
  file: string,
  args: string[],
  options: { timeout?: number; windowsHide?: boolean; maxBuffer?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: options.timeout ?? 10000,
        windowsHide: options.windowsHide ?? true,
        maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          (error as any).stdout = stdout;
          (error as any).stderr = stderr;
          reject(error);
        } else {
          resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        }
      }
    );
  });
}
import { serverStore, getDefaultServerState, MASKED_SECRET_SENTINEL, type ServerDatabaseState } from './src/server/serverStore.ts';
import { sqliteEngine } from './src/server/sqliteEngine.ts';
import { postgresEngine, generateEnterpriseSqlDump, generateBestPostgresqlBackupAsync } from './src/server/postgresEngine.ts';
import { reportJobQueue, type HeavyReportJobType } from './src/server/reportJobQueue.ts';
import { windowsServiceManager } from './src/server/windowsServiceManager.ts';
import {
  validateGitHubRepoSlug,
  validateGitHubBranch,
  canBuildSourceLocally,
  readCurrentPackageVersion,
  fetchLatestGitHubRelease,
  downloadAndStageGitHubUpdate,
  getUpdaterLocalState,
  rollbackOverrideBundleOnDisk,
  GitHubUpdateHistoryRecord,
  GitHubUpdateStrategy,
} from './src/server/githubUpdater.ts';
import {
  resolveClientReleasesDirs,
  listClientReleases,
  findLatestClientRelease,
  resolveSafeClientReleaseFile,
} from './src/server/clientReleases.ts';
import { 
  dispatchBackupToMessengers, sendTelegramMessage, sendBaleMessage, generateBackupSummary 
} from './src/server/messengerService.ts';
import { MessengerBackupConfig } from './src/types';
import { db } from './src/db/index.ts';
import {
  verifyPassword,
  hashPassword,
  isPasswordHashed,
  sanitizePayload,
  ACTIVE_SECURITY_SHIELDS,
  getAccountLockoutStatus,
  recordFailedLogin,
  recordSuccessfulLogin,
  normalizeUsername,
  toEnglishDigits,
  toPersianDigits
} from './src/utils/security.ts';
import {
  formatHardwareCodeFromRaw,
  generateActivationCodeForHardware,
  verifyServerActivationCode
} from './src/utils/hardwareLicense.ts';

const RUNTIME_SESSION_SECRET =
  (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 32
    ? process.env.SESSION_SECRET.trim()
    : '') || crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_ACTIVE_SESSIONS = 10000;
const MAX_PASSWORD_LENGTH = 256;
const DUMMY_SCRYPT_SALT = '00112233445566778899aabbccddeeff';
const activeSessions = new Map<string, { sessionId: string; userId: string; role: string; expiresAt: number }>();

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashPasswordServerScryptAsync(plainPassword: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(String(plainPassword).trim(), salt, 64);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

async function verifyPasswordServerAsync(plainPassword: string, storedHash: string | undefined, username = ''): Promise<boolean> {
  if (!storedHash || !plainPassword) return false;
  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || !parts[1] || !parts[2]) return false;
    const salt = parts[1];
    const expectedBuf = Buffer.from(parts[2], 'hex');
    if (expectedBuf.length === 0) return false;
    const trimmed = String(plainPassword).trim();
    const candidates = Array.from(new Set([trimmed, toEnglishDigits(trimmed), toPersianDigits(trimmed)]));
    for (const cand of candidates) {
      const derived = await scryptAsync(cand, salt, expectedBuf.length);
      if (derived.length === expectedBuf.length && crypto.timingSafeEqual(derived, expectedBuf)) {
        return true;
      }
    }
    return false;
  }
  return verifyPassword(plainPassword, storedHash, username);
}

async function hashUserPasswordsOnServerAsync(usersList: any[]): Promise<any[]> {
  if (!Array.isArray(usersList)) return [];
  return Promise.all(
    usersList.map(async (u) => {
      const rawPass = typeof u?.password === 'string' ? u.password : '';
      if (!rawPass || rawPass === MASKED_SECRET_SENTINEL || rawPass.startsWith('scrypt$') || isPasswordHashed(rawPass)) {
        return u;
      }
      return { ...u, password: await hashPasswordServerScryptAsync(rawPass) };
    })
  );
}

async function ensureAllStoredUsersScryptHashedAsync(): Promise<void> {
  try {
    const st = serverStore.getState();
    const users = st.users || [];
    const needsUpgrade = users.some(
      (u) => typeof u?.password === 'string' && u.password.length > 0 && !u.password.startsWith('scrypt$') && !isPasswordHashed(u.password)
    );
    if (!needsUpgrade) return;
    const hashedUsers = await hashUserPasswordsOnServerAsync(users);
    serverStore.updateState({ users: hashedUsers }, undefined, { skipSse: true });
  } catch (e) {
    console.warn('[Security] Failed to auto-hash legacy user credentials:', (e as any)?.message);
  }
}

function createSignedSessionToken(user: { id: string; role: string }): string {
  const now = Date.now();
  if (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
    for (const [sid, rec] of activeSessions.entries()) {
      if (rec.expiresAt <= now) activeSessions.delete(sid);
    }
    while (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
      const oldestSid = activeSessions.keys().next().value;
      if (oldestSid === undefined) break;
      activeSessions.delete(oldestSid);
    }
  }
  const sessionId = crypto.randomBytes(16).toString('hex');
  const expiresAt = now + SESSION_TTL_MS;
  const payload = `${sessionId}.${expiresAt}`;
  const signature = crypto.createHmac('sha256', RUNTIME_SESSION_SECRET).update(payload).digest('hex');
  activeSessions.set(sessionId, { sessionId, userId: user.id, role: user.role, expiresAt });
  return `${payload}.${signature}`;
}

function revokeUserSessions(userId: string, exceptSessionId?: string) {
  for (const [sid, rec] of activeSessions.entries()) {
    if (rec.userId === userId && sid !== exceptSessionId) {
      activeSessions.delete(sid);
    }
  }
}

function revokeAllOtherSessions(exceptSessionId?: string) {
  for (const sid of Array.from(activeSessions.keys())) {
    if (sid !== exceptSessionId) {
      activeSessions.delete(sid);
    }
  }
}

function verifySignedSessionToken(token: string | undefined): { sessionId: string; user: any } | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [sessionId, expStr, sigHex] = parts;
  if (!sessionId || !expStr || !sigHex) return null;
  const expiresAt = Number(expStr);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;

  const expectedSig = crypto.createHmac('sha256', RUNTIME_SESSION_SECRET).update(`${sessionId}.${expStr}`).digest('hex');
  const actualBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedSig, 'hex');
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  const sessionRecord = activeSessions.get(sessionId);
  if (!sessionRecord || sessionRecord.expiresAt <= Date.now()) {
    activeSessions.delete(sessionId);
    return null;
  }

  const users = serverStore.getState().users || [];
  const liveUser = users.find((u) => u.id === sessionRecord.userId);
  if (!liveUser || liveUser.isActive === false) {
    activeSessions.delete(sessionId);
    return null;
  }

  return { sessionId, user: liveUser };
}

function sanitizeUserForClient(u: any): any {
  if (!u || typeof u !== 'object') return u;
  const { password: _omitted, ...safe } = u;
  return safe;
}

function sanitizeMessengerConfigForClient(cfg: MessengerBackupConfig | undefined): any {
  if (!cfg) return cfg;
  return {
    ...cfg,
    telegram: {
      ...(cfg.telegram || { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true }),
      botToken: cfg.telegram?.botToken ? MASKED_SECRET_SENTINEL : '',
      hasBotToken: Boolean(cfg.telegram?.botToken || process.env.TELEGRAM_BOT_TOKEN),
    },
    bale: {
      ...(cfg.bale || { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true }),
      botToken: cfg.bale?.botToken ? MASKED_SECRET_SENTINEL : '',
      hasBotToken: Boolean(cfg.bale?.botToken || process.env.BALE_BOT_TOKEN),
    },
  };
}

function filterMessagesForUser(messages: any[], authUser?: { id: string; role: string }): any[] {
  if (!Array.isArray(messages)) return [];
  if (!authUser || authUser.role === 'SystemAdmin') return messages;
  return messages.filter(
    (m) => !m?.recipientId || m.senderId === authUser.id || m.recipientId === authUser.id
  );
}

function filterNotificationsForUser(notifications: any[], authUser?: { id: string; role: string }): any[] {
  if (!Array.isArray(notifications)) return [];
  if (!authUser || authUser.role === 'SystemAdmin') return notifications;
  return notifications.filter(
    (n) => !n?.targetUserId || n.targetUserId === authUser.id
  );
}

function filterAuditLogsForUser(auditLogs: any[], authUser?: { id: string; role: string }): any[] {
  if (!Array.isArray(auditLogs)) return [];
  if (!authUser || authUser.role === 'SystemAdmin') return auditLogs;
  return auditLogs
    .filter((l) => l?.userId === authUser.id)
    .map((l) => {
      if (l && typeof l.details === 'object' && l.details !== null) {
        const { ip: _ip, userAgent: _ua, ...safeDetails } = l.details;
        return { ...l, details: safeDetails };
      }
      return l;
    });
}

function sanitizeStateForClient(state: any, authUser?: { id: string; role: string }): any {
  if (!state || typeof state !== 'object') return state;
  const isAdmin = !authUser || authUser.role === 'SystemAdmin';
  return {
    ...state,
    users: Array.isArray(state.users) ? state.users.map(sanitizeUserForClient) : [],
    messengerConfig: isAdmin && state.messengerConfig ? sanitizeMessengerConfigForClient(state.messengerConfig) : undefined,
    messages: filterMessagesForUser(state.messages || [], authUser),
    notifications: filterNotificationsForUser(state.notifications || [], authUser),
    auditLogs: filterAuditLogsForUser(state.auditLogs || [], authUser),
  };
}

function sanitizePartialForClient(partial: any, authUser?: { id: string; role: string }): any {
  if (!partial || typeof partial !== 'object') return partial;
  const isAdmin = !authUser || authUser.role === 'SystemAdmin';
  const next: any = { ...partial };
  if (Array.isArray(next.users)) {
    next.users = next.users.map(sanitizeUserForClient);
  }
  if ('messengerConfig' in next) {
    if (isAdmin && next.messengerConfig) {
      next.messengerConfig = sanitizeMessengerConfigForClient(next.messengerConfig);
    } else {
      delete next.messengerConfig;
    }
  }
  if (Array.isArray(next.messages)) {
    next.messages = filterMessagesForUser(next.messages, authUser);
  }
  if (Array.isArray(next.notifications)) {
    next.notifications = filterNotificationsForUser(next.notifications, authUser);
  }
  if (Array.isArray(next.auditLogs)) {
    next.auditLogs = filterAuditLogsForUser(next.auditLogs, authUser);
  }
  return next;
}

function isLoopbackRemoteAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function getTrustedClientIp(req: express.Request): string {
  const remoteAddr = req.socket?.remoteAddress || 'unknown-ip';
  if (process.env.TRUST_PROXY === 'true' && isLoopbackRemoteAddress(remoteAddr)) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded && net.isIP(forwarded)) return forwarded;
  }
  return remoteAddr;
}

function isAllowedCorsOrigin(
  origin: string | undefined,
  reqHostHeader: string | undefined,
  forwardedHostHeader?: string | undefined
): boolean {
  if (!origin) return false;
  const raw = origin.trim();
  if (raw === 'tauri://localhost' || raw === 'https://tauri.localhost' || raw === 'app://localhost') {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const normalizeHostPort = (rawHost: string, proto: string): string => {
    const lower = String(rawHost || '').trim().toLowerCase();
    if (proto === 'https:' && lower.endsWith(':443')) return lower.slice(0, -4);
    if (proto === 'http:' && lower.endsWith(':80')) return lower.slice(0, -3);
    return lower;
  };
  const originHostNorm = normalizeHostPort(parsed.host, parsed.protocol);
  if (reqHostHeader && originHostNorm === normalizeHostPort(reqHostHeader, parsed.protocol)) {
    return true;
  }
  if (forwardedHostHeader) {
    const cleanForwarded = String(forwardedHostHeader).split(',')[0].trim();
    if (cleanForwarded && originHostNorm === normalizeHostPort(cleanForwarded, parsed.protocol)) {
      return true;
    }
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'tauri.localhost') {
    return true;
  }
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) || /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return true;
  }
  const extraAllowed = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (extraAllowed.includes(raw.toLowerCase()) || extraAllowed.includes(host)) {
    return true;
  }
  return false;
}

const DEFAULT_MESSENGER_CONFIG: MessengerBackupConfig = {
  telegram: { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true },
  bale: { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true },
  autoSendIntervalHours: 24,
  includeSummaryText: true,
};
import { 
  warehouses, items, itemGroups, inventory, transfers, 
  contractors, boms, purchaseRequests, stockCounts, operatorLogs, projects, backups 
} from './src/db/schema.ts';

const SERVER_ROOT_DIR = process.cwd();

// ============================================================================
//  WINDOWS / LINUX HARDWARE FINGERPRINT, LICENSE LOCK & LAN PORT CONFIGURATION
// ============================================================================
interface ServerNodeConfig {
  configuredPort: number | null;
  activatedLicenseKey: string | null;
  activatedAt: string | null;
  hardwareCode: string | null;
  githubRepo?: string | null;
  githubBranch?: string | null;
  installedCommitSha?: string | null;
  lastGitHubUpdate?: GitHubUpdateHistoryRecord | null;
  latestAvailableUpdate?: {
    tagName: string;
    version: string;
    hasUpdate: boolean;
    checkedAt: string;
  } | null;
}

const NODE_CONFIG_DIR = resolveCentralDataDir();
const NODE_CONFIG_FILE = path.join(NODE_CONFIG_DIR, 'server_node_config.json');
const RUNNER_BAT_FILE = path.join(NODE_CONFIG_DIR, 'anbarmeh_server_runner.bat');

function extractPortFromRunnerBat(): { port: number | null; mtimeMs: number } {
  try {
    if (fs.existsSync(RUNNER_BAT_FILE)) {
      const stat = fs.statSync(RUNNER_BAT_FILE);
      const content = fs.readFileSync(RUNNER_BAT_FILE, 'utf-8');
      const match = content.match(/set\s+PORT=(\d+)/i);
      if (match && match[1]) {
        const p = Number(match[1]);
        if (!isNaN(p) && p >= 1024 && p <= 65535) {
          return { port: p, mtimeMs: stat.mtimeMs };
        }
      }
    }
  } catch {}
  return { port: null, mtimeMs: 0 };
}

function loadServerNodeConfig(): ServerNodeConfig {
  let result: ServerNodeConfig = {
    configuredPort: null,
    activatedLicenseKey: null,
    activatedAt: null,
    hardwareCode: null,
    githubRepo: null,
    githubBranch: 'main',
    installedCommitSha: null,
    lastGitHubUpdate: null,
  };
  let cfgMtimeMs = 0;

  try {
    if (fs.existsSync(NODE_CONFIG_FILE)) {
      cfgMtimeMs = fs.statSync(NODE_CONFIG_FILE).mtimeMs;
      const rawText = fs.readFileSync(NODE_CONFIG_FILE, 'utf-8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(rawText);
      const portNum = Number(parsed.configuredPort);
      result = {
        configuredPort: !isNaN(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : null,
        activatedLicenseKey: parsed.activatedLicenseKey || null,
        activatedAt: parsed.activatedAt || null,
        hardwareCode: parsed.hardwareCode || null,
        githubRepo: parsed.githubRepo || null,
        githubBranch: parsed.githubBranch || 'main',
        installedCommitSha: parsed.installedCommitSha || null,
        lastGitHubUpdate: parsed.lastGitHubUpdate || null,
        latestAvailableUpdate: parsed.latestAvailableUpdate || null,
      };
    }
  } catch (e) {
    console.warn('[NodeConfig] Failed to read server_node_config.json:', e);
  }

  // Use runner bat port ONLY as a fallback when server_node_config.json has no configuredPort yet
  const runnerInfo = extractPortFromRunnerBat();
  if (runnerInfo.port && !result.configuredPort) {
    result.configuredPort = runnerInfo.port;
  }

  return result;
}

function saveServerNodeConfig(cfg: Partial<ServerNodeConfig>): ServerNodeConfig {
  const current = loadServerNodeConfig();
  const updated: ServerNodeConfig = { ...current, ...cfg };
  try {
    if (!fs.existsSync(NODE_CONFIG_DIR)) {
      fs.mkdirSync(NODE_CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(NODE_CONFIG_FILE, JSON.stringify(updated, null, 2), 'utf-8');
  } catch (e) {
    console.error('[NodeConfig] Failed to save server_node_config.json:', e);
  }
  return updated;
}

let cachedHardwareInfo: {
  hardwareCode: string;
  details: {
    hostname: string;
    platform: string;
    arch: string;
    cpuModel: string;
    cpuCores: number;
    totalMemGb: number;
    macAddress: string;
    osRelease: string;
  };
} | null = null;

function getServerHardwareFingerprint() {
  if (cachedHardwareInfo) return cachedHardwareInfo;

  const cpus = os.cpus() || [];
  const cpuModel = cpus[0]?.model?.trim() || 'Generic-CPU';
  const cpuCores = cpus.length || 1;
  const totalMemGb = Math.round((os.totalmem() / (1024 * 1024 * 1024)) * 10) / 10;
  const hostname = os.hostname() || 'WIN-SERVER';
  const platform = os.platform();
  const arch = os.arch();
  const osRelease = os.release();

  // Find primary physical MAC address
  const interfaces = os.networkInterfaces();
  let macAddress = '00:00:00:00:00:00';
  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name] || [];
    for (const iface of list) {
      if (!iface.internal && iface.mac && iface.mac !== '00:00:00:00:00:00') {
        macAddress = iface.mac.toUpperCase();
        break;
      }
    }
    if (macAddress !== '00:00:00:00:00:00') break;
  }

  // Attempt OS-level hardware UUID (Windows WMIC / Registry MachineGuid or Linux machine-id)
  let osHardwareUuid = '';
  try {
    if (platform === 'win32') {
      const wmicOut = execFileSync('wmic', ['csproduct', 'get', 'uuid'], {
        encoding: 'utf-8',
        timeout: 2500,
        windowsHide: true,
      });
      const lines = wmicOut.split(/\r?\n/).map(l => l.trim()).filter(l => l && l.toLowerCase() !== 'uuid');
      if (lines[0]) osHardwareUuid = lines[0];
    } else if (fs.existsSync('/etc/machine-id')) {
      osHardwareUuid = fs.readFileSync('/etc/machine-id', 'utf-8').trim();
    }
  } catch {
    // Fallback to CPU + MAC + Hostname if WMIC is restricted
  }

  const rawFingerprint = [
    osHardwareUuid || hostname,
    cpuModel,
    cpuCores,
    macAddress !== '00:00:00:00:00:00' ? macAddress : hostname,
    platform,
    arch
  ].join('||');

  const hardwareCode = formatHardwareCodeFromRaw(rawFingerprint);
  cachedHardwareInfo = {
    hardwareCode,
    details: {
      hostname,
      platform,
      arch,
      cpuModel,
      cpuCores,
      totalMemGb,
      macAddress,
      osRelease,
    }
  };
  return cachedHardwareInfo;
}

let cachedLanIps: string[] | null = null;
let lastLanIpScanTime = 0;

function getDetectedLanIps(): string[] {
  const now = Date.now();
  if (cachedLanIps && cachedLanIps.length > 0 && now - lastLanIpScanTime < 15000) {
    return cachedLanIps;
  }

  const interfaces = os.networkInterfaces();
  const preferred192: string[] = [];
  const preferred10: string[] = [];
  const preferred172: string[] = [];
  const otherIps: string[] = [];

  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name] || [];
    for (const iface of list) {
      const isIPv4 = iface.family === 'IPv4' || (iface as any).family === 4;
      if (!iface.internal && isIPv4 && iface.address && !iface.address.startsWith('169.254.')) {
        if (iface.address.startsWith('192.168.')) {
          preferred192.push(iface.address);
        } else if (iface.address.startsWith('10.')) {
          preferred10.push(iface.address);
        } else if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(iface.address)) {
          preferred172.push(iface.address);
        } else {
          otherIps.push(iface.address);
        }
      }
    }
  }

  // Fallback on Windows: parse ipconfig if os.networkInterfaces returned nothing
  if (preferred192.length === 0 && preferred10.length === 0 && os.platform() === 'win32') {
    try {
      const out = execFileSync('ipconfig', [], { encoding: 'utf-8', timeout: 1500, windowsHide: true });
      for (const line of out.split(/\r?\n/)) {
        if (line.toLowerCase().includes('ipv4') || line.toLowerCase().includes('ip address')) {
          const idx = line.indexOf(':');
          if (idx !== -1) {
            const ip = line.slice(idx + 1).replace('(Preferred)', '').trim();
            if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !ip.startsWith('127.') && !ip.startsWith('169.254.')) {
              if (ip.startsWith('192.168.')) preferred192.push(ip);
              else if (ip.startsWith('10.')) preferred10.push(ip);
              else otherIps.push(ip);
            }
          }
        }
      }
    } catch {}
  }

  const combined = Array.from(new Set([...preferred192, ...preferred10, ...preferred172, ...otherIps]));
  cachedLanIps = combined.length > 0 ? combined : ['192.168.1.100'];
  lastLanIpScanTime = now;
  return cachedLanIps;
}

function isServerHardwareLicenseValid(): boolean {
  const hw = getServerHardwareFingerprint();
  const cfg = loadServerNodeConfig();
  if (!cfg.activatedLicenseKey) return false;
  if (verifyServerActivationCode(hw.hardwareCode, cfg.activatedLicenseKey)) return true;
  if (cfg.hardwareCode && verifyServerActivationCode(cfg.hardwareCode, cfg.activatedLicenseKey)) return true;
  return false;
}

const boundPortServers = new Map<number, http.Server>();
let activeCustomPort: number | null = null;

// Global error guard to prevent any unhandled crash in production
process.on('uncaughtException', (err) => {
  console.error('[CRITICAL] Uncaught exception in server process:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('[CRITICAL] Unhandled rejection in server process:', reason);
});

// In-Memory Rate Limiting & DoS Defense Engine (memory-bounded)
interface IpRequestRecord {
  count: number;
  resetAt: number;
}
const MAX_RATE_TRACKER_ENTRIES = 50000;
const ipGlobalTracker = new Map<string, IpRequestRecord>();
const ipSensitiveTracker = new Map<string, IpRequestRecord>();
let totalBlockedAttempts = 0;

function boundedTrackerSet(tracker: Map<string, IpRequestRecord>, key: string, record: IpRequestRecord, now: number) {
  if (tracker.size >= MAX_RATE_TRACKER_ENTRIES && !tracker.has(key)) {
    for (const [k, rec] of tracker.entries()) {
      if (rec.resetAt <= now) tracker.delete(k);
      if (tracker.size < MAX_RATE_TRACKER_ENTRIES * 0.85) break;
    }
    while (tracker.size >= MAX_RATE_TRACKER_ENTRIES) {
      const oldestKey = tracker.keys().next().value;
      if (oldestKey === undefined) break;
      tracker.delete(oldestKey);
    }
  }
  tracker.set(key, record);
}

// Periodic memory cleanup for rate limiter and expired sessions
setInterval(() => {
  const now = Date.now();
  for (const [ip, record] of ipGlobalTracker.entries()) {
    if (record.resetAt <= now) ipGlobalTracker.delete(ip);
  }
  for (const [ip, record] of ipSensitiveTracker.entries()) {
    if (record.resetAt <= now) ipSensitiveTracker.delete(ip);
  }
  for (const [sid, rec] of activeSessions.entries()) {
    if (rec.expiresAt <= now) activeSessions.delete(sid);
  }
}, 60000);

async function startServer() {
  // Initialize PostgreSQL Enterprise engine on startup if configured (falls back seamlessly to SQLite WAL)
  await serverStore.initPostgresOnBoot();
  // Ensure no legacy plaintext user credentials remain on disk or in memory
  await ensureAllStoredUsersScryptHashedAsync();

  // If Embedded PostgreSQL finishes initializing shortly after API startup, auto-attach transparently
  // (Skip endless 10s retry loops on permanent permission/auth errors such as SQLSTATE 42501)
  if (!postgresEngine.isActive() && postgresEngine.isRetryableBootError()) {
    const pgRetryTimer = setInterval(async () => {
      if (postgresEngine.isActive() || !postgresEngine.isRetryableBootError()) {
        clearInterval(pgRetryTimer);
        return;
      }
      try {
        const cfg = postgresEngine.loadEffectiveConfig();
        if (cfg.config && cfg.config.enabled) {
          const connected = await serverStore.initPostgresOnBoot();
          if (connected || !postgresEngine.isRetryableBootError()) {
            clearInterval(pgRetryTimer);
          }
        }
      } catch {}
    }, 10000);
    pgRetryTimer.unref?.();
  }

  const app = express();
  interface SseClientEntry {
    res: express.Response;
    userId: string;
    role: string;
  }
  const sseClients = new Set<SseClientEntry>();

  // 1. Security: Disable X-Powered-By to prevent server stack fingerprinting
  app.disable('x-powered-by');

  const savedNodeConfig = loadServerNodeConfig();

  // Exclusive Port Detection:
  // 1. Explicit CLI --port <n> / --port=<n> (e.g. `tsx server.ts --port 3000` in dev/preview harness).
  // 2. User-configured port saved during installation or in Settings (server_node_config.json) so a stale
  //    PORT=3000 env/script can never override the user's chosen server port on Windows/Linux.
  // 3. Explicit valid process.env.PORT (e.g. Linux systemd / cloud sandbox).
  // 4. Fallback to 3000 ONLY when no port is configured anywhere.
  const isValidApiPort = (p: number) => !isNaN(p) && p >= 1024 && p <= 65535 && p !== 5432 && p !== 5439;
  const parseCliPort = (): number | null => {
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--port' || arg === '-p') {
        const nextVal = parseInt(String(argv[i + 1] || ''), 10);
        if (!isNaN(nextVal)) return nextVal;
      } else if (arg.startsWith('--port=')) {
        const val = parseInt(arg.slice('--port='.length), 10);
        if (!isNaN(val)) return val;
      }
    }
    return null;
  };
  const rawCliPort = parseCliPort();
  const cliPort = rawCliPort !== null && isValidApiPort(rawCliPort) ? rawCliPort : null;
  const envPort = parseInt(String(process.env.PORT || process.env.APP_PORT || process.env.HTTP_PORT || '').trim(), 10);
  const cfgPort = savedNodeConfig.configuredPort && isValidApiPort(savedNodeConfig.configuredPort)
    ? savedNodeConfig.configuredPort
    : null;
  const validEnvPort = isValidApiPort(envPort) ? envPort : null;
  const PORT = cliPort || cfgPort || validEnvPort || 3000;
  let activeListeningPort = PORT;

  const isProductionAssetMode =
    process.env.NODE_ENV === 'production' ||
    (typeof __filename !== 'undefined' && __filename.endsWith('.cjs')) ||
    fs.existsSync(path.join(SERVER_ROOT_DIR, 'dist', 'index.html'));

  // 2. Security: Comprehensive Enterprise HTTP Security Headers + Valid CSP
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(self)');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const isHttps = req.secure || (process.env.TRUST_PROXY === 'true' && isLoopbackRemoteAddress(req.socket?.remoteAddress) && forwardedProto === 'https');
    // Emit HSTS only on genuine HTTPS responses so plain HTTP LAN logins are never upgraded to broken HTTPS
    if (isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    const scriptPolicy = isProductionAssetMode ? "'self'" : "'self' 'unsafe-inline' 'unsafe-eval'";
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; script-src ${scriptPolicy}; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' http: https: ws: wss:; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'self'`
    );
    if (
      req.path.startsWith('/api/auth') ||
      req.path.startsWith('/api/backups') ||
      req.path.startsWith('/api/system') ||
      req.path.startsWith('/api/messenger') ||
      req.path.startsWith('/api/database') ||
      req.path === '/api/export-data'
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }
    res.removeHeader('X-Powered-By');
    res.removeHeader('Server');
    next();
  });

  // 3. Security: Global Sliding-Window IP Rate Limiter (Scaled for 500+ concurrent LAN/NAT users while blocking floods)
  app.use((req, res, next) => {
    if (req.path.startsWith('/assets/') || req.path.match(/\.(js|css|png|jpg|svg|ico|woff2)$/)) {
      return next();
    }

    const clientIp = getTrustedClientIp(req);
    const now = Date.now();
    const WINDOW_MS = 10000; // 10 seconds
    const MAX_REQUESTS = 6000; // supports 500+ concurrent users behind single NAT gateway while blocking DDoS

    let record = ipGlobalTracker.get(clientIp);
    if (!record || record.resetAt <= now) {
      record = { count: 1, resetAt: now + WINDOW_MS };
      boundedTrackerSet(ipGlobalTracker, clientIp, record, now);
    } else {
      record.count += 1;
      if (record.count > MAX_REQUESTS) {
        totalBlockedAttempts += 1;
        res.setHeader('Retry-After', '10');
        return res.status(429).json({
          success: false,
          error: 'تعداد درخواست‌ها بیش از حد مجاز است. لطفاً چند ثانیه صبر نمایید.'
        });
      }
    }
    next();
  });

  // Parse JSON payloads up to 50MB (for bulk imports, attachments, and snapshots)
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // 4. Security: Deep Payload Sanitizer Middleware (Anti-XSS & Prototype Pollution Defense)
  app.use((req, res, next) => {
    if (req.body && typeof req.body === 'object' && ['POST', 'PUT', 'PATCH'].includes(req.method)) {
      try {
        req.body = sanitizePayload(req.body);
      } catch (e) {
        console.warn('[Security] Payload sanitization warning:', e);
      }
    }
    next();
  });

  // Strict Origin-Validated CORS & Private Network Access for Tauri / Electron / Web / Mobile LAN clients
  app.use((req, res, next) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const trustedForwardedHost =
      process.env.TRUST_PROXY === 'true' && isLoopbackRemoteAddress(req.socket?.remoteAddress)
        ? (typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : undefined)
        : undefined;
    const allowed = reqOrigin ? isAllowedCorsOrigin(reqOrigin, req.headers.host, trustedForwardedHost) : false;
    if (allowed && reqOrigin) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Client-Version, X-Requested-With, X-Backup-Filename');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(reqOrigin && !allowed ? 403 : 200);
    }
    next();
  });

  // 5. Rate Limiter Helper for Sensitive Admin / Auth Endpoints (NAT-aware per user+IP on login)
  const sensitiveRateLimiter = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const clientIp = getTrustedClientIp(req);
    const now = Date.now();
    const WINDOW_MS = 60000; // 1 minute
    const isLoginRoute = req.path === '/api/auth/login';
    const loginUser = isLoginRoute && typeof req.body?.username === 'string'
      ? normalizeUsername(req.body.username).slice(0, 128)
      : '';
    const trackerKey = loginUser ? `${clientIp}::${loginUser}` : clientIp;
    const MAX_REQUESTS = isLoginRoute && !loginUser ? 750 : (isLoginRoute ? 15 : 60);

    let record = ipSensitiveTracker.get(trackerKey);
    if (!record || record.resetAt <= now) {
      record = { count: 1, resetAt: now + WINDOW_MS };
      boundedTrackerSet(ipSensitiveTracker, trackerKey, record, now);
    } else {
      record.count += 1;
      if (record.count > MAX_REQUESTS) {
        totalBlockedAttempts += 1;
        res.setHeader('Retry-After', '60');
        return res.status(429).json({
          success: false,
          error: 'تعداد دفعات تلاش برای عملیات حساس بیش از حد مجاز است. لطفاً ۱ دقیقه صبر نمایید.'
        });
      }
    }

    // Secondary IP-level flood ceiling on login so 500 distinct NAT users succeed while credential stuffing fails
    if (isLoginRoute && loginUser) {
      const ipCeilingKey = `${clientIp}::@login_burst`;
      let burstRecord = ipSensitiveTracker.get(ipCeilingKey);
      if (!burstRecord || burstRecord.resetAt <= now) {
        burstRecord = { count: 1, resetAt: now + WINDOW_MS };
        boundedTrackerSet(ipSensitiveTracker, ipCeilingKey, burstRecord, now);
      } else {
        burstRecord.count += 1;
        if (burstRecord.count > 750) {
          totalBlockedAttempts += 1;
          res.setHeader('Retry-After', '60');
          return res.status(429).json({
            success: false,
            error: 'تعداد درخواست‌های ورود از این شبکه موقتاً بیش از حد مجاز است. لطفاً ۱ دقیقه صبر نمایید.'
          });
        }
      }
    }
    next();
  };

  // Authentication & Role Authorization Middleware
  const extractBearerToken = (req: express.Request): string | undefined => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    return undefined;
  };

  const requireAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const verified = verifySignedSessionToken(extractBearerToken(req));
    if (!verified) {
      return res.status(401).json({
        success: false,
        error: 'نشست کاربری معتبر نیست یا منقضی شده است. لطفاً مجدداً وارد شوید.',
      });
    }
    (req as any).authUser = verified.user;
    (req as any).authSessionId = verified.sessionId;
    next();
  };

  const requireAdmin = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const verified = verifySignedSessionToken(extractBearerToken(req));
    if (!verified) {
      return res.status(401).json({
        success: false,
        error: 'نشست کاربری معتبر نیست یا منقضی شده است.',
      });
    }
    if (verified.user.role !== 'SystemAdmin') {
      return res.status(403).json({
        success: false,
        error: 'فقط مدیر ارشد سامانه (SystemAdmin) مجاز به انجام این عملیات است.',
      });
    }
    (req as any).authUser = verified.user;
    (req as any).authSessionId = verified.sessionId;
    next();
  };

  const requireHardwareGateAccess = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!isServerHardwareLicenseValid() || isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
      return next();
    }
    return requireAdmin(req, res, next);
  };

  // API Route: Health & Configuration (Minimal unauthenticated surface; internal details restricted to loopback/authenticated callers)
  app.get('/api/health', (req, res) => {
    const cfg = loadServerNodeConfig();
    const state = serverStore.getState();
    const effectivePort = activeCustomPort || cfg.configuredPort || activeListeningPort;
    const isPrivilegedCaller =
      isLoopbackRemoteAddress(req.socket?.remoteAddress) ||
      Boolean(verifySignedSessionToken(extractBearerToken(req)));

    res.json({
      status: 'ok',
      service: 'AnbarMeh-Central-Server',
      app: 'AnbarMeh',
      serverMode: 'centralized_multiuser',
      isInstalled: Boolean(state.isInstalled),
      port: effectivePort,
      isLicenseActivated: isServerHardwareLicenseValid(),
      serverVersion: state.version,
      appVersion: readCurrentPackageVersion(),
      securityShieldsActive: true,
      ...(isPrivilegedCaller
        ? {
            uptime: Math.round(process.uptime()),
            hostname: os.hostname(),
            lanIps: getDetectedLanIps(),
            latestAvailableUpdate: cfg.latestAvailableUpdate || null,
          }
        : {}),
    });
  });

  // Secure /api/config: Public bootstrap parameters ONLY; never expose internal topology or integrations to unauthenticated remote callers
  app.get('/api/config', (req, res) => {
    const state = serverStore.getState();
    const cfg = loadServerNodeConfig();
    const isPrivilegedCaller =
      isLoopbackRemoteAddress(req.socket?.remoteAddress) ||
      Boolean(verifySignedSessionToken(extractBearerToken(req)));

    res.json({
      service: 'AnbarMeh-Central-Server',
      port: activeCustomPort || cfg.configuredPort || activeListeningPort,
      serverMode: 'centralized_multiuser',
      isInstalled: Boolean(state.isInstalled),
      companyName: state.companyName || (state.isInstalled ? 'سامانه انبارمه' : ''),
      version: state.version,
      appVersion: readCurrentPackageVersion(),
      isLicenseActivated: isServerHardwareLicenseValid(),
      securityActive: true,
      ...(isPrivilegedCaller
        ? {
            latestAvailableUpdate: cfg.latestAvailableUpdate || null,
            lanIps: getDetectedLanIps(),
            hasPostgreSql: postgresEngine.isActive(),
            databaseEngine: postgresEngine.isActive() ? 'PostgreSQL' : 'SQLite-WAL',
            hasTelegramBackup: Boolean(state.messengerConfig?.telegram?.enabled),
            hasBaleBackup: Boolean(state.messengerConfig?.bale?.enabled),
          }
        : {}),
    });
  });

  // API Route: Enterprise Security Status & Shields Diagnostic
  app.get('/api/security/status', requireAuth, (req, res) => {
    const state = serverStore.getState();
    const usersCount = state.users?.length || 0;
    const hashedUsersCount = (state.users || []).filter(u => isPasswordHashed(u.password)).length;

    res.json({
      success: true,
      systemTime: new Date().toISOString(),
      shields: ACTIVE_SECURITY_SHIELDS,
      metrics: {
        totalUsers: usersCount,
        hashedUsers: hashedUsersCount,
        allPasswordsHashed: usersCount > 0 && hashedUsersCount === usersCount,
        totalBlockedFloodAttempts: totalBlockedAttempts,
        activeRateLimiters: {
          globalTrackedIps: ipGlobalTracker.size,
          sensitiveTrackedIps: ipSensitiveTracker.size
        },
        httpSecurityHeadersEnforced: true,
        antiFingerprintActive: true,
        payloadSanitizerActive: true,
        sessionTokenCrypto: 'HMAC-SHA256 + Revocable Stateful Sessions'
      }
    });
  });

  // API Route: Secure Server-Authoritative Login Endpoint (Constant-timing async scrypt, anti-enumeration, escalating lockout)
  app.post('/api/auth/login', sensitiveRateLimiter, async (req, res) => {
    try {
      const { username, password } = req.body || {};
      if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
        return res.status(400).json({ success: false, error: 'نام کاربری و رمز عبور الزامی است.' });
      }
      if (username.length > 128 || password.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({ success: false, error: 'طول نام کاربری یا رمز عبور بیش از حد مجاز است.' });
      }

      const cleanUser = normalizeUsername(username);
      
      const lockout = getAccountLockoutStatus(cleanUser);
      if (lockout.isLocked) {
        return res.status(423).json({
          success: false,
          locked: true,
          remainingSeconds: lockout.remainingSeconds,
          error: `حساب کاربری به دلیل تلاش‌های ناموفق موقتاً قفل است. لطفاً ${lockout.remainingSeconds} ثانیه دیگر مجدداً تلاش کنید.`
        });
      }

      const state = serverStore.getState();
      const currentUsers = state.users || [];
      const user = currentUsers.find(u => normalizeUsername(u.username) === cleanUser);

      if (!user) {
        // Equalize timing with real scrypt verification to prevent username enumeration
        await scryptAsync(password.trim(), DUMMY_SCRYPT_SALT, 64).catch(() => {});
        const lockRes = recordFailedLogin(cleanUser);
        if (lockRes.isNowLocked) {
          return res.status(423).json({
            success: false,
            locked: true,
            remainingSeconds: lockRes.remainingSeconds,
            error: `دسترسی به دلیل تلاش‌های ناموفق موقتاً به مدت ${lockRes.remainingSeconds} ثانیه قفل شد.`
          });
        }
        return res.status(401).json({
          success: false,
          error: 'نام کاربری یا کلمه عبور اشتباه است.',
          attemptsLeft: lockRes.attemptsLeft
        });
      }

      const isValid = await verifyPasswordServerAsync(password, user.password, user.username);
      if (!isValid) {
        const lockRes = recordFailedLogin(cleanUser);
        if (lockRes.isNowLocked) {
          return res.status(423).json({
            success: false,
            locked: true,
            remainingSeconds: lockRes.remainingSeconds,
            error: `حساب کاربری به دلیل ۵ بار تلاش ناموفق موقتاً به مدت ${lockRes.remainingSeconds} ثانیه قفل شد.`
          });
        }
        return res.status(401).json({
          success: false,
          error: 'نام کاربری یا کلمه عبور اشتباه است.',
          attemptsLeft: lockRes.attemptsLeft
        });
      }

      if (user.isActive === false) {
        return res.status(403).json({
          success: false,
          error: 'حساب کاربری شما توسط مدیر سیستم غیرفعال شده است.'
        });
      }

      recordSuccessfulLogin(cleanUser);

      // Transparently upgrade legacy SHA-256 or plaintext credentials to salted scrypt
      if (!user.password || !user.password.startsWith('scrypt$')) {
        const secureHash = await hashPasswordServerScryptAsync(password);
        const updatedUsers = currentUsers.map(u => u.id === user.id ? { ...u, password: secureHash } : u);
        serverStore.updateState({ users: updatedUsers });
      }

      const sessionToken = createSignedSessionToken(user);

      const auditEntry = {
        id: `aud-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        timestamp: new Date().toLocaleString('fa-IR'),
        userId: user.id,
        userName: user.fullName || user.username,
        userRole: user.role,
        action: 'ورود امن به سامانه',
        module: 'امنیت و احراز هویت',
        description: `ورود موفق کاربر ${user.fullName} (${user.username}) به پنل مدیریت با اعتبارسنجی رمزنگاری‌شده`,
        details: { ip: getTrustedClientIp(req), userAgent: req.headers['user-agent'] }
      };
      serverStore.appendAuditLogFast(auditEntry as any);

      res.json({
        success: true,
        token: sessionToken,
        user: sanitizeUserForClient(user),
        message: 'ورود با موفقیت انجام شد.'
      });
    } catch (err: any) {
      console.error('Error in POST /api/auth/login:', err);
      res.status(500).json({ success: false, error: 'خطای داخلی در فرآیند احراز هویت' });
    }
  });

  // Current Authenticated Session Info
  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({
      success: true,
      user: sanitizeUserForClient((req as any).authUser),
    });
  });

  // Explicit Server-Side Session Logout
  app.post('/api/auth/logout', requireAuth, (req, res) => {
    const sid = (req as any).authSessionId;
    if (sid) activeSessions.delete(sid);
    res.json({ success: true, message: 'خروج امن انجام شد.' });
  });

  // Server-Verified Password Change (Authenticated User)
  app.post('/api/auth/change-password', requireAuth, sensitiveRateLimiter, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const currentSid = (req as any).authSessionId;
      const oldPassword = String(req.body?.oldPassword || '');
      const newPassword = String(req.body?.newPassword || '').trim();

      if (!oldPassword || newPassword.length < 4 || oldPassword.length > MAX_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          error: 'کلمه عبور فعلی و کلمه عبور جدید (۴ تا ۲۵۶ کاراکتر) الزامی است.',
        });
      }

      if (!(await verifyPasswordServerAsync(oldPassword, authUser.password, authUser.username))) {
        return res.status(403).json({
          success: false,
          error: 'کلمه عبور فعلی نادرست است.',
        });
      }

      const newHash = await hashPasswordServerScryptAsync(newPassword);
      const state = serverStore.getState();
      const updatedUsers = (state.users || []).map((u) =>
        u.id === authUser.id ? { ...u, password: newHash } : u
      );
      serverStore.updateState({ users: updatedUsers });
      revokeUserSessions(authUser.id, currentSid);

      res.json({
        success: true,
        message: 'کلمه عبور با موفقیت تغییر یافت و امن‌سازی شد.',
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در تغییر کلمه عبور' });
    }
  });

  // Admin Password Reset (SystemAdmin only)
  app.post('/api/auth/admin-reset-password', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const targetUserId = String(req.body?.userId || '').trim();
      const newPassword = String(req.body?.newPassword || '').trim();
      if (!targetUserId || newPassword.length < 4 || newPassword.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          error: 'شناسه کاربر و کلمه عبور جدید (۴ تا ۲۵۶ کاراکتر) الزامی است.',
        });
      }

      const state = serverStore.getState();
      const targetUser = (state.users || []).find((u) => u.id === targetUserId);
      if (!targetUser) {
        return res.status(404).json({ success: false, error: 'کاربر موردنظر یافت نشد.' });
      }

      const newHash = await hashPasswordServerScryptAsync(newPassword);
      const updatedUsers = (state.users || []).map((u) =>
        u.id === targetUserId ? { ...u, password: newHash } : u
      );
      serverStore.updateState({ users: updatedUsers });
      revokeUserSessions(targetUserId);

      res.json({
        success: true,
        message: `رمز عبور کاربر ${targetUser.fullName} با موفقیت بازنشانی شد.`,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در بازنشانی رمز عبور' });
    }
  });

  // API Route: Server Info & System Diagnostic
  app.get('/api/server-info', requireAuth, (req, res) => {
    const storageInfo = serverStore.getStorageInfo();
    const state = serverStore.getState();
    const hwInfo = getServerHardwareFingerprint();
    const nodeCfg = loadServerNodeConfig();
    const ipList = getDetectedLanIps();
    const effectivePort = activeCustomPort || nodeCfg.configuredPort || activeListeningPort;
    const isLicenseActivated = Boolean(
      nodeCfg.activatedLicenseKey &&
      verifyServerActivationCode(hwInfo.hardwareCode, nodeCfg.activatedLicenseKey)
    );

    res.json({
      success: true,
      hostname: os.hostname(),
      platform: os.platform(),
      osRelease: os.release(),
      arch: os.arch(),
      totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
      freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      ipAddresses: ipList,
      port: effectivePort,
      configuredPort: nodeCfg.configuredPort || activeListeningPort,
      hardwareCode: hwInfo.hardwareCode,
      isLicenseActivated,
      shareUrls: ipList.map(ip => `http://${ip}:${effectivePort}`),
      storage: storageInfo,
      dataFile: storageInfo.filePath,
      dataSizeKb: storageInfo.sizeKb,
      counts: {
        items: state.items?.length || 0,
        itemGroups: state.itemGroups?.length || 0,
        warehouses: state.warehouses?.length || 0,
        transfers: state.transfers?.length || 0,
        stockInDocs: state.stockInDocs?.length || 0,
        stockOutDocs: state.stockOutDocs?.length || 0,
        projects: state.projects?.length || 0,
        users: state.users?.length || 0,
        boms: state.boms?.length || 0,
        stockCountings: state.stockCountings?.length || 0,
        notifications: state.notifications?.length || 0,
      }
    });
  });

  // =========================================================================
  //  TAURI / WINDOWS SERVER HARDWARE LOCK, LAN IP & PORT MANAGEMENT ENDPOINTS
  // =========================================================================

  // Helper to close all HTTP listeners except the active exclusive target port
  const closeOtherBoundPorts = (keepPort: number, delayMs: number = 0) => {
    const executeClose = () => {
      for (const [oldPort, oldSrv] of Array.from(boundPortServers.entries())) {
        if (oldPort === keepPort) continue;
        boundPortServers.delete(oldPort);
        try {
          oldSrv.close(() => {
            console.log(`[PortManager] Closed previous listener 0.0.0.0:${oldPort}. Exclusive port is now ${keepPort}.`);
          });
          setTimeout(() => {
            try {
              (oldSrv as any).closeIdleConnections?.();
              (oldSrv as any).closeAllConnections?.();
            } catch {}
          }, 250);
        } catch {}
      }
    };
    if (delayMs > 0) {
      setTimeout(executeClose, delayMs);
    } else {
      executeClose();
    }
  };

  // Switch central server exclusively to targetPort and close any previous ports (including 3000)
  const switchToExclusivePort = (
    targetPort: number,
    options?: { closeOtherPortsAfterMs?: number }
  ): Promise<{ bound: boolean; error?: string }> => {
    const closeDelay = options?.closeOtherPortsAfterMs ?? 1500;
    return new Promise((resolve) => {
      if (!targetPort || !isValidApiPort(targetPort)) {
        return resolve({ bound: false, error: 'شماره پورت نامعتبر یا رزرو شده برای PostgreSQL است.' });
      }
      if (boundPortServers.has(targetPort)) {
        activeCustomPort = targetPort;
        activeListeningPort = targetPort;
        closeOtherBoundPorts(targetPort, closeDelay);
        return resolve({ bound: true });
      }

      try {
        const srv = http.createServer(app);
        srv.keepAliveTimeout = 65000;
        srv.headersTimeout = 66000;
        srv.requestTimeout = 0;
        srv.maxRequestsPerSocket = 0;

        srv.on('error', (err: any) => {
          console.warn(`[CustomPort] Could not bind exclusive port ${targetPort}:`, err?.message);
          resolve({
            bound: false,
            error: err?.code === 'EADDRINUSE'
              ? `پورت ${targetPort} در حال حاضر توسط برنامه دیگری اشغال شده است.`
              : err?.message,
          });
        });
        srv.listen(targetPort, '0.0.0.0', () => {
          boundPortServers.set(targetPort, srv);
          activeCustomPort = targetPort;
          activeListeningPort = targetPort;
          console.log(`[PortManager] Central Server now listening EXCLUSIVELY on 0.0.0.0:${targetPort}`);
          closeOtherBoundPorts(targetPort, closeDelay);
          resolve({ bound: true });
        });
      } catch (e: any) {
        resolve({ bound: false, error: e?.message });
      }
    });
  };

  activeCustomPort = PORT;
  activeListeningPort = PORT;

  // Lightweight Disk Config Watcher: check mtime every 5s before reading JSON so CPU stays ~0% idle
  // Baseline mtime at startup prevents overriding a CLI-enforced port unless config is edited later.
  let lastNodeCfgMtimeMs = 0;
  try {
    if (fs.existsSync(NODE_CONFIG_FILE)) {
      lastNodeCfgMtimeMs = fs.statSync(NODE_CONFIG_FILE).mtimeMs;
    }
  } catch {}
  if (!cliPort) {
    setInterval(() => {
      try {
        if (!fs.existsSync(NODE_CONFIG_FILE)) return;
        const mtimeMs = fs.statSync(NODE_CONFIG_FILE).mtimeMs;
        if (mtimeMs === lastNodeCfgMtimeMs) return;
        lastNodeCfgMtimeMs = mtimeMs;
        const cfg = loadServerNodeConfig();
        const target = cfg.configuredPort;
        if (target && isValidApiPort(target) && target !== activeListeningPort) {
          console.log(`[AutoPortWatcher] Detected new configured port ${target} on disk. Switching exclusively to 0.0.0.0:${target}...`);
          switchToExclusivePort(target, { closeOtherPortsAfterMs: 600 }).catch(() => {});
        }
      } catch {}
    }, 5000);
  }

  // 1. GET /api/system/node-info - Hardware ID, LAN IPs, License status (full host paths & MAC details restricted to SystemAdmin)
  app.get('/api/system/node-info', requireHardwareGateAccess, (req, res) => {
    const hw = getServerHardwareFingerprint();
    const cfg = loadServerNodeConfig();
    const lanIps = getDetectedLanIps();
    const primaryLanIp = lanIps[0] || '192.168.1.100';
    const effectivePort = activeCustomPort || cfg.configuredPort || activeListeningPort;
    const isLicenseActivated = isServerHardwareLicenseValid();
    const verifiedSession = verifySignedSessionToken(extractBearerToken(req));
    const isVerifiedAdmin = verifiedSession?.user?.role === 'SystemAdmin';
    const sqlDiag = sqliteEngine.getDiagnostics(serverStore.getState());
    const bgStatus = windowsServiceManager.getStatus(effectivePort);

    const maskedLicenseKey =
      isVerifiedAdmin && cfg.activatedLicenseKey
        ? `${cfg.activatedLicenseKey.slice(0, 8)}-****-****-${cfg.activatedLicenseKey.slice(-4)}`
        : null;

    res.json({
      success: true,
      hardwareCode: hw.hardwareCode,
      ...(isVerifiedAdmin ? { hardwareDetails: hw.details } : {}),
      lanIps,
      primaryLanIp,
      activePort: effectivePort,
      configuredPort: cfg.configuredPort || activeListeningPort,
      shareUrls: lanIps.map(ip => `http://${ip}:${effectivePort}`),
      primaryShareUrl: `http://${primaryLanIp}:${effectivePort}`,
      isLicenseActivated,
      activatedAt: cfg.activatedAt,
      maskedLicenseKey,
      sqliteEngine: {
        enabled: sqlDiag.active,
        engine: sqlDiag.engineName,
        ...(isVerifiedAdmin ? { sqliteFile: sqlDiag.dbFilePath } : {}),
        sqliteSizeKb: sqlDiag.dbSizeKb,
      },
      backgroundService: {
        isWindows: os.platform() === 'win32',
        isServiceInstalled: bgStatus.isServiceRegistered,
        isRunningInBackground: true,
        configuredPort: effectivePort,
        ...(isVerifiedAdmin
          ? {
              sqlitePath: sqlDiag.dbFilePath,
              runnerScriptPath: bgStatus.runnerBatPath,
              vbsLauncherPath: bgStatus.daemonVbsPath,
            }
          : {}),
      },
      firewallCommand: `netsh advfirewall firewall add rule name="AnbarMeh Central Server (TCP ${effectivePort})" dir=in action=allow protocol=TCP localport=${effectivePort} profile=any`,
      elevatedFirewallCommand: `powershell -Command "Start-Process cmd -ArgumentList '/c netsh advfirewall firewall add rule name=\\\"AnbarMeh Central Server (TCP ${effectivePort})\\\" dir=in action=allow protocol=TCP localport=${effectivePort} profile=any' -Verb RunAs"`
    });
  });

  // 2. POST /api/system/activate-license - Verify Seller Activation Code against Hardware ID (Admin required once already activated)
  app.post('/api/system/activate-license', sensitiveRateLimiter, async (req, res) => {
    try {
      const alreadyActivated = isServerHardwareLicenseValid();
      if (alreadyActivated) {
        const verified = verifySignedSessionToken(extractBearerToken(req));
        if (!verified || verified.user.role !== 'SystemAdmin') {
          return res.status(403).json({
            success: false,
            error: 'لایسنس سرور قبلاً فعال شده است. هرگونه تغییر مجدد صرفاً با ورود مدیر ارشد سامانه مجاز است.'
          });
        }
      }

      const { activationCode, clientHardwareCode } = req.body || {};
      if (!activationCode || typeof activationCode !== 'string' || activationCode.length > 128) {
        return res.status(400).json({ success: false, error: 'لطفاً کد فعال‌سازی دریافت‌شده از فروشنده را وارد نمایید.' });
      }

      const hw = getServerHardwareFingerprint();
      const targetHwCode = hw.hardwareCode;
      const isLoopback = isLoopbackRemoteAddress(req.socket?.remoteAddress);

      const isValidForServer = verifyServerActivationCode(targetHwCode, activationCode);
      const isValidForClient =
        !alreadyActivated && isLoopback && typeof clientHardwareCode === 'string' && clientHardwareCode.trim().length > 0
          ? verifyServerActivationCode(clientHardwareCode, activationCode)
          : false;

      if (!isValidForServer && !isValidForClient) {
        return res.status(403).json({
          success: false,
          error: 'کد فعال‌سازی وارد شده معتبر نیست یا با مشخصات سخت‌افزاری این دستگاه مطابقت ندارد.'
        });
      }

      const matchedHwCode = isValidForServer ? targetHwCode : clientHardwareCode;
      const normalizedLicense = generateActivationCodeForHardware(matchedHwCode);
      const activatedAt = new Date().toLocaleString('fa-IR');
      const hasPortField = req.body?.port !== undefined && req.body?.port !== null && String(req.body?.port).trim() !== '';
      const requestedPort = Number(req.body?.port);
      if (hasPortField) {
        if (isNaN(requestedPort) || requestedPort < 1024 || requestedPort > 65535) {
          return res.status(400).json({
            success: false,
            error: 'پورت دلخواه سرور باید عددی معتبر بین 1024 تا 65535 باشد (مثلاً 4000، 4500 یا 8080).'
          });
        }
        if (requestedPort === 5432 || requestedPort === 5439) {
          return res.status(400).json({
            success: false,
            error: 'پورت‌های 5432 و 5439 رزرو دیتابیس داخلی PostgreSQL هستند و برای امنیت لایه API مجاز نیستند.'
          });
        }
      }
      const hasValidRequestedPort = hasPortField && !isNaN(requestedPort) && requestedPort >= 1024 && requestedPort <= 65535;

      const cfg = saveServerNodeConfig({
        activatedLicenseKey: normalizedLicense,
        activatedAt,
        hardwareCode: matchedHwCode,
        ...(hasValidRequestedPort ? { configuredPort: requestedPort } : {}),
      });

      const effectivePort = hasValidRequestedPort ? requestedPort : (activeCustomPort || cfg.configuredPort || activeListeningPort);
      if (hasValidRequestedPort) {
        await switchToExclusivePort(requestedPort, { closeOtherPortsAfterMs: 1500 });
      }
      sqliteEngine.syncStateToSqlite(serverStore.getState());
      windowsServiceManager.registerAndStartBackgroundService(effectivePort);

      res.json({
        success: true,
        isLicenseActivated: true,
        hardwareCode: matchedHwCode,
        activatedAt,
        configuredPort: effectivePort,
        activePort: effectivePort,
        message: `قفل سخت‌افزاری تایید شد و سرور مرکزی روی پورت دلخواه ${effectivePort} فعال گردید!`
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در بررسی کد فعال‌سازی' });
    }
  });

  // 3. POST /api/system/configure-port - Set Server LAN Port & switch exclusively to 0.0.0.0:<port>
  app.post('/api/system/configure-port', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const rawNewPort = Number(req.body?.port);
      if (!rawNewPort || isNaN(rawNewPort) || rawNewPort < 1024 || rawNewPort > 65535) {
        return res.status(400).json({
          success: false,
          error: 'شماره پورت باید عددی معتبر بین 1024 تا 65535 باشد (مثلاً 3000، 4000، 4500 یا 8080).'
        });
      }
      if (rawNewPort === 5432 || rawNewPort === 5439) {
        return res.status(400).json({
          success: false,
          error: 'پورت‌های 5432 و 5439 صرفاً جهت ایزولاسیون داخلی دیتابیس PostgreSQL رزرو شده‌اند و نمی‌توانند پورت Backend API باشند.'
        });
      }

      const previousPort = activeListeningPort;
      const bindResult = await switchToExclusivePort(rawNewPort, { closeOtherPortsAfterMs: 1500 });
      if (!bindResult.bound) {
        return res.status(409).json({
          success: false,
          error: bindResult.error || `امکان باز کردن پورت ${rawNewPort} وجود ندارد.`
        });
      }

      saveServerNodeConfig({ configuredPort: rawNewPort });
      windowsServiceManager.registerAndStartBackgroundService(rawNewPort);

      if (os.platform() === 'win32' && previousPort && previousPort !== rawNewPort) {
        execFileAsync(
          'netsh',
          ['advfirewall', 'firewall', 'delete', 'rule', `name=AnbarMeh Enterprise Backend API (TCP ${previousPort})`],
          { timeout: 3000, windowsHide: true }
        ).catch(() => {});
      }

      const lanIps = getDetectedLanIps();
      const customLanIp = typeof req.body?.customLanIp === 'string' && req.body.customLanIp.trim() ? req.body.customLanIp.trim() : null;
      const primaryLanIp = customLanIp || lanIps[0] || '192.168.1.100';
      const allIps = customLanIp && !lanIps.includes(customLanIp) ? [customLanIp, ...lanIps] : lanIps;

      res.json({
        success: true,
        configuredPort: rawNewPort,
        activePort: rawNewPort,
        lanIps: allIps,
        primaryLanIp,
        shareUrls: allIps.map(ip => `http://${ip}:${rawNewPort}`),
        primaryShareUrl: `http://${primaryLanIp}:${rawNewPort}`,
        firewallCommand: `netsh advfirewall firewall add rule name="AnbarMeh Central Server (TCP ${rawNewPort})" dir=in action=allow protocol=TCP localport=${rawNewPort} profile=any`,
        elevatedFirewallCommand: `powershell -Command "Start-Process cmd -ArgumentList '/c netsh advfirewall firewall add rule name=\\\"AnbarMeh Central Server (TCP ${rawNewPort})\\\" dir=in action=allow protocol=TCP localport=${rawNewPort} profile=any' -Verb RunAs"`,
        message: `پورت سرور مرکزی با موفقیت روی ${rawNewPort} تنظیم شد و آدرس http://${primaryLanIp}:${rawNewPort} در شبکه محلی فعال گردید.`
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در تنظیم پورت سرور' });
    }
  });

  // 4. POST /api/system/background-service - Install / Verify Always-On Windows Background Service & SQLite Engine
  app.post('/api/system/background-service', requireAdmin, (req, res) => {
    try {
      const cfg = loadServerNodeConfig();
      const candidatePort = req.body?.port !== undefined ? Math.trunc(Number(req.body.port)) : (activeCustomPort || cfg.configuredPort || activeListeningPort);
      if (!Number.isInteger(candidatePort) || candidatePort < 1024 || candidatePort > 65535 || candidatePort === 5432 || candidatePort === 5439) {
        return res.status(400).json({ success: false, error: 'پورت سرویس پس‌زمینه نامعتبر است.' });
      }
      const effectivePort = candidatePort;
      sqliteEngine.syncStateToSqlite(serverStore.getState());
      const result = windowsServiceManager.registerAndStartBackgroundService(effectivePort);
      const sqlDiag = sqliteEngine.getDiagnostics(serverStore.getState());

      res.json({
        success: true,
        message: result.message,
        backgroundService: {
          isWindows: os.platform() === 'win32',
          isServiceInstalled: result.status.isServiceRegistered,
          isRunningInBackground: true,
          configuredPort: effectivePort,
          sqlitePath: sqlDiag.dbFilePath,
          runnerScriptPath: result.status.runnerBatPath,
          vbsLauncherPath: result.status.daemonVbsPath,
        },
        sqliteEngine: {
          enabled: sqlDiag.active,
          engine: sqlDiag.engineName,
          sqliteFile: sqlDiag.dbFilePath,
          sqliteSizeKb: sqlDiag.dbSizeKb,
        }
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در ثبت سرویس پس‌زمینه ویندوز' });
    }
  });

  // 5. POST /api/system/open-firewall - Fully async non-blocking Windows Firewall opener (fast direct netsh + PS block cleanup + UAC fallback)
  app.post('/api/system/open-firewall', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const cfg = loadServerNodeConfig();
      const effectivePort = req.body?.port !== undefined ? Math.trunc(Number(req.body.port)) : (activeCustomPort || cfg.configuredPort || activeListeningPort);
      if (!Number.isInteger(effectivePort) || effectivePort < 1024 || effectivePort > 65535 || effectivePort === 5432 || effectivePort === 5439) {
        return res.status(400).json({ success: false, error: 'شماره پورت برای باز کردن فایروال نامعتبر است.' });
      }
      const isWin = os.platform() === 'win32';
      const exeBase = path.basename(process.execPath).toLowerCase();
      const safeExePath = process.execPath.replace(/"/g, '').replace(/'/g, "''");
      const allowProgramCmd =
        isWin && exeBase !== 'node.exe' && fs.existsSync(process.execPath)
          ? `netsh advfirewall firewall delete rule name="AnbarMeh Enterprise Server App" 2>$null; netsh advfirewall firewall add rule name="AnbarMeh Enterprise Server App" dir=in action=allow program="${process.execPath.replace(/"/g, '')}" profile=any enable=yes 2>$null; Remove-NetFirewallRule -DisplayName 'AnbarMeh Enterprise Server App (PS)' -ErrorAction SilentlyContinue; New-NetFirewallRule -DisplayName 'AnbarMeh Enterprise Server App (PS)' -Direction Inbound -Action Allow -Program '${safeExePath}' -Profile Any -Enabled True -ErrorAction SilentlyContinue;`
          : '';

      const script = [
        `try { Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $_.Program -like '*AnbarMeh*' -or $_.Program -eq '${safeExePath}' } | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule -ErrorAction SilentlyContinue } catch {}`,
        `try { Get-NetFirewallPortFilter -Protocol TCP -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq '${effectivePort}' } | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule -ErrorAction SilentlyContinue } catch {}`,
        `Remove-NetFirewallRule -DisplayName 'AnbarMeh-TCP-${effectivePort}' -ErrorAction SilentlyContinue`,
        `New-NetFirewallRule -DisplayName 'AnbarMeh-TCP-${effectivePort}' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${effectivePort} -Profile Any -Enabled True -ErrorAction SilentlyContinue`,
        `netsh advfirewall firewall delete rule name="AnbarMeh Central Server (TCP ${effectivePort})" 2>$null`,
        `netsh advfirewall firewall add rule name="AnbarMeh Central Server (TCP ${effectivePort})" dir=in action=allow protocol=TCP localport=${effectivePort} profile=any 2>$null`,
        `netsh advfirewall firewall delete rule name="AnbarMeh-TCP-${effectivePort}" 2>$null`,
        `netsh advfirewall firewall add rule name="AnbarMeh-TCP-${effectivePort}" dir=in action=allow protocol=TCP localport=${effectivePort} profile=any 2>$null`,
        allowProgramCmd
      ]
        .filter(Boolean)
        .join('; ');

      const b64 = Buffer.from(script, 'utf16le').toString('base64');
      const launcherCmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell.exe -ArgumentList '-NoProfile -ExecutionPolicy Bypass -EncodedCommand ${b64}' -Verb RunAs"`;
      const manualCommand = `netsh advfirewall firewall add rule name="AnbarMeh Central Server (TCP ${effectivePort})" dir=in action=allow protocol=TCP localport=${effectivePort} profile=any`;

      if (!isWin) {
        return res.json({
          success: true,
          port: effectivePort,
          powershellCommand: launcherCmd,
          manualCommand,
          message: `این دستور مخصوص ویندوز است (در لینوکس از ufw allow ${effectivePort}/tcp استفاده کنید).`,
        });
      }

      // Attempt fast direct netsh first (succeeds immediately when running as Administrator / SYSTEM service)
      let directSucceeded = false;
      try {
        await execFileAsync(
          'netsh',
          ['advfirewall', 'firewall', 'delete', 'rule', `name=AnbarMeh Central Server (TCP ${effectivePort})`],
          { timeout: 3500 }
        ).catch(() => {});
        await execFileAsync(
          'netsh',
          [
            'advfirewall', 'firewall', 'add', 'rule',
            `name=AnbarMeh Central Server (TCP ${effectivePort})`,
            'dir=in', 'action=allow', 'protocol=TCP',
            `localport=${effectivePort}`, 'profile=any', 'enable=yes'
          ],
          { timeout: 4500 }
        );
        directSucceeded = true;
      } catch {
        directSucceeded = false;
      }

      if (directSucceeded) {
        // Also clear any conflicting inbound Block rules asynchronously without hanging the request
        await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64],
          { timeout: 12000 }
        ).catch(() => {});
        return res.json({
          success: true,
          port: effectivePort,
          powershellCommand: launcherCmd,
          manualCommand,
          message: `پورت ${effectivePort} و مسیر برنامه سرور با دسترسی سیستمی در فایروال ویندوز با موفقیت باز شدند.`,
        });
      }

      try {
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            `Start-Process powershell.exe -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -EncodedCommand ${b64}' -Verb RunAs`,
          ],
          { timeout: 25000 }
        );
        return res.json({
          success: true,
          port: effectivePort,
          powershellCommand: launcherCmd,
          manualCommand,
          message: `پورت ${effectivePort} پس از تایید UAC در فایروال ویندوز باز شد.`,
        });
      } catch {
        return res.status(403).json({
          success: false,
          port: effectivePort,
          powershellCommand: launcherCmd,
          manualCommand,
          error: `تایید UAC انجام نشد یا سرویس فایروال دسترسی نداد. دستور زیر را در CMD با دسترسی Administrator اجرا کنید: ${manualCommand}`,
        });
      }
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در صدور دستور فایروال' });
    }
  });

  // 5b. POST /api/system/test-port-reachability - Non-blocking async OS socket + Windows Server ActiveStore/netsh Firewall inspector
  app.post('/api/system/test-port-reachability', requireAdmin, async (req, res) => {
    try {
      const cfg = loadServerNodeConfig();
      const rawPort = req.body?.port !== undefined ? Math.trunc(Number(req.body.port)) : (activeCustomPort || cfg.configuredPort || activeListeningPort);
      if (!Number.isInteger(rawPort) || rawPort < 1024 || rawPort > 65535 || rawPort === 5432 || rawPort === 5439) {
        return res.status(400).json({ success: false, error: 'شماره پورت نامعتبر است.' });
      }

      const rawLanIp = typeof req.body?.lanIp === 'string' ? req.body.lanIp.trim() : '';
      const validLanIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(rawLanIp) ? rawLanIp : '';
      cachedLanIps = null;
      const detectedIps = getDetectedLanIps();
      const isIpOnServer = validLanIp ? detectedIps.includes(validLanIp) : true;

      const probeHttpHealth = (host: string, timeoutMs: number): Promise<{ ok: boolean; error?: string }> =>
        new Promise((resolve) => {
          const probeReq = http.get({ host, port: rawPort, path: '/api/health', timeout: timeoutMs }, (probeRes) => {
            probeRes.resume();
            resolve({ ok: probeRes.statusCode === 200, error: probeRes.statusCode === 200 ? undefined : `HTTP ${probeRes.statusCode}` });
          });
          probeReq.on('error', (e: any) => resolve({ ok: false, error: e?.code || e?.message || 'CONNECTION_ERROR' }));
          probeReq.on('timeout', () => {
            probeReq.destroy();
            resolve({ ok: false, error: 'TIMEOUT' });
          });
        });

      const [localProbe, lanProbe] = await Promise.all([
        probeHttpHealth('127.0.0.1', 2000),
        validLanIp ? probeHttpHealth(validLanIp, 2500) : Promise.resolve({ ok: false as boolean, error: undefined as string | undefined }),
      ]);
      const localOk = localProbe.ok;
      const lanSocketOk = lanProbe.ok;
      const lanSocketError = lanProbe.error || null;

      const firewall: {
        checked: boolean;
        firewallEnabled: boolean;
        activeProfiles: string[];
        hasAllowRule: boolean;
        hasBlockingRule: boolean;
        blockingRuleNames: string[];
        allowRuleNames: string[];
      } = {
        checked: false,
        firewallEnabled: false,
        activeProfiles: [],
        hasAllowRule: false,
        hasBlockingRule: false,
        blockingRuleNames: [],
        allowRuleNames: [],
      };

      if (os.platform() === 'win32') {
        try {
          const safeExe = process.execPath.replace(/'/g, "''");
          // Windows Server Active Directory compatible: maps DomainAuthenticated -> Domain, queries ActiveStore (includes GPO/IT rules), supports port ranges
          const inspectPs = [
            `$targetPort = ${rawPort}`,
            `$activeProfs = @(); try { $activeProfs = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | ForEach-Object { $c = [string]$_.NetworkCategory; if ($c -eq 'DomainAuthenticated') { 'Domain' } else { $c } } | Select-Object -Unique) } catch {}`,
            `if ($activeProfs.Count -eq 0) { $activeProfs = @('Domain','Private','Public') }`,
            `$fwProfiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction SilentlyContinue)`,
            `if ($fwProfiles.Count -eq 0) { $fwProfiles = @(Get-NetFirewallProfile -ErrorAction SilentlyContinue) }`,
            `$fwEnabled = $false; foreach ($fp in $fwProfiles) { if ($fp.Enabled -eq $true -and ($activeProfs -contains [string]$fp.Name)) { $fwEnabled = $true } }`,
            `function Test-PortMatch($lp, $tp) { foreach ($p in @($lp)) { $s = [string]$p; if ($s -eq [string]$tp -or $s -eq 'Any') { return $true }; if ($s -match '^(\\d+)-(\\d+)$') { if ($tp -ge [int]$matches[1] -and $tp -le [int]$matches[2]) { return $true } } }; return $false }`,
            `$portRules = @(); try { $pFilters = @(Get-NetFirewallPortFilter -PolicyStore ActiveStore -Protocol TCP -ErrorAction SilentlyContinue | Where-Object { Test-PortMatch $_.LocalPort $targetPort }); if ($pFilters.Count -gt 0) { $portRules = @($pFilters | Get-NetFirewallRule -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq $true -and $_.Direction -eq 'Inbound' }) } } catch {}`,
            `$appRules = @(); try { $aFilters = @(Get-NetFirewallApplicationFilter -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Where-Object { $_.Program -like '*AnbarMeh*' -or $_.Program -eq '${safeExe}' }); if ($aFilters.Count -gt 0) { $appRules = @($aFilters | Get-NetFirewallRule -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq $true -and $_.Direction -eq 'Inbound' }) } } catch {}`,
            `$allRules = @($portRules + $appRules)`,
            `$blocks = @($allRules | Where-Object { $_.Action -eq 'Block' } | ForEach-Object { [string]$_.DisplayName } | Select-Object -Unique)`,
            `$allows = @($allRules | Where-Object { $_.Action -eq 'Allow' } | ForEach-Object { [string]$_.DisplayName } | Select-Object -Unique)`,
            `[PSCustomObject]@{ firewallEnabled = $fwEnabled; activeProfiles = $activeProfs; blockingRuleNames = $blocks; allowRuleNames = $allows } | ConvertTo-Json -Compress`,
          ].join('; ');
          const b64Inspect = Buffer.from(inspectPs, 'utf16le').toString('base64');
          const { stdout } = await execFileAsync(
            'powershell.exe',
            ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64Inspect],
            { timeout: 9500 }
          );
          const out = stdout.trim();
          if (out) {
            const parsed = JSON.parse(out.replace(/^\uFEFF/, ''));
            const blocks = Array.isArray(parsed.blockingRuleNames)
              ? parsed.blockingRuleNames.filter(Boolean)
              : parsed.blockingRuleNames
              ? [String(parsed.blockingRuleNames)]
              : [];
            const allows = Array.isArray(parsed.allowRuleNames)
              ? parsed.allowRuleNames.filter(Boolean)
              : parsed.allowRuleNames
              ? [String(parsed.allowRuleNames)]
              : [];
            const profs = Array.isArray(parsed.activeProfiles)
              ? parsed.activeProfiles.filter(Boolean)
              : parsed.activeProfiles
              ? [String(parsed.activeProfiles)]
              : [];
            firewall.checked = true;
            firewall.firewallEnabled = Boolean(parsed.firewallEnabled);
            firewall.activeProfiles = profs;
            firewall.blockingRuleNames = blocks;
            firewall.allowRuleNames = allows;
            firewall.hasBlockingRule = blocks.length > 0;
            firewall.hasAllowRule = allows.length > 0;
          }
        } catch {}

        // Lightweight netsh fallback if PowerShell was restricted by Group Policy or missed a rule
        if (!firewall.checked || !firewall.hasAllowRule) {
          try {
            const { stdout: netshOut } = await execFileAsync(
              'netsh',
              ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'dir=in'],
              { timeout: 6000, maxBuffer: 10 * 1024 * 1024 }
            );
            const blocks = netshOut.split(/\r?\n\r?\n/);
            const matchedAllow: string[] = [...firewall.allowRuleNames];
            const matchedBlock: string[] = [...firewall.blockingRuleNames];
            for (const block of blocks) {
              if (!/Enabled:\s*Yes/i.test(block)) continue;
              if (!/Protocol:\s*(TCP|Any)/i.test(block)) continue;
              const lpMatch = block.match(/LocalPort:\s*([^\r\n]+)/i);
              if (!lpMatch) continue;
              const lpTokens = lpMatch[1].split(',').map((s) => s.trim());
              const portMatched = lpTokens.some((tok) => {
                if (tok === String(rawPort) || tok.toLowerCase() === 'any') return true;
                const range = tok.match(/^(\d+)-(\d+)$/);
                if (range) return rawPort >= Number(range[1]) && rawPort <= Number(range[2]);
                return false;
              });
              if (!portMatched) continue;
              const nameMatch = block.match(/Rule Name:\s*([^\r\n]+)/i);
              const rName = nameMatch ? nameMatch[1].trim() : `TCP ${rawPort}`;
              if (/Action:\s*Block/i.test(block)) {
                if (!matchedBlock.includes(rName)) matchedBlock.push(rName);
              } else if (/Action:\s*Allow/i.test(block)) {
                if (!matchedAllow.includes(rName)) matchedAllow.push(rName);
              }
            }
            if (matchedAllow.length > 0 || matchedBlock.length > 0) {
              firewall.checked = true;
              firewall.allowRuleNames = matchedAllow;
              firewall.blockingRuleNames = matchedBlock;
              firewall.hasAllowRule = matchedAllow.length > 0;
              firewall.hasBlockingRule = matchedBlock.length > 0;
            }
          } catch {}
        }
      }

      res.json({
        success: true,
        port: rawPort,
        lanIp: validLanIp,
        detectedIps,
        isIpOnServer,
        localOk,
        lanSocketOk,
        lanSocketError,
        firewall,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در تست شبکه و فایروال' });
    }
  });

  // 6. GitHub Self-Update System (Zero-Data-Loss: protects PostgreSQL pgdata, backups & license)
  app.get('/api/system/github-update/status', requireAdmin, async (req, res) => {
    const cfg = loadServerNodeConfig();
    const localState = getUpdaterLocalState();
    const canBuildFromSource = await canBuildSourceLocally();
    res.json({
      success: true,
      currentAppVersion: localState.currentVersion,
      githubRepo: cfg.githubRepo || '',
      githubBranch: cfg.githubBranch || 'main',
      installedCommitSha: cfg.installedCommitSha || null,
      canBuildFromSource,
      hasEnvToken: Boolean(process.env.GITHUB_UPDATE_TOKEN),
      dataDir: NODE_CONFIG_DIR,
      updatesDir: localState.updatesDir,
      hasOverrideBundle: localState.hasOverrideBundle,
      canRollbackBundle: localState.canRollbackBundle,
      overrideSizeKb: localState.overrideSizeKb,
      lastGitHubUpdate: cfg.lastGitHubUpdate || null,
      latestAvailableUpdate: cfg.latestAvailableUpdate || null,
    });
  });

  app.post('/api/system/github-update/config', requireAdmin, sensitiveRateLimiter, (req, res) => {
    try {
      const validBranch = validateGitHubBranch(req.body?.branch);
      const rawRepo = String(req.body?.repo || '').trim();
      if (!rawRepo) {
        saveServerNodeConfig({ githubRepo: null, githubBranch: 'main', latestAvailableUpdate: null });
        return res.json({
          success: true,
          githubRepo: '',
          githubBranch: 'main',
          message: 'لینک مخزن گیت‌هاب با موفقیت پاک شد.',
        });
      }

      const validRepo = validateGitHubRepoSlug(rawRepo);
      if (!validRepo) {
        return res.status(400).json({
          success: false,
          error: 'لینک یا نام مخزن گیت‌هاب معتبر نیست. مثال صحیح: https://github.com/username/repo یا username/repo',
        });
      }

      saveServerNodeConfig({ githubRepo: validRepo, githubBranch: validBranch });
      return res.json({
        success: true,
        githubRepo: validRepo,
        githubBranch: validBranch,
        message: `لینک مخزن گیت‌هاب سرور روی «${validRepo}» (برنچ ${validBranch}) ذخیره شد.`,
      });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err?.message || 'خطا در ذخیره لینک مخزن گیت‌هاب' });
    }
  });

  app.post('/api/system/github-update/check', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const cfg = loadServerNodeConfig();
      const rawRepo = req.body?.repo || cfg.githubRepo || '';
      const validRepo = validateGitHubRepoSlug(rawRepo);
      if (!validRepo) {
        return res.status(400).json({
          success: false,
          error: 'آدرس مخزن گیت‌هاب معتبر نیست. مثال صحیح: username/anbarmeh-erp',
        });
      }

      const validBranch = validateGitHubBranch(req.body?.branch || cfg.githubBranch || 'main');
      const oneTimeToken = typeof req.body?.token === 'string' ? req.body.token : undefined;
      const checkResult = await fetchLatestGitHubRelease(
        validRepo,
        oneTimeToken,
        validBranch,
        cfg.installedCommitSha
      );

      const availInfo = {
        tagName:
          checkResult.latestRelease?.tagName ||
          (checkResult.latestCommit ? `${validBranch}@${checkResult.latestCommit.shortSha}` : validBranch),
        version:
          checkResult.latestRelease?.version ||
          checkResult.latestCommit?.shortSha ||
          checkResult.currentVersion,
        hasUpdate: checkResult.hasUpdate,
        checkedAt: new Date().toLocaleString('fa-IR'),
      };

      saveServerNodeConfig({
        ...(req.body?.saveRepo !== false ? { githubRepo: validRepo, githubBranch: validBranch } : {}),
        latestAvailableUpdate: availInfo,
      });

      if (checkResult.hasUpdate && sseClients.size > 0) {
        const noticePayload = JSON.stringify({
          type: 'update_available',
          appVersion: checkResult.currentVersion,
          latestAvailableUpdate: availInfo,
        });
        for (const client of sseClients) {
          try {
            client.res.write(`data: ${noticePayload}\n\n`);
          } catch {}
        }
      }

      res.json({
        success: true,
        ...checkResult,
        latestAvailableUpdate: availInfo,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'خطا در بررسی نسخه جدید از گیت‌هاب',
      });
    }
  });

  app.post('/api/system/github-update/apply', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const cfg = loadServerNodeConfig();
      const validRepo = validateGitHubRepoSlug(req.body?.repo || cfg.githubRepo || '');
      if (!validRepo) {
        return res.status(400).json({
          success: false,
          error: 'آدرس مخزن گیت‌هاب نامعتبر است.',
        });
      }
      const validBranch = validateGitHubBranch(req.body?.branch || cfg.githubBranch || 'main');

      let preUpdateBackupFile: string | null = null;
      let botDispatchSummary: { telegramSent: boolean; baleSent: boolean } = {
        telegramSent: false,
        baleSent: false,
      };
      try {
        preUpdateBackupFile = serverStore.createSnapshotBackup('pre_github_update');
        const state = serverStore.getState();
        const messengerCfg = state.messengerConfig || DEFAULT_MESSENGER_CONFIG;
        const botRes = await dispatchBackupToMessengers(messengerCfg, state, {
          target: 'all',
          title: '🛡️ بکاپ اضطراری و خودکار پیش از بروزرسانی سرور از گیت‌هاب',
        });
        botDispatchSummary = {
          telegramSent: Boolean(botRes?.telegram?.success),
          baleSent: Boolean(botRes?.bale?.success),
        };
      } catch (bakErr) {
        console.warn('[GitHubUpdater] Pre-update snapshot notice:', bakErr);
      }

      const requestedStrategy: GitHubUpdateStrategy | undefined =
        req.body?.strategy === 'windows_installer' ||
        req.body?.strategy === 'hot_bundle' ||
        req.body?.strategy === 'source_branch'
          ? req.body.strategy
          : undefined;
      const oneTimeToken = typeof req.body?.token === 'string' ? req.body.token : undefined;

      const staged = await downloadAndStageGitHubUpdate({
        repo: validRepo,
        branch: validBranch,
        strategy: requestedStrategy,
        oneTimeToken,
      });

      const historyEntry: GitHubUpdateHistoryRecord = {
        updatedAt: new Date().toLocaleString('fa-IR'),
        fromVersion: staged.fromVersion,
        toVersion: staged.toVersion,
        tagName: staged.tagName,
        strategy: staged.strategy,
        repo: validRepo,
        branch: validBranch,
        commitSha: staged.commitSha || null,
        backupFile: preUpdateBackupFile,
      };
      saveServerNodeConfig({
        githubRepo: validRepo,
        githubBranch: validBranch,
        installedCommitSha: staged.commitSha || cfg.installedCommitSha || null,
        lastGitHubUpdate: historyEntry,
        latestAvailableUpdate: {
          tagName: staged.tagName,
          version: staged.toVersion,
          hasUpdate: false,
          checkedAt: historyEntry.updatedAt,
        },
      });

      const strategyDesc =
        staged.strategy === 'source_branch'
          ? `کامپایل مستقیم از کدهای برنچ ${validBranch}`
          : staged.strategy === 'hot_bundle'
            ? 'آپدیت فوری هسته بدون قطعی PostgreSQL'
            : 'نصاب کامل ویندوز';

      const auditEntry = {
        id: `aud-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        timestamp: historyEntry.updatedAt,
        userId: authUser.id,
        userName: authUser.fullName || authUser.username,
        userRole: authUser.role,
        action: 'بروزرسانی سامانه از گیت‌هاب',
        module: 'تنظیمات و نگهداری سرور',
        description: `بروزرسانی از نسخه ${staged.fromVersion} به ${staged.tagName} (${strategyDesc}) | بکاپ سیستمی: ${preUpdateBackupFile || 'ثبت شد'} | تلگرام: ${botDispatchSummary.telegramSent ? 'ارسال شد' : '-'} | بله: ${botDispatchSummary.baleSent ? 'ارسال شد' : '-'}`,
      };
      const st = serverStore.getState();
      serverStore.updateState({
        auditLogs: [auditEntry as any, ...(st.auditLogs || []).slice(0, 199)],
      });

      const botNotes: string[] = [];
      if (botDispatchSummary.telegramSent) botNotes.push('تلگرام');
      if (botDispatchSummary.baleSent) botNotes.push('بله');
      const botNoteText = botNotes.length > 0 ? ` و به ربات ${botNotes.join(' و ')} ارسال گردید` : '';

      let successMessage = '';
      if (staged.strategy === 'source_branch') {
        successMessage = `بکاپ کامل .sql.gz در سیستم ذخیره${botNoteText} شد، کدهای برنچ «${validBranch}» (${staged.tagName}) مستقیماً کامپایل و هسته جدید آماده گردید. سرور ظرف ۲ ثانیه با حفظ کامل اطلاعات راه‌اندازی مجدد می‌شود.`;
      } else if (staged.strategy === 'hot_bundle') {
        successMessage = `بکاپ کامل .sql.gz در سیستم ذخیره${botNoteText} شد و هسته جدید (${staged.tagName}) بدون کوچک‌ترین تغییر در دیتابیس آماده است. سرور ظرف ۲ ثانیه با حفظ کامل اطلاعات راه‌اندازی مجدد می‌شود.`;
      } else {
        successMessage = `بکاپ کامل .sql.gz در سیستم ذخیره${botNoteText} شد و نصاب نسخه ${staged.tagName} دانلود گردید. در حال اجرای نصاب جدید (تمام داده‌ها و بکاپ‌ها محفوظ می‌مانند)...`;
      }

      res.json({
        success: true,
        ...staged,
        preUpdateBackupFile,
        botDispatchSummary,
        message: successMessage,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'خطا در دانلود یا آماده‌سازی آپدیت از گیت‌هاب',
      });
    }
  });

  app.post('/api/system/github-update/rollback', requireAdmin, sensitiveRateLimiter, (req, res) => {
    try {
      const rb = rollbackOverrideBundleOnDisk();
      const cfg = loadServerNodeConfig();
      saveServerNodeConfig({
        lastGitHubUpdate: {
          updatedAt: new Date().toLocaleString('fa-IR'),
          fromVersion: readCurrentPackageVersion(),
          toVersion: rb.rolledBackTo === 'previous_override' ? 'نسخه قبلی' : 'نسخه پایه نصاب',
          tagName: 'rollback',
          strategy: 'rollback',
          repo: cfg.githubRepo || '',
        },
      });

      res.json({
        success: true,
        rolledBackTo: rb.rolledBackTo,
        message: 'بازگشت به نسخه قبلی با موفقیت آماده شد. در حال بارگذاری مجدد هسته سرور...',
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || 'امکان بازگشت نسخه وجود ندارد.',
      });
    }
  });

  // =========================================================================
  //  LOCAL CLIENT RELEASES FOLDER (Electron / Tauri Client Auto-Updates)
  // =========================================================================
  // Ensure the server-side client-releases folder exists immediately at boot
  try {
    resolveClientReleasesDirs(NODE_CONFIG_DIR);
  } catch {}

  app.get('/api/client-releases/latest', (req, res) => {
    try {
      const runtimeHint = typeof req.query.runtime === 'string' ? req.query.runtime : '';
      const currentVersion = typeof req.query.currentVersion === 'string' ? req.query.currentVersion : '';
      const result = findLatestClientRelease(NODE_CONFIG_DIR, runtimeHint, currentVersion);
      res.json({
        success: true,
        ...result,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'خطا در بررسی نسخه جدید کلاینت‌ها.',
      });
    }
  });

  app.get('/api/client-releases/list', requireAdmin, (_req, res) => {
    try {
      const listing = listClientReleases(NODE_CONFIG_DIR);
      res.json({
        success: true,
        ...listing,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'خطا در خواندن پوشه فایل‌های کلاینت.',
      });
    }
  });

  app.get('/api/client-releases/download/:filename', (req, res) => {
    try {
      const resolved = resolveSafeClientReleaseFile(NODE_CONFIG_DIR, req.params.filename);
      if (!resolved) {
        return res.status(404).json({
          success: false,
          error: 'فایل نصاب موردنظر یافت نشد.',
        });
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Length', String(resolved.sizeBytes));
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${resolved.fileName.replace(/["\\\r\n]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(resolved.fileName)}`
      );
      const stream = fs.createReadStream(resolved.filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ success: false, error: 'خطا در دانلود فایل نصاب کلاینت.' });
      }
    }
  });

  // =========================================================================
  //  FIRST-RUN ATOMIC INSTALLATION BOOTSTRAP (Company + Master Admin)
  // =========================================================================
  app.post('/api/setup/complete', sensitiveRateLimiter, async (req, res) => {
    try {
      const current = serverStore.getState();
      if (current.isInstalled === true && Array.isArray(current.users) && current.users.length > 0) {
        return res.status(409).json({
          success: false,
          error: 'راه‌اندازی اولیه قبلاً انجام شده است و حساب مدیر کل فعال می‌باشد.',
        });
      }

      const rawCompany = String(req.body?.companyName || '').trim();
      const rawUsername = normalizeUsername(String(req.body?.adminUsername || ''));
      const rawPassword = String(req.body?.adminPassword || '');
      const rawFullName = String(req.body?.adminFullName || '').trim() || 'مدیر ارشد سیستم';

      if (!rawCompany || rawCompany.length < 2) {
        return res.status(400).json({
          success: false,
          error: 'لطفاً نام شرکت یا مجموعه را وارد کنید.',
        });
      }
      if (!rawUsername || rawUsername.length < 2) {
        return res.status(400).json({
          success: false,
          error: 'لطفاً نام کاربری معتبر برای مدیر سیستم وارد کنید.',
        });
      }
      if (rawPassword.length < 4 || rawPassword.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({
          success: false,
          error: 'کلمه عبور باید بین ۴ تا ۲۵۶ کاراکتر باشد.',
        });
      }

      const adminUserObj = {
        id: 'usr-1',
        username: rawUsername,
        password: await hashPasswordServerScryptAsync(rawPassword),
        fullName: rawFullName,
        role: 'SystemAdmin' as const,
        department: 'مدیریت',
        email: 'admin@local.host',
        allowedTabs: ['*'],
        isActive: true,
        canAdd: true,
        canEdit: true,
        canDelete: true,
        canExport: true,
        canViewPrices: true,
      };

      const initialLog = {
        id: `log-${Date.now()}-setup`,
        timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
        userId: 'usr-1',
        userName: rawFullName,
        role: 'SystemAdmin',
        action: 'نصب و فعال‌سازی سیستم',
        targetEntity: 'System',
        targetId: 'SETUP',
        details: `فعال‌سازی اولیه سیستم برای شرکت «${rawCompany}» و ثبت حساب مدیر کل (${rawUsername})`,
      };

      const savedState = serverStore.replaceState({
        companyName: rawCompany,
        isInstalled: true,
        users: [adminUserObj],
        auditLogs: [initialLog as any],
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
        traceabilityEvents: [],
      });

      const sessionToken = createSignedSessionToken(adminUserObj);
      res.json({
        success: true,
        token: sessionToken,
        version: savedState.version,
        companyName: savedState.companyName,
        user: sanitizeUserForClient(adminUserObj),
        data: sanitizeStateForClient(savedState),
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'خطا در ثبت اطلاعات راه‌اندازی اولیه سیستم',
      });
    }
  });

  // =========================================================================
  //  CENTRALIZED SERVER DATA & REAL-TIME MULTI-CLIENT SYNC ENDPOINTS
  // =========================================================================

  // Non-blocking async gzip helper (runs on libuv threadpool so 100 concurrent users never stall the event loop)
  const gzipAsync = (buf: Buffer): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      zlib.gzip(buf, { level: 4 }, (err, compressed) => {
        if (err) reject(err);
        else resolve(compressed);
      });
    });

  type DataSnapshotEntry = { etag: string; jsonBuf: Buffer; gzipBuf: Buffer };

  // Version-keyed async response cache for GET /api/data (deduplicated per version & bounded per-user LRU max 150)
  let cachedSnapshotVersion: number | null = null;
  let adminSnapshotPromise: Promise<DataSnapshotEntry> | null = null;
  const userSnapshotCache = new Map<string, Promise<DataSnapshotEntry>>();
  const MAX_USER_SNAPSHOT_CACHE = 150;

  const ensureSnapshotCacheVersion = (version: number) => {
    if (cachedSnapshotVersion !== version) {
      cachedSnapshotVersion = version;
      adminSnapshotPromise = null;
      userSnapshotCache.clear();
    }
  };

  const getAdminDataSnapshotAsync = (state: ReturnType<typeof serverStore.getState>): Promise<DataSnapshotEntry> => {
    ensureSnapshotCacheVersion(state.version);
    if (!adminSnapshotPromise) {
      adminSnapshotPromise = (async () => {
        const jsonBuf = Buffer.from(
          JSON.stringify({
            success: true,
            version: state.version,
            lastUpdated: state.lastUpdated,
            data: sanitizeStateForClient(state),
          }),
          'utf-8'
        );
        const gzipBuf = await gzipAsync(jsonBuf);
        return { etag: `"v-${state.version}"`, jsonBuf, gzipBuf };
      })().catch((err) => {
        adminSnapshotPromise = null;
        throw err;
      });
    }
    return adminSnapshotPromise;
  };

  const getUserDataSnapshotAsync = (
    state: ReturnType<typeof serverStore.getState>,
    authUser: any
  ): Promise<DataSnapshotEntry> => {
    ensureSnapshotCacheVersion(state.version);
    const uid = String(authUser?.id || 'anon');
    const existing = userSnapshotCache.get(uid);
    if (existing) return existing;

    if (userSnapshotCache.size >= MAX_USER_SNAPSHOT_CACHE) {
      const oldestKey = userSnapshotCache.keys().next().value;
      if (oldestKey !== undefined) userSnapshotCache.delete(oldestKey);
    }

    const promise = (async () => {
      const jsonBuf = Buffer.from(
        JSON.stringify({
          success: true,
          version: state.version,
          lastUpdated: state.lastUpdated,
          data: sanitizeStateForClient(state, authUser),
        }),
        'utf-8'
      );
      const gzipBuf = await gzipAsync(jsonBuf);
      return { etag: `"v-${state.version}-u-${uid}"`, jsonBuf, gzipBuf };
    })().catch((err) => {
      userSnapshotCache.delete(uid);
      throw err;
    });

    userSnapshotCache.set(uid, promise);
    return promise;
  };

  // 1. GET /api/data - Full state retrieval (non-blocking async gzip + per-user versioned cache for 100+ concurrent users)
  app.get('/api/data', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const state = serverStore.getState();
      const expectedEtag =
        authUser.role === 'SystemAdmin'
          ? `"v-${state.version}"`
          : `"v-${state.version}-u-${String(authUser.id || 'anon')}"`;

      // Fast-path ETag check BEFORE any serialization or compression
      if (req.headers['if-none-match'] === expectedEtag) {
        return res.status(304).end();
      }

      const snapshot =
        authUser.role === 'SystemAdmin'
          ? await getAdminDataSnapshotAsync(state)
          : await getUserDataSnapshotAsync(state, authUser);

      res.setHeader('ETag', snapshot.etag);
      res.setHeader('Cache-Control', authUser.role === 'SystemAdmin' ? 'no-cache' : 'no-cache, private');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');

      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      if (snapshot.gzipBuf && acceptEncoding.includes('gzip')) {
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(snapshot.gzipBuf);
      }
      return res.send(snapshot.jsonBuf);
    } catch (err: any) {
      console.error('Error in GET /api/data:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. GET /api/data/version - Ultra-lightweight endpoint for authenticated background polling
  app.get('/api/data/version', requireAuth, (req, res) => {
    try {
      const ver = serverStore.getVersion();
      res.json({
        success: true,
        version: ver.version,
        lastUpdated: ver.lastUpdated,
        counts: ver.counts,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // =========================================================================
  //  HIGH-SCALE PAGINATED QUERIES, O(1) BARCODE, SEQUENCES & ASYNC REPORTS
  // =========================================================================

  const QUERYABLE_COLLECTIONS = new Set<keyof ServerDatabaseState>([
    'items',
    'inventory',
    'stockInDocs',
    'stockOutDocs',
    'transfers',
    'purchaseRequests',
    'projects',
    'boms',
    'productionLogs',
    'materialHandovers',
    'traceabilityEvents',
    'auditLogs',
    'stockCountings',
    'contractors',
    'contractorContracts',
    'contractorTransactions',
  ]);

  const stripPriceFieldsIfRestricted = (obj: any, canViewPrices: boolean): any => {
    if (canViewPrices || !obj || typeof obj !== 'object') return obj;
    const copy: any = Array.isArray(obj) ? obj.map((v) => stripPriceFieldsIfRestricted(v, false)) : { ...obj };
    if (!Array.isArray(copy)) {
      if ('unitPrice' in copy) copy.unitPrice = 0;
      if ('price' in copy) copy.price = 0;
      if ('totalAmount' in copy) copy.totalAmount = 0;
      if ('amount' in copy) copy.amount = 0;
      if ('contractAmount' in copy) copy.contractAmount = 0;
      if (Array.isArray(copy.items)) {
        copy.items = copy.items.map((line: any) => stripPriceFieldsIfRestricted(line, false));
      }
    }
    return copy;
  };

  const toSummaryPayload = (payload: any): any => {
    if (!payload || typeof payload !== 'object') return payload;
    const summary: any = { ...payload };
    // Separate heavy list-view rows from nested detail lines (fetched on-demand via GET /api/query/:collection/:id)
    if (Array.isArray(summary.items) && summary.items.length > 0) {
      summary.itemsCount = summary.items.length;
      delete summary.items;
    }
    if (Array.isArray(summary.components) && summary.components.length > 0) {
      summary.componentsCount = summary.components.length;
      delete summary.components;
    }
    if (Array.isArray(summary.entries) && summary.entries.length > 0) {
      summary.entriesCount = summary.entries.length;
      delete summary.entries;
    }
    return summary;
  };

  // 2.0.1 GET /api/query/:collection - Strict server-side pagination (max 50 rows/request) + summary mode
  app.get('/api/query/:collection', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const collection = String(req.params.collection || '') as keyof ServerDatabaseState;
      if (!QUERYABLE_COLLECTIONS.has(collection)) {
        return res.status(400).json({ success: false, error: 'مجموعه درخواستی معتبر نیست.' });
      }
      if (collection === 'auditLogs' && authUser.role !== 'SystemAdmin') {
        return res.status(403).json({ success: false, error: 'دسترسی به گزارش ممیزی فقط برای مدیر ارشد مجاز است.' });
      }

      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 25));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status.slice(0, 64) : undefined;
      const refId = typeof req.query.refId === 'string' ? req.query.refId.slice(0, 80) : undefined;
      const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.slice(0, 32) : undefined;
      const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.slice(0, 32) : undefined;
      const sortByRaw = String(req.query.sortBy || 'date_val');
      const allowedSorts = new Set(['date_val', 'code', 'title', 'numeric_val', 'updated_at']);
      const sortBy = (allowedSorts.has(sortByRaw) ? sortByRaw : 'date_val') as
        | 'date_val'
        | 'code'
        | 'title'
        | 'numeric_val'
        | 'updated_at';
      const sortDir = String(req.query.sortDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
      const summaryMode = req.query.summary !== 'false';
      const canViewPrices = authUser.role === 'SystemAdmin' || authUser.canViewPrices !== false;

      const cursorDate = typeof req.query.cursorDate === 'string' ? req.query.cursorDate.slice(0, 64) : undefined;
      const cursorId = typeof req.query.cursorId === 'string' ? req.query.cursorId.slice(0, 128) : undefined;

      const pgResult = await postgresEngine.queryEntityPage({
        stateKey: collection,
        limit,
        offset,
        cursorDate,
        cursorId,
        search,
        status,
        refId,
        dateFrom,
        dateTo,
        sortBy,
        sortDir,
      });

      const sqliteResult = !pgResult
        ? sqliteEngine.queryEntityPage({
            stateKey: collection,
            limit,
            offset,
            cursorDate,
            cursorId,
            search,
            status,
            refId,
            dateFrom,
            dateTo,
            sortBy,
            sortDir,
          })
        : null;

      const pageData =
        pgResult ||
        sqliteResult ||
        serverStore.queryCollectionFallback({
          stateKey: collection,
          limit,
          offset,
          search,
          status,
          refId,
          dateFrom,
          dateTo,
          sortBy,
          sortDir,
        });

      const rows = pageData.rows.map((r) => {
        const cleaned = stripPriceFieldsIfRestricted(r.payload, canViewPrices);
        return summaryMode ? toSummaryPayload(cleaned) : cleaned;
      });

      res.json({
        success: true,
        source: pgResult ? 'postgresql' : sqliteResult ? 'sqlite_wal' : 'memory_index',
        collection,
        total: pageData.total,
        limit: pageData.limit,
        offset: pageData.offset,
        hasMore: (pageData as any).nextCursor !== undefined
          ? Boolean((pageData as any).nextCursor)
          : pageData.offset + rows.length < pageData.total,
        nextCursor: (pageData as any).nextCursor ?? null,
        rows,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در واکشی صفحه‌بندی‌شده اطلاعات' });
    }
  });

  // 2.0.2 GET /api/query/:collection/:id - On-demand full record detail fetch
  app.get('/api/query/:collection/:id', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const collection = String(req.params.collection || '') as keyof ServerDatabaseState;
      const recordId = String(req.params.id || '').trim().slice(0, 128);
      if (!QUERYABLE_COLLECTIONS.has(collection) || !recordId) {
        return res.status(400).json({ success: false, error: 'شناسه یا مجموعه درخواستی معتبر نیست.' });
      }
      if (collection === 'auditLogs' && authUser.role !== 'SystemAdmin') {
        return res.status(403).json({ success: false, error: 'دسترسی غیرمجاز.' });
      }

      const canViewPrices = authUser.role === 'SystemAdmin' || authUser.canViewPrices !== false;
      let record = await postgresEngine.getEntityDetailById(collection, recordId);
      if (!record) {
        record = sqliteEngine.getEntityDetailById(collection, recordId);
      }
      if (!record) {
        const list = (serverStore.getState() as any)[collection];
        if (Array.isArray(list)) {
          record = list.find((item: any) => String(item?.id || '') === recordId) || null;
        }
      }
      if (!record) {
        return res.status(404).json({ success: false, error: 'رکورد مورد نظر یافت نشد.' });
      }
      res.json({
        success: true,
        collection,
        data: stripPriceFieldsIfRestricted(record, canViewPrices),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در دریافت جزئیات رکورد' });
    }
  });

  // 2.0.3 GET /api/barcode/lookup - O(1) indexed barcode/SKU lookup + per-warehouse stock breakdown
  app.get('/api/barcode/lookup', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const rawCode = String(req.query.code || '').trim().slice(0, 128);
      if (!rawCode) {
        return res.status(400).json({ success: false, error: 'کد یا بارکد الزامی است.' });
      }
      const canViewPrices = authUser.role === 'SystemAdmin' || authUser.canViewPrices !== false;
      const normalized = toEnglishDigits(rawCode).trim();

      const fast = serverStore.lookupBarcodeFast(normalized);
      let item = fast.item;
      if (!item) {
        const pgItem = await postgresEngine.lookupItemByBarcode(normalized);
        if (pgItem) item = pgItem;
      }
      if (!item) {
        const sqItem = sqliteEngine.lookupItemByBarcode(normalized);
        if (sqItem) item = sqItem;
      }
      if (!item) {
        return res.json({ success: true, found: false, item: null, totalStock: 0, warehousesBreakdown: [] });
      }

      res.json({
        success: true,
        found: true,
        item: stripPriceFieldsIfRestricted(item, canViewPrices),
        totalStock: fast.totalStock,
        warehousesBreakdown: fast.warehousesBreakdown,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در جستجوی سریع بارکد' });
    }
  });

  // 2.0.4 POST /api/sequences/next - Atomic, deadlock-free concurrent document numbering
  const ALLOWED_SEQUENCE_DOC_TYPES: Record<string, string> = {
    stock_in: 'IN',
    stock_out: 'OUT',
    transfer: 'TRF',
    purchase_request: 'PR',
    production_log: 'PRD',
    stock_counting: 'CNT',
    barcode: 'BC',
  };

  app.post('/api/sequences/next', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const isReadOnly =
        authUser.role !== 'SystemAdmin' &&
        (authUser.role === 'Viewer' || (authUser.canAdd === false && authUser.canEdit === false));
      if (isReadOnly) {
        return res.status(403).json({ success: false, error: 'کاربر فقط خواندنی مجاز به دریافت شماره سند جدید نیست.' });
      }

      const docType = String(req.body?.docType || '').trim().toLowerCase();
      const prefix = ALLOWED_SEQUENCE_DOC_TYPES[docType];
      if (!prefix) {
        return res.status(400).json({ success: false, error: 'نوع سند برای شماره‌گذاری معتبر نیست.' });
      }

      const fiscalYear = String(req.body?.fiscalYear || new Date().getFullYear())
        .replace(/[^0-9]/g, '')
        .slice(0, 6) || String(new Date().getFullYear());
      const minFloor = Math.max(0, Math.min(99999999, Math.floor(Number(req.body?.minFloor) || 0)));
      const seqKey = `${docType}:${fiscalYear}`;

      const pgNext = await postgresEngine.nextSequenceNumber(seqKey, minFloor);
      const nextNum = pgNext !== null ? pgNext : serverStore.nextSequenceFallback(seqKey, minFloor);
      const formattedCode = `${prefix}-${fiscalYear}-${String(nextNum).padStart(5, '0')}`;

      res.json({
        success: true,
        source: pgNext !== null ? 'postgresql_sequence' : 'memory_sequence',
        seqKey,
        number: nextNum,
        formattedCode,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در تولید شماره سند یکتا' });
    }
  });

  // 2.0.5 GET /api/analytics/monthly-summary - Pre-aggregated monthly stock rollups (zero historical scan)
  app.get('/api/analytics/monthly-summary', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const canViewPrices = authUser.role === 'SystemAdmin' || authUser.canViewPrices !== false;
      const periodYm = typeof req.query.periodYm === 'string' && /^\d{4}-\d{2}$/.test(req.query.periodYm)
        ? req.query.periodYm
        : undefined;
      const warehouseId = typeof req.query.warehouseId === 'string' ? req.query.warehouseId.trim().slice(0, 80) : undefined;
      const itemId = typeof req.query.itemId === 'string' ? req.query.itemId.trim().slice(0, 80) : undefined;

      const pgRows = await postgresEngine.getMonthlyInventorySummary({ periodYm, warehouseId, itemId });
      const rows = (pgRows || serverStore.getMonthlyMovementSummaryFast({ periodYm, warehouseId, itemId })).map((r) =>
        canViewPrices ? r : { ...r, inValue: 0, outValue: 0 }
      );

      res.json({
        success: true,
        source: pgRows ? 'postgresql_summary_table' : 'memory_summary_cache',
        count: rows.length,
        rows,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در دریافت خلاصه ماهانه موجودی' });
    }
  });

  // 2.0.6 Non-blocking Background Heavy Report / Export Job APIs
  const ALLOWED_REPORT_TYPES = new Set<HeavyReportJobType>([
    'inventory_valuation',
    'kardex_ledger',
    'stock_movements',
    'audit_export',
  ]);

  app.post('/api/jobs/reports', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const type = String(req.body?.type || '') as HeavyReportJobType;
      if (!ALLOWED_REPORT_TYPES.has(type)) {
        return res.status(400).json({ success: false, error: 'نوع گزارش درخواستی معتبر نیست.' });
      }
      if (authUser.role !== 'SystemAdmin' && authUser.canExport === false) {
        return res.status(403).json({ success: false, error: 'شما مجوز خروجی گرفتن از گزارش‌ها را ندارید.' });
      }
      if (type === 'audit_export' && authUser.role !== 'SystemAdmin') {
        return res.status(403).json({ success: false, error: 'خروجی گزارش ممیزی فقط برای مدیر ارشد مجاز است.' });
      }

      const result = reportJobQueue.enqueue(
        {
          type,
          warehouseId: typeof req.body?.warehouseId === 'string' ? req.body.warehouseId.slice(0, 80) : undefined,
          itemId: typeof req.body?.itemId === 'string' ? req.body.itemId.slice(0, 80) : undefined,
          dateFrom: typeof req.body?.dateFrom === 'string' ? req.body.dateFrom.slice(0, 32) : undefined,
          dateTo: typeof req.body?.dateTo === 'string' ? req.body.dateTo.slice(0, 32) : undefined,
        },
        authUser,
        serverStore.getState()
      );

      if (result.error) {
        return res.status(result.statusCode || 400).json({ success: false, error: result.error });
      }

      res.status(202).json({ success: true, job: result.job });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'خطا در ثبت صف گزارش پس‌زمینه' });
    }
  });

  app.get('/api/jobs/reports', requireAuth, (req, res) => {
    const authUser = (req as any).authUser;
    res.json({
      success: true,
      jobs: reportJobQueue.listJobsForUser(authUser),
    });
  });

  app.get('/api/jobs/reports/:jobId', requireAuth, (req, res) => {
    const authUser = (req as any).authUser;
    const jobId = String(req.params.jobId || '').trim().slice(0, 80);
    const result = reportJobQueue.getJobForUser(jobId, authUser);
    if (result.notFound) return res.status(404).json({ success: false, error: 'گزارش مورد نظر یافت نشد یا منقضی شده است.' });
    if (result.forbidden) return res.status(403).json({ success: false, error: 'دسترسی به گزارش کاربر دیگر مجاز نیست.' });
    res.json({ success: true, job: result.job });
  });

  app.get('/api/jobs/reports/:jobId/download', requireAuth, (req, res) => {
    const authUser = (req as any).authUser;
    const jobId = String(req.params.jobId || '').trim().slice(0, 80);
    const result = reportJobQueue.getCompletedBufferForUser(jobId, authUser);
    if (result.notFound) return res.status(404).json({ success: false, error: 'فایل گزارش یافت نشد یا منقضی شده است.' });
    if (result.forbidden) return res.status(403).json({ success: false, error: 'دسترسی به فایل گزارش کاربر دیگر مجاز نیست.' });
    if (result.notReady || !result.buffer) return res.status(409).json({ success: false, error: 'گزارش هنوز در حال آماده‌سازی است.' });

    const safeFileName = String(result.fileName || 'report.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(result.buffer);
  });

  // 2.1 SSE: Authenticated Real-Time Server-Sent Events stream (user-scoped DM/audit/secret isolation)
  app.get('/api/events', requireAuth, (req, res) => {
    const authUser = (req as any).authUser;
    req.setTimeout(0);
    res.setTimeout(0);
    req.socket?.setTimeout?.(0);
    req.socket?.setNoDelay?.(true);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const currentState = serverStore.getState();
    res.write(`data: ${JSON.stringify({ type: 'init', version: currentState.version, lastUpdated: currentState.lastUpdated })}\n\n`);

    const clientEntry: SseClientEntry = {
      res,
      userId: String(authUser.id || ''),
      role: String(authUser.role || 'Viewer'),
    };
    sseClients.add(clientEntry);

    const cleanup = () => {
      sseClients.delete(clientEntry);
      try { res.end(); } catch {}
    };
    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  // Keep-alive heartbeat every 15s to keep connections alive through proxies / networks
  const SSE_MAX_BACKPRESSURE_BYTES = 2 * 1024 * 1024;
  setInterval(() => {
    for (const client of sseClients) {
      if (client.res.writableEnded || client.res.destroyed || client.res.writableLength > SSE_MAX_BACKPRESSURE_BYTES) {
        sseClients.delete(client);
        try { client.res.destroy(); } catch {}
        continue;
      }
      try {
        client.res.write(`: heartbeat\n\n`);
      } catch {
        sseClients.delete(client);
      }
    }
  }, 15000);

  // Broadcast state changes in real time (< 30ms) with strict per-user DM/audit/config scoping and OOM backpressure guard
  serverStore.onStateChange((newState, partialUpdates, sourceClientId) => {
    if (sseClients.size === 0) return;

    const hasUserSensitivePartial =
      !partialUpdates ||
      'messages' in partialUpdates ||
      'notifications' in partialUpdates ||
      'auditLogs' in partialUpdates ||
      'messengerConfig' in partialUpdates;

    const adminSerializedEvent = `data: ${JSON.stringify({
      type: 'sync',
      version: newState.version,
      lastUpdated: newState.lastUpdated,
      sourceClientId: sourceClientId || null,
      updates: partialUpdates ? sanitizePartialForClient(partialUpdates) : null,
      data: partialUpdates ? undefined : sanitizeStateForClient(newState)
    })}\n\n`;

    for (const client of sseClients) {
      if (client.res.writableEnded || client.res.destroyed || client.res.writableLength > SSE_MAX_BACKPRESSURE_BYTES) {
        sseClients.delete(client);
        try { client.res.destroy(); } catch {}
        continue;
      }
      try {
        if (client.role === 'SystemAdmin' || !hasUserSensitivePartial) {
          client.res.write(adminSerializedEvent);
        } else {
          const recipientCtx = { id: client.userId, role: client.role };
          const scopedEvent = `data: ${JSON.stringify({
            type: 'sync',
            version: newState.version,
            lastUpdated: newState.lastUpdated,
            sourceClientId: sourceClientId || null,
            updates: partialUpdates ? sanitizePartialForClient(partialUpdates, recipientCtx) : null,
            data: partialUpdates ? undefined : sanitizeStateForClient(newState, recipientCtx),
          })}\n\n`;
          client.res.write(scopedEvent);
        }
      } catch {
        sseClients.delete(client);
      }
    }
  });

  // Strict RBAC state-mutation sanitizer for POST /api/sync and POST /api/data
  const ALLOWED_SYNC_STATE_KEYS = new Set([
    'companyName', 'isInstalled', 'users', 'items', 'itemGroups', 'warehouses',
    'contractors', 'contractorContracts', 'contractorTransactions', 'inventory',
    'boms', 'projects', 'operators', 'stockCountings', 'stockInDocs', 'stockOutDocs',
    'transfers', 'purchaseRequests', 'productionLogs', 'materialHandovers',
    'notifications', 'auditLogs', 'traceabilityEvents', 'fiscalYears',
    'autoBackupIntervalHours', 'lastBackupTimestamp', 'backupHistory',
    'messengerConfig', 'messages', 'channels'
  ]);
  const ADMIN_ONLY_STATE_KEYS = new Set([
    'users', 'messengerConfig', 'isInstalled', 'companyName',
    'autoBackupIntervalHours', 'lastBackupTimestamp', 'backupHistory',
    'fiscalYears', 'warehouses'
  ]);
  const OPERATIONAL_WRITE_KEYS = new Set([
    'items', 'itemGroups', 'contractors', 'contractorContracts', 'contractorTransactions',
    'inventory', 'boms', 'projects', 'operators', 'stockCountings', 'stockInDocs',
    'stockOutDocs', 'transfers', 'purchaseRequests', 'productionLogs',
    'materialHandovers', 'traceabilityEvents', 'channels'
  ]);

  const filterAuthorizedStateMutation = async (
    rawUpdates: Record<string, any>,
    authUser: any,
    currentState: ReturnType<typeof serverStore.getState>
  ): Promise<{ filtered: Record<string, any>; forbiddenError?: string }> => {
    const isAdmin = authUser.role === 'SystemAdmin';
    const isReadOnlyUser =
      !isAdmin &&
      (authUser.role === 'Viewer' ||
        (authUser.canAdd === false && authUser.canEdit === false && authUser.canDelete === false));

    const filtered: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawUpdates || {})) {
      if (!ALLOWED_SYNC_STATE_KEYS.has(k)) continue;
      if (!isAdmin && ADMIN_ONLY_STATE_KEYS.has(k)) continue;
      if (isReadOnlyUser && OPERATIONAL_WRITE_KEYS.has(k)) {
        return {
          filtered: {},
          forbiddenError: 'حساب کاربری شما صرفاً دارای دسترسی مشاهده (فقط خواندنی) است و مجاز به تغییر داده‌های عملیاتی نیست.'
        };
      }
      filtered[k] = v;
    }

    if (isAdmin) {
      if (Array.isArray(filtered.users)) {
        filtered.users = await hashUserPasswordsOnServerAsync(filtered.users);
      }
      return { filtered };
    }

    // Non-admin auditLogs: enforce strictly append-only (never delete or forge existing audit entries)
    if (Array.isArray(filtered.auditLogs)) {
      const existingLogs = currentState.auditLogs || [];
      const existingIds = new Set(existingLogs.map((l: any) => l?.id));
      const newEntries = filtered.auditLogs
        .filter((entry: any) => entry && typeof entry === 'object' && entry.id && !existingIds.has(entry.id))
        .slice(0, 20)
        .map((entry: any) => ({
          ...entry,
          userId: authUser.id,
          userName: authUser.fullName || authUser.username,
          userRole: authUser.role,
        }));
      if (newEntries.length > 0) {
        filtered.auditLogs = [...newEntries, ...existingLogs].slice(0, 500);
      } else {
        delete filtered.auditLogs;
      }
    }

    // Non-admin messages: preserve all other users' messages & private DMs, prevent senderId forgery
    if (Array.isArray(filtered.messages)) {
      const existingMsgs = currentState.messages || [];
      const existingById = new Map(existingMsgs.map((m: any) => [m?.id, m]));
      const incomingById = new Map(
        filtered.messages
          .filter((m: any) => m && typeof m === 'object' && typeof m.id === 'string')
          .map((m: any) => [m.id, m])
      );
      const mergedMsgs: any[] = [];
      for (const existing of existingMsgs) {
        const inc = incomingById.get(existing.id);
        if (!inc) {
          // Only the sender may delete their own message
          if (existing.senderId !== authUser.id) {
            mergedMsgs.push(existing);
          }
          continue;
        }
        // Only the sender may edit message text; other visible participants may update readBy/reactions only
        const canSee = !existing.recipientId || existing.senderId === authUser.id || existing.recipientId === authUser.id;
        if (!canSee) {
          mergedMsgs.push(existing);
        } else if (existing.senderId === authUser.id) {
          mergedMsgs.push({ ...existing, ...inc, senderId: existing.senderId, senderName: existing.senderName });
        } else {
          mergedMsgs.push({
            ...existing,
            isRead: existing.recipientId === authUser.id ? Boolean(inc.isRead) : existing.isRead,
            readBy: Array.isArray(inc.readBy)
              ? Array.from(new Set([...(Array.isArray(existing.readBy) ? existing.readBy : []), authUser.id]))
              : existing.readBy,
            reactions: inc.reactions && typeof inc.reactions === 'object' ? inc.reactions : existing.reactions,
          });
        }
      }
      for (const [id, inc] of incomingById.entries()) {
        if (!existingById.has(id)) {
          mergedMsgs.push({
            ...inc,
            senderId: authUser.id,
            senderName: authUser.fullName || authUser.username,
            senderRole: authUser.role || 'Storekeeper',
          });
        }
      }
      filtered.messages = mergedMsgs;
    }

    return { filtered };
  };

  // 3. POST /api/sync - Authenticated real-time synchronization & delta merge (RBAC hardened)
  app.post('/api/sync', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const { updates, clientId } = req.body || {};
      const currentState = serverStore.getState();

      if (updates && typeof updates === 'object' && Object.keys(updates).length > 0) {
        const { filtered, forbiddenError } = await filterAuthorizedStateMutation(updates, authUser, currentState);
        if (forbiddenError) {
          return res.status(403).json({ success: false, error: forbiddenError });
        }
        if (Object.keys(filtered).length === 0) {
          return res.json({
            success: true,
            synced: false,
            serverVersion: currentState.version,
            lastUpdated: currentState.lastUpdated,
          });
        }

        const updatedState = serverStore.updateState(filtered, clientId);
        return res.json({
          success: true,
          synced: true,
          serverVersion: updatedState.version,
          lastUpdated: updatedState.lastUpdated,
        });
      }

      return res.json({
        success: true,
        synced: false,
        serverVersion: currentState.version,
        lastUpdated: currentState.lastUpdated,
        data: sanitizeStateForClient(currentState, authUser),
      });
    } catch (err: any) {
      console.error('Error in POST /api/sync:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. POST /api/data - Authenticated state update (RBAC hardened)
  app.post('/api/data', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const payload = req.body;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ success: false, error: 'Invalid payload' });
      }

      const currentState = serverStore.getState();
      const { filtered, forbiddenError } = await filterAuthorizedStateMutation(payload, authUser, currentState);
      if (forbiddenError) {
        return res.status(403).json({ success: false, error: forbiddenError });
      }
      if (Object.keys(filtered).length === 0) {
        return res.json({
          success: true,
          version: currentState.version,
          lastUpdated: currentState.lastUpdated,
          data: sanitizeStateForClient(currentState, authUser),
        });
      }

      const updated = serverStore.updateState(filtered);
      res.json({
        success: true,
        version: updated.version,
        lastUpdated: updated.lastUpdated,
        data: sanitizeStateForClient(updated, authUser),
      });
    } catch (err: any) {
      console.error('Error in POST /api/data:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4.1 POST /api/pre-update-backup
  app.post('/api/pre-update-backup', requireAdmin, async (req, res) => {
    try {
      const state = serverStore.getState();
      const snapshotFile = serverStore.createSnapshotBackup('pre_update_manual');
      const config = state.messengerConfig || DEFAULT_MESSENGER_CONFIG;
      
      const results = await dispatchBackupToMessengers(config, state, {
        target: 'all',
        title: `🚨 پشتیبان خودکار پیش از اعمال بروزرسانی سامانه انبارمه (${new Date().toLocaleTimeString('fa-IR')})`
      });

      res.json({
        success: true,
        message: 'پشتیبان با موفقیت بر روی دیسک ذخیره و به ربات‌ها ارسال گردید.',
        snapshotFile,
        results
      });
    } catch (err: any) {
      console.error('Error in POST /api/pre-update-backup:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. POST /api/reset-data - Reset server database to default factory state (SystemAdmin)
  app.post('/api/reset-data', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const preState = serverStore.getState();
      if (preState.messengerConfig) {
        dispatchBackupToMessengers(preState.messengerConfig, preState, {
          target: 'all',
          title: '🚨 پشتیبان اضطراری پیش از بازنشانی داده‌های سرور'
        }).catch(() => {});
      }

      const defaultState = serverStore.resetToDefault();
      await ensureAllStoredUsersScryptHashedAsync();
      revokeAllOtherSessions((req as any).authSessionId);
      res.json({
        success: true,
        message: 'پایگاه داده سرور با موفقیت به حالت اولیه بازنشانی شد.',
        version: defaultState.version,
        data: sanitizeStateForClient(serverStore.getState()),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5.1 POST /api/reset-empty - Reset server database to completely clean/raw empty state (SystemAdmin)
  app.post('/api/reset-empty', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const { keepUsers = true, companyName } = req.body || {};
      
      const preState = serverStore.getState();
      if (preState.messengerConfig) {
        dispatchBackupToMessengers(preState.messengerConfig, preState, {
          target: 'all',
          title: '🚨 پشتیبان اضطراری پیش از تخلیه و خام‌سازی دیتابیس'
        }).catch(() => {});
      }

      const emptyState = serverStore.resetToEmpty(keepUsers, companyName);
      revokeAllOtherSessions((req as any).authSessionId);
      res.json({
        success: true,
        message: 'پایگاه داده با موفقیت کاملاً تخلیه و به حالت خام (صفر) تبدیل شد.',
        version: emptyState.version,
        data: sanitizeStateForClient(emptyState),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5.2 POST /api/reset-demo - Load rich demo dataset (SystemAdmin)
  app.post('/api/reset-demo', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const defaultState = serverStore.resetToDefault();
      await ensureAllStoredUsersScryptHashedAsync();
      revokeAllOtherSessions((req as any).authSessionId);
      res.json({
        success: true,
        message: 'داده‌های نمونه و سناریوهای تستی با موفقیت در پایگاه داده بارگذاری شدند.',
        version: defaultState.version,
        data: sanitizeStateForClient(serverStore.getState()),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. POST /api/import-data - Import JSON backup onto server (SystemAdmin)
  app.post('/api/import-data', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const { jsonStr, data } = req.body;
      let parsed = data;
      if (!parsed && jsonStr) {
        parsed = JSON.parse(jsonStr);
      }
      if (!parsed || typeof parsed !== 'object') {
        return res.status(400).json({ success: false, error: 'داده‌های فایل ورودی معتبر نیستند.' });
      }

      const actualState = parsed.data || parsed;
      if (Array.isArray(actualState.users)) {
        actualState.users = await hashUserPasswordsOnServerAsync(actualState.users);
      }
      const replaced = serverStore.replaceState(actualState);
      revokeAllOtherSessions((req as any).authSessionId);
      
      res.json({
        success: true,
        message: 'فایل پشتیبان با موفقیت بر روی سرور بارگذاری و همگام گردید.',
        version: replaced.version,
        data: sanitizeStateForClient(replaced),
      });
    } catch (err: any) {
      console.error('Error importing data to server:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7. GET /api/export-data - Download database JSON from server (SystemAdmin)
  app.get('/api/export-data', requireAdmin, (req, res) => {
    try {
      const state = sanitizeStateForClient(serverStore.getState());
      const filename = `anbarmeh_server_backup_${new Date().toISOString().slice(0, 10)}.json`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'application/json');
      res.send(JSON.stringify(state, null, 2));
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // =========================================================================
  //  MESSENGER BOTS (TELEGRAM & BALE) AUTOMATED BACKUP & ALERT ENDPOINTS
  // =========================================================================

  // GET /api/messenger/config - Retrieve Masked Telegram & Bale Bot Settings (SystemAdmin)
  app.get('/api/messenger/config', requireAdmin, (req, res) => {
    try {
      const state = serverStore.getState();
      const baseConfig = state.messengerConfig || {
        telegram: { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true },
        bale: { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true },
        autoSendIntervalHours: 24,
        includeSummaryText: true,
        lastSentTelegramTimestamp: null,
        lastSentBaleTimestamp: null,
        lastTelegramStatus: null,
        lastBaleStatus: null,
      };

      const resolvedConfig = sanitizeMessengerConfigForClient({
        ...baseConfig,
        telegram: {
          ...baseConfig.telegram,
          botToken: baseConfig.telegram?.botToken || process.env.TELEGRAM_BOT_TOKEN || '',
          adminChatId: baseConfig.telegram?.adminChatId || process.env.TELEGRAM_CHAT_ID || '',
          proxyUrl: baseConfig.telegram?.proxyUrl || process.env.TELEGRAM_PROXY_URL || '',
          apiBaseUrl: baseConfig.telegram?.apiBaseUrl || process.env.TELEGRAM_API_BASE_URL || '',
          enabled: baseConfig.telegram?.enabled ?? Boolean(baseConfig.telegram?.botToken || process.env.TELEGRAM_BOT_TOKEN),
        },
        bale: {
          ...baseConfig.bale,
          botToken: baseConfig.bale?.botToken || process.env.BALE_BOT_TOKEN || '',
          adminChatId: baseConfig.bale?.adminChatId || process.env.BALE_CHAT_ID || '',
          apiBaseUrl: baseConfig.bale?.apiBaseUrl || process.env.BALE_API_BASE_URL || '',
          enabled: baseConfig.bale?.enabled ?? Boolean(baseConfig.bale?.botToken || process.env.BALE_BOT_TOKEN),
        }
      });

      res.json({ success: true, config: resolvedConfig });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/messenger/config - Save Telegram & Bale Bot Settings (SystemAdmin)
  app.post('/api/messenger/config', requireAdmin, sensitiveRateLimiter, (req, res) => {
    try {
      const newConfig = req.body || {};
      const state = serverStore.getState();
      const currentConfig = state.messengerConfig || {
        telegram: { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true },
        bale: { enabled: false, botToken: '', adminChatId: '', sendAutoBackups: true, sendAlerts: true },
        autoSendIntervalHours: 24,
        includeSummaryText: true,
      };

      const resolveTokenInput = (incomingTok: unknown, existingTok: string | undefined, clearFlag: unknown): string => {
        if (clearFlag === true) return '';
        const val = typeof incomingTok === 'string' ? incomingTok.trim() : '';
        if (val && val !== MASKED_SECRET_SENTINEL) return val;
        return existingTok || '';
      };

      const mergedConfig = {
        ...currentConfig,
        ...newConfig,
        telegram: {
          ...currentConfig.telegram,
          ...(newConfig.telegram || {}),
          botToken: resolveTokenInput(
            newConfig.telegram?.botToken,
            currentConfig.telegram?.botToken,
            newConfig.telegram?.clearBotToken
          ),
        },
        bale: {
          ...currentConfig.bale,
          ...(newConfig.bale || {}),
          botToken: resolveTokenInput(
            newConfig.bale?.botToken,
            currentConfig.bale?.botToken,
            newConfig.bale?.clearBotToken
          ),
        },
      };

      const updatedState = serverStore.updateState({ messengerConfig: mergedConfig });
      res.json({
        success: true,
        message: 'تنظیمات ربات‌های تلگرام و بله با موفقیت ذخیره گردید.',
        config: sanitizeMessengerConfigForClient(updatedState.messengerConfig),
        version: updatedState.version,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/messenger/test - Send a test verification message to Telegram or Bale (SystemAdmin)
  app.post('/api/messenger/test', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const { platform, botToken, chatId, proxyUrl, apiBaseUrl } = req.body;
      const state = serverStore.getState();
      const config = state.messengerConfig;

      const dateFa = new Date().toLocaleDateString('fa-IR');
      const timeFa = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });

      if (platform === 'telegram') {
        const suppliedToken = botToken && botToken !== MASKED_SECRET_SENTINEL ? botToken : '';
        const token = suppliedToken || config?.telegram?.botToken || process.env.TELEGRAM_BOT_TOKEN;
        const targetChatId = chatId || config?.telegram?.adminChatId || process.env.TELEGRAM_CHAT_ID;
        const targetProxy = proxyUrl !== undefined ? proxyUrl : config?.telegram?.proxyUrl;
        const targetBaseUrl = apiBaseUrl !== undefined ? apiBaseUrl : config?.telegram?.apiBaseUrl;

        if (!token || !targetChatId) {
          return res.status(400).json({ success: false, error: 'توکن ربات تلگرام یا شناسه چت ادمین تلگرام وارد نشده است.' });
        }

        const testMsg = `🤖 <b>تست اتصال ربات تلگرام سامانه انبارمه</b>\n\n✅ ارتباط ربات تلگرام با سرور مرکزی انبارمه با موفقیت برقرار است.\n📅 <b>تاریخ:</b> ${dateFa} | ⏰ <b>ساعت:</b> ${timeFa}\n🏢 <b>مجموعه:</b> ${state.companyName || 'انبار مرکزی'}\n\n📌 <i>پشتیبان‌های خودکار و هشدارهای سیستمی از این پس به این چت ارسال خواهند شد.</i>`;
        const result = await sendTelegramMessage(token, targetChatId, testMsg, {
          apiBaseUrl: targetBaseUrl,
          proxyUrl: targetProxy,
        });
        return res.json(result);
      } else if (platform === 'bale') {
        const suppliedToken = botToken && botToken !== MASKED_SECRET_SENTINEL ? botToken : '';
        const token = suppliedToken || config?.bale?.botToken || process.env.BALE_BOT_TOKEN;
        const targetChatId = chatId || config?.bale?.adminChatId || process.env.BALE_CHAT_ID;
        const targetBaseUrl = apiBaseUrl !== undefined ? apiBaseUrl : config?.bale?.apiBaseUrl;

        if (!token || !targetChatId) {
          return res.status(400).json({ success: false, error: 'توکن بازوبند بله یا شناسه چت ادمین بله وارد نشده است.' });
        }

        const testMsg = `🤖 <b>تست اتصال بازوبند پیام‌رسان بله سامانه انبارمه</b>\n\n✅ ارتباط ربات بله با سرور مرکزی انبارمه با موفقیت برقرار شد.\n📅 <b>تاریخ:</b> ${dateFa} | ⏰ <b>ساعت:</b> ${timeFa}\n🏢 <b>مجموعه:</b> ${state.companyName || 'انبار مرکزی'}\n\n📌 <i>پشتیبان‌های خودکار پایگاه داده به این حساب بله ارسال خواهند شد.</i>`;
        const result = await sendBaleMessage(token, targetChatId, testMsg, {
          apiBaseUrl: targetBaseUrl,
        });
        return res.json(result);
      } else {
        return res.status(400).json({ success: false, error: 'پلتفرم نامعتبر است (telegram یا bale).' });
      }
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/messenger/send-backup - Dispatch full backup immediately to Telegram / Bale (SystemAdmin)
  app.post('/api/messenger/send-backup', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const { target = 'all', customTitle } = req.body;
      const state = serverStore.getState();
      const config = state.messengerConfig;

      if (!config) {
        return res.status(400).json({ success: false, error: 'تنظیمات پیام‌رسان‌ها هنوز مقداردهی نشده است.' });
      }

      const results = await dispatchBackupToMessengers(config, state, {
        target,
        title: customTitle || 'پشتیبان دستی پایگاه داده انبارمه',
      });

      const nowStr = new Date().toISOString();
      const timeFa = new Date().toLocaleString('fa-IR');

      const updatedMessengerConfig = {
        ...config,
        ...(results.telegram ? {
          lastSentTelegramTimestamp: results.telegram.success ? nowStr : config.lastSentTelegramTimestamp,
          lastTelegramStatus: {
            success: results.telegram.success,
            time: timeFa,
            message: results.telegram.message,
          },
        } : {}),
        ...(results.bale ? {
          lastSentBaleTimestamp: results.bale.success ? nowStr : config.lastSentBaleTimestamp,
          lastBaleStatus: {
            success: results.bale.success,
            time: timeFa,
            message: results.bale.message,
          },
        } : {}),
      };

      const record = {
        id: `bk-msg-${Date.now()}`,
        timestamp: timeFa,
        fileName: results.fileName || `AnbarMeh_PostgreSQL_SQL_${nowStr.slice(0, 10)}.sql.gz`,
        sizeKb: results.sizeKb || 1,
        type: 'Manual' as const,
      };

      const updatedHistory = [record, ...(state.backupHistory || [])];
      serverStore.updateState({
        messengerConfig: updatedMessengerConfig,
        lastBackupTimestamp: timeFa,
        backupHistory: updatedHistory.slice(0, 100),
      });

      res.json({
        success: (results.telegram?.success ?? true) && (results.bale?.success ?? true),
        results,
      });
    } catch (err: any) {
      console.error('Error dispatching backup to messengers:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // =========================================================================
  //  TEAM CHAT & INSTANT MESSAGING REST ENDPOINTS
  // =========================================================================

  // GET /api/messages - Retrieve chat messages visible to authenticated user
  app.get('/api/messages', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const state = serverStore.getState();
      const { channelId, recipientId } = req.query;
      let msgs = state.messages || [];

      // Enforce visibility so users only view public channel messages or DMs involving themselves
      if (authUser.role !== 'SystemAdmin') {
        msgs = msgs.filter(
          (m) => !m.recipientId || m.senderId === authUser.id || m.recipientId === authUser.id
        );
      }

      if (channelId) {
        msgs = msgs.filter(m => m.channelId === channelId);
      } else if (recipientId) {
        msgs = msgs.filter(m =>
          (m.senderId === authUser.id && m.recipientId === recipientId) ||
          (m.senderId === recipientId && m.recipientId === authUser.id)
        );
      }

      res.json({
        success: true,
        messages: msgs,
        version: state.version,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/messages - Send a new chat message as authenticated sender
  app.post('/api/messages', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const { channelId, recipientId, message, attachments, replyToId } = req.body;

      if (!message) {
        return res.status(400).json({ success: false, error: 'متن پیام الزامی است.' });
      }

      const senderId = authUser.id;
      const senderName = authUser.fullName || authUser.username;
      const senderRole = authUser.role || 'Storekeeper';

      const state = serverStore.getState();
      const currentMsgs = state.messages || [];
      const currentNotifs = state.notifications || [];

      const newMsg = {
        id: `msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        senderId,
        senderName,
        senderRole,
        channelId,
        recipientId,
        message,
        attachments: attachments || [],
        replyToId,
        reactions: {},
        timestamp: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
        createdAt: new Date().toISOString(),
        isRead: false,
        readBy: [senderId],
      };

      const updatedMsgs = [...currentMsgs, newMsg];

      const newNotifs = [...currentNotifs];
      if (recipientId) {
        newNotifs.unshift({
          id: `notif-chat-${Date.now()}`,
          type: 'ChatMessage',
          title: `پیام جدید از ${senderName}`,
          message: message.length > 60 ? `${message.substring(0, 60)}...` : message,
          date: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
          isRead: false,
          linkTab: 'chat',
          targetUserId: recipientId,
          priority: 'urgent',
          senderName,
          metadata: {
            senderId,
            senderName,
            recipientId,
            channelId,
            isChatMessage: true
          }
        });
      } else if (channelId) {
        newNotifs.unshift({
          id: `notif-chat-${Date.now()}`,
          type: 'ChatMessage',
          title: `پیام در کانال #${channelId}`,
          message: `${senderName}: ${message.length > 50 ? message.substring(0, 50) + '...' : message}`,
          date: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
          isRead: false,
          linkTab: 'chat',
          targetRole: 'All',
          priority: 'normal',
          senderName,
          metadata: {
            senderId,
            senderName,
            channelId,
            isChatMessage: true
          }
        });
      }

      const updatedState = serverStore.updateState({
        messages: updatedMsgs,
        notifications: newNotifs.slice(0, 100)
      });

      res.json({
        success: true,
        message: newMsg,
        version: updatedState.version,
      });
    } catch (err: any) {
      console.error('Error in POST /api/messages:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/messages/:id/react - Toggle emoji reaction
  app.post('/api/messages/:id/react', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const { id } = req.params;
      const { emoji } = req.body;
      if (!emoji) {
        return res.status(400).json({ success: false, error: 'Emoji is required.' });
      }
      const userId = authUser.id;

      const state = serverStore.getState();
      const currentMsgs = state.messages || [];
      const msgIndex = currentMsgs.findIndex(m => m.id === id);

      if (msgIndex === -1) {
        return res.status(404).json({ success: false, error: 'پیام یافت نشد.' });
      }

      const msg = currentMsgs[msgIndex];
      if (
        authUser.role !== 'SystemAdmin' &&
        msg.recipientId &&
        msg.senderId !== userId &&
        msg.recipientId !== userId
      ) {
        return res.status(403).json({ success: false, error: 'شما مجاز به دسترسی یا واکنش به این پیام خصوصی نیستید.' });
      }

      const reactions = { ...(msg.reactions || {}) };
      const userList = reactions[emoji] || [];

      if (userList.includes(userId)) {
        reactions[emoji] = userList.filter(u => u !== userId);
        if (reactions[emoji].length === 0) {
          delete reactions[emoji];
        }
      } else {
        reactions[emoji] = [...userList, userId];
      }

      currentMsgs[msgIndex] = { ...msg, reactions };
      const updatedState = serverStore.updateState({ messages: currentMsgs });

      res.json({
        success: true,
        message: currentMsgs[msgIndex],
        version: updatedState.version,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // DELETE /api/messages/:id - Delete a message (sender or SystemAdmin only)
  app.delete('/api/messages/:id', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const { id } = req.params;
      const state = serverStore.getState();
      const existing = (state.messages || []).find((m) => m.id === id);
      if (!existing) {
        return res.status(404).json({ success: false, error: 'پیام یافت نشد.' });
      }
      if (existing.senderId !== authUser.id && authUser.role !== 'SystemAdmin') {
        return res.status(403).json({ success: false, error: 'شما مجاز به حذف پیام کاربران دیگر نیستید.' });
      }
      const updatedMsgs = (state.messages || []).filter(m => m.id !== id);
      const updatedState = serverStore.updateState({ messages: updatedMsgs });
      res.json({ success: true, version: updatedState.version });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/messages/mark-read - Mark chat messages as seen/read for authenticated user
  app.post('/api/messages/mark-read', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser;
      const { channelId, senderId, messageIds } = req.body;
      const userId = authUser.id;

      const state = serverStore.getState();
      const currentMsgs = state.messages || [];
      const currentNotifs = state.notifications || [];
      let hasChanges = false;

      const updatedMsgs = currentMsgs.map(msg => {
        const isVisibleToUser =
          authUser.role === 'SystemAdmin' || !msg.recipientId || msg.senderId === userId || msg.recipientId === userId;
        if (!isVisibleToUser) return msg;

        let shouldMark = false;

        if (messageIds && Array.isArray(messageIds)) {
          shouldMark = messageIds.includes(msg.id);
        } else if (channelId) {
          shouldMark = msg.channelId === channelId;
        } else if (senderId) {
          shouldMark = (msg.senderId === senderId && msg.recipientId === userId) ||
                       (msg.senderId === userId && msg.recipientId === senderId);
        } else {
          shouldMark = msg.recipientId === userId || (!msg.recipientId && msg.senderId !== userId);
        }

        if (shouldMark) {
          const currentReadBy = Array.isArray(msg.readBy) ? msg.readBy : [];
          const isDirectToUser = msg.recipientId === userId;

          if (!currentReadBy.includes(userId) || (isDirectToUser && !msg.isRead)) {
            hasChanges = true;
            return {
              ...msg,
              isRead: isDirectToUser ? true : msg.isRead,
              readBy: currentReadBy.includes(userId) ? currentReadBy : [...currentReadBy, userId]
            };
          }
        }
        return msg;
      });

      const updatedNotifs = currentNotifs.map(notif => {
        if (notif.type === 'ChatMessage' && !notif.isRead) {
          if (notif.targetUserId && notif.targetUserId !== userId) {
            return notif;
          }
          if (notif.targetUserId === userId) {
            hasChanges = true;
            return { ...notif, isRead: true };
          }
          if (channelId && notif.metadata?.channelId === channelId) {
            hasChanges = true;
            return { ...notif, isRead: true };
          }
          if (senderId && notif.metadata?.senderId === senderId && notif.targetUserId === userId) {
            hasChanges = true;
            return { ...notif, isRead: true };
          }
          if (!channelId && !senderId && !notif.targetUserId && notif.type === 'ChatMessage') {
            hasChanges = true;
            return { ...notif, isRead: true };
          }
        }
        return notif;
      });

      if (hasChanges) {
        const updatedState = serverStore.updateState({
          messages: updatedMsgs,
          notifications: updatedNotifs
        });
        return res.json({
          success: true,
          version: updatedState.version,
          messages: filterMessagesForUser(updatedMsgs, authUser)
        });
      }

      res.json({ success: true, version: state.version });
    } catch (err: any) {
      console.error('Error in POST /api/messages/mark-read:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });


  // =========================================================================
  //  LEGACY SQL & BACKUP ROUTES
  // =========================================================================

  // Warehouses
  app.get('/api/warehouses', requireAuth, async (req, res) => {
    try {
      const data = await db.select().from(warehouses);
      res.json(data);
    } catch {
      res.json(serverStore.getState().warehouses);
    }
  });

  app.post('/api/warehouses', requireAdmin, async (req, res) => {
    try {
      const wh = req.body;
      const current = serverStore.getState().warehouses || [];
      const updatedList = [...current.filter(w => w.id !== wh.id), wh];
      serverStore.updateState({ warehouses: updatedList });
      res.json(wh);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Items
  app.get('/api/items', requireAuth, async (req, res) => {
    try {
      const data = await db.select().from(items);
      res.json(data);
    } catch {
      res.json(serverStore.getState().items);
    }
  });

  app.post('/api/items', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser;
      if (authUser.role !== 'SystemAdmin' && authUser.canAdd !== true && authUser.canEdit !== true) {
        return res.status(403).json({ success: false, error: 'شما مجوز ثبت یا ویرایش کالا را ندارید.' });
      }
      const itemData = req.body;
      if (!itemData || typeof itemData !== 'object' || !itemData.id) {
        return res.status(400).json({ success: false, error: 'اطلاعات کالا نامعتبر است.' });
      }
      const current = serverStore.getState().items || [];
      const updatedList = [...current.filter(i => i.id !== itemData.id), itemData];
      serverStore.updateState({ items: updatedList });
      res.json(itemData);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Inventory
  app.get('/api/inventory', requireAuth, async (req, res) => {
    try {
      const data = await db.select().from(inventory);
      res.json(data);
    } catch {
      res.json(serverStore.getState().inventory);
    }
  });

  // Create & Persist Official Compressed SQL Backup File (.sql.gz) on Server Disk (SystemAdmin only)
  app.post('/api/backups/create', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const {
        backupType = 'Manual',
        includeChats = true,
        includeAttachments = false,
        dialect = 'postgresql',
      } = req.body || {};
      const normalizedType: 'Manual' | 'Auto' =
        String(backupType).toLowerCase() === 'auto' ? 'Auto' : 'Manual';
      const normalizedDialect: 'postgresql' | 'sqlite' =
        String(dialect).toLowerCase() === 'sqlite' ? 'sqlite' : 'postgresql';

      const { record, filePath, rawBytes, gzBytes, engine } = await serverStore.createOfficialBackupFileAsync(normalizedType, {
        includeChats: includeChats !== false,
        includeAttachments: includeAttachments === true,
        dialect: normalizedDialect,
      });

      res.json({
        success: true,
        engine,
        message:
          engine === 'pg_dump'
            ? 'دامپ واقعی PostgreSQL (.sql.gz) با موفقیت روی دیسک سرور ذخیره شد.'
            : 'فایل پشتیبان کامل و فشرده SQL (.sql.gz) با موفقیت روی دیسک سرور ذخیره شد.',
        backup: record,
        filePath,
        backupsDir: serverStore.getBackupsDir(),
        archiveBackupsDir: serverStore.getArchiveBackupsDir(),
        rawBytes,
        gzBytes,
      });
    } catch (err: any) {
      res.status(500).json({ error: 'خطا در ایجاد فایل بکاپ SQL', details: err.message });
    }
  });

  app.get('/api/backups', requireAdmin, async (req, res) => {
    try {
      res.json(serverStore.getState().backupHistory || []);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/backups/list', requireAdmin, (req, res) => {
    try {
      res.json({
        success: true,
        backupsDir: serverStore.getBackupsDir(),
        archiveBackupsDir: serverStore.getArchiveBackupsDir(),
        history: serverStore.getState().backupHistory || [],
        diskFiles: serverStore.listDiskBackups(),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Direct HTTP attachment download endpoint (.sql.gz by default — SystemAdmin only)
  app.get('/api/backups/download-file', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const requestedFile = req.query.fileName ? path.basename(String(req.query.fileName)) : '';
      if (requestedFile) {
        const lower = requestedFile.toLowerCase();
        const isAllowedBackupExt =
          lower.endsWith('.sql.gz') || lower.endsWith('.sql') || lower.endsWith('.json') || lower.endsWith('.gz');
        const targetPath = serverStore.resolveBackupFilePath(requestedFile);
        if (!isAllowedBackupExt || !targetPath) {
          return res.status(404).json({ success: false, error: 'فایل پشتیبان موردنظر یافت نشد یا پسوند مجاز ندارد.' });
        }
        const safeDownloadName = requestedFile.replace(/["\r\n\\]/g, '_');
        const mimeType = lower.endsWith('.sql.gz') || lower.endsWith('.gz')
          ? 'application/gzip'
          : lower.endsWith('.sql')
          ? 'application/sql; charset=utf-8'
          : 'application/json; charset=utf-8';
        res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
        res.setHeader('Content-Type', mimeType);
        return res.sendFile(targetPath);
      }

      const type: 'Manual' | 'Auto' =
        String(req.query.type || 'Manual').toLowerCase() === 'auto' ? 'Auto' : 'Manual';
      const includeChats = String(req.query.includeChats || 'true').toLowerCase() !== 'false';
      const includeAttachments = String(req.query.includeAttachments || 'false').toLowerCase() === 'true';
      const dialect: 'postgresql' | 'sqlite' =
        String(req.query.dialect || 'postgresql').toLowerCase() === 'sqlite' ? 'sqlite' : 'postgresql';

      const { record, gzBuffer, rawBytes, gzBytes } = await serverStore.createOfficialBackupFileAsync(type, {
        includeChats,
        includeAttachments,
        dialect,
      });

      const safeFileName = String(record.fileName || 'backup.sql.gz').replace(/["\r\n\\]/g, '_');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('X-Uncompressed-Bytes', String(rawBytes));
      res.setHeader('X-Compressed-Bytes', String(gzBytes));
      return res.send(gzBuffer);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Official SQL Backup Restore Endpoint (SystemAdmin)
  app.post(
    '/api/backups/restore-sql',
    requireAdmin,
    sensitiveRateLimiter,
    express.raw({
      type: ['application/octet-stream', 'application/gzip', 'application/x-gzip', 'application/sql', 'text/plain'],
      limit: '100mb',
    }),
    async (req, res) => {
      try {
        const fileName = path.basename(
          String(req.query.fileName || req.headers['x-backup-filename'] || 'backup.sql.gz')
        );
        let rawBuffer: Buffer | null = null;

        if (Buffer.isBuffer(req.body)) {
          rawBuffer = req.body;
        } else if (typeof req.body === 'string' && req.body.length > 0) {
          rawBuffer = Buffer.from(req.body, 'utf-8');
        } else if (req.body && typeof req.body === 'object' && typeof (req.body as any).contentBase64 === 'string') {
          rawBuffer = Buffer.from((req.body as any).contentBase64, 'base64');
        }

        if (!rawBuffer || rawBuffer.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'فایل پشتیبان SQL ارسال‌شده خالی است.',
          });
        }

        const restored = serverStore.restoreFromUploadedBackup(rawBuffer, fileName);
        if (!restored) {
          return res.status(400).json({
            success: false,
            error: 'ساختار فایل پشتیبان SQL (.sql.gz / .sql) معتبر نیست یا متعلق به جداول سامانه انبارمه نمی‌باشد.',
          });
        }

        await ensureAllStoredUsersScryptHashedAsync();
        revokeAllOtherSessions((req as any).authSessionId);
        const freshState = serverStore.getState();

        return res.json({
          success: true,
          format: restored.format,
          message: `پایگاه داده با موفقیت کامل از فایل SQL (${restored.format.toUpperCase()}) بازیابی و در تمامی کلاینت‌ها همگام‌سازی شد.`,
          version: freshState.version,
          counts: {
            items: freshState.items?.length || 0,
            warehouses: freshState.warehouses?.length || 0,
            projects: freshState.projects?.length || 0,
            users: freshState.users?.length || 0,
          },
          data: sanitizeStateForClient(freshState),
        });
      } catch (err: any) {
        return res.status(500).json({
          success: false,
          error: err?.message || 'خطا در پردازش و بازیابی فایل پشتیبان SQL',
        });
      }
    }
  );

  // Restore directly from a saved backup file in data/backups/ (SystemAdmin)
  app.post('/api/backups/restore-disk', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const { fileName } = req.body || {};
      if (!fileName) {
        return res.status(400).json({ success: false, error: 'نام فایل پشتیبان مشخص نشده است.' });
      }
      const restored = serverStore.restoreFromDiskBackup(String(fileName));
      if (!restored) {
        return res.status(404).json({
          success: false,
          error: 'فایل پشتیبان موردنظر در پوشه data/backups سرور یافت نشد یا ساختار معتبری ندارد.',
        });
      }
      await ensureAllStoredUsersScryptHashedAsync();
      revokeAllOtherSessions((req as any).authSessionId);
      const freshState = serverStore.getState();
      return res.json({
        success: true,
        message: `پایگاه داده با موفقیت از فایل «${fileName}» بازیابی و همگام‌سازی شد.`,
        version: freshState.version,
        data: sanitizeStateForClient(freshState),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // =========================================================================
  //  ENTERPRISE POSTGRESQL & STANDARD SQL DUMP (.sql / .sqlite) ENDPOINTS
  // =========================================================================

  // 1. Official Ultra-Compact Standard SQL Dump Export (SystemAdmin only)
  app.get('/api/backups/export-sql', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const rawDialect = String(req.query.dialect || 'postgresql').toLowerCase();
      const dialect: 'postgresql' | 'sqlite' = rawDialect === 'sqlite' ? 'sqlite' : 'postgresql';
      const compressed = String(req.query.compressed || 'true').toLowerCase() !== 'false';
      const includeChats = String(req.query.includeChats || 'true').toLowerCase() !== 'false';
      const includeAttachments = String(req.query.includeAttachments || 'false').toLowerCase() === 'true';

      const state = serverStore.getState();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);

      if (dialect === 'postgresql') {
        const artifact = await generateBestPostgresqlBackupAsync(state, {
          includeChats,
          includeAttachments,
        });
        const basePrefix =
          artifact.engine === 'pg_dump' ? 'AnbarMeh_PostgreSQL_pgdump' : 'AnbarMeh_SQL_Backup_postgresql';

        if (compressed) {
          const fileName = `${basePrefix}_${stamp}.sql.gz`;
          res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
          res.setHeader('Content-Type', 'application/gzip');
          res.setHeader('X-Uncompressed-Bytes', String(artifact.rawBytes));
          res.setHeader('X-Compressed-Bytes', String(artifact.gzBytes));
          res.setHeader('X-Backup-Engine', artifact.engine);
          return res.send(artifact.gzBuffer);
        }

        const fileName = `${basePrefix}_${stamp}.sql`;
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Content-Type', 'application/sql; charset=utf-8');
        res.setHeader('X-Backup-Engine', artifact.engine);
        return res.send(artifact.sqlBuffer);
      }

      const sqlContent = generateEnterpriseSqlDump(state, dialect, {
        includeChats,
        includeAttachments,
      });

      if (compressed) {
        const rawBuf = Buffer.from(sqlContent, 'utf-8');
        const gzBuffer = await new Promise<Buffer>((resolve, reject) => {
          zlib.gzip(rawBuf, { level: 4 }, (err, buf) => (err ? reject(err) : resolve(buf)));
        });
        const fileName = `AnbarMeh_SQL_Backup_${dialect}_${stamp}.sql.gz`;
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Content-Type', 'application/gzip');
        res.setHeader('X-Uncompressed-Bytes', String(rawBuf.length));
        res.setHeader('X-Compressed-Bytes', String(gzBuffer.length));
        return res.send(gzBuffer);
      }

      const fileName = `AnbarMeh_SQL_Backup_${dialect}_${stamp}.sql`;
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Type', 'application/sql; charset=utf-8');
      return res.send(sqlContent);
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'خطا در تولید خروجی SQL' });
    }
  });

  // 2. Direct SQLite binary database download (SystemAdmin only)
  app.get('/api/backups/download-sqlite', requireAdmin, (req, res) => {
    try {
      const dataDir = path.resolve(resolveCentralDataDir());
      const dbPath = path.resolve(sqliteEngine.getDbFilePath());
      if (!dbPath.startsWith(dataDir + path.sep) || !fs.existsSync(dbPath)) {
        return res.status(404).json({
          success: false,
          error: 'فایل پایگاه داده SQLite روی سرور یافت نشد.',
        });
      }
      const stamp = new Date().toISOString().substring(0, 10);
      res.setHeader('Content-Disposition', `attachment; filename="AnbarMeh_Central_${stamp}.sqlite"`);
      res.setHeader('Content-Type', 'application/vnd.sqlite3');
      return res.sendFile(dbPath);
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'خطا در دانلود فایل SQLite' });
    }
  });

  // 3. Database Engine Status & Diagnostics (SystemAdmin only)
  app.get('/api/database/status', requireAdmin, (req, res) => {
    try {
      const state = serverStore.getState();
      const pgDiag = postgresEngine.getDiagnostics();
      const sqliteDiag = sqliteEngine.getDiagnostics(state);

      let missingPgBinaries: string[] = [];
      let pgBinDirChecked: string | null = null;
      try {
        const supStatePath = path.join(resolveCentralDataDir(), 'supervisor_state.json');
        if (fs.existsSync(supStatePath)) {
          const parsed = JSON.parse(fs.readFileSync(supStatePath, 'utf-8').replace(/^\uFEFF/, ''));
          if (Array.isArray(parsed?.missingPgBinaries) && parsed.missingPgBinaries.length > 0) {
            missingPgBinaries = parsed.missingPgBinaries.map(String);
          }
          if (parsed?.pgBinDir) pgBinDirChecked = String(parsed.pgBinDir);
        }
        // Also verify bundled directory directly if supervisor state didn't report yet
        if (missingPgBinaries.length === 0 && process.platform === 'win32') {
          const installRoot = process.env.ANBARMEH_INSTALL_DIR || path.dirname(process.execPath);
          const candidateBin = path.join(installRoot, 'resources', 'pgsql', 'bin');
          if (fs.existsSync(candidateBin)) {
            pgBinDirChecked = candidateBin;
            const reqTools = ['postgres.exe', 'initdb.exe', 'pg_ctl.exe', 'psql.exe', 'pg_dump.exe'];
            missingPgBinaries = reqTools.filter((exe) => !fs.existsSync(path.join(candidateBin, exe)));
          }
        }
      } catch {}

      return res.json({
        success: true,
        primaryEngine: pgDiag.active ? 'postgresql' : 'sqlite',
        primaryEngineLabel: pgDiag.active
          ? `PostgreSQL Enterprise (${pgDiag.serverVersion || 'Active'})`
          : sqliteDiag.engineName,
        postgresql: {
          ...pgDiag,
          pgBinDir: pgBinDirChecked,
          missingBinaries: missingPgBinaries,
        },
        sqlite: sqliteDiag,
        backupsDir: serverStore.getBackupsDir(),
        archiveBackupsDir: serverStore.getArchiveBackupsDir(),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'خطا در خواندن وضعیت پایگاه داده' });
    }
  });

  // 4. Test PostgreSQL Connectivity (SystemAdmin only)
  app.post('/api/database/test-postgres', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const { host, port, database, user, password, ssl, connectionString } = req.body || {};
      const result = await postgresEngine.testConnection({
        host: typeof host === 'string' ? host : undefined,
        port: port !== undefined ? Number(port) : undefined,
        database: typeof database === 'string' ? database : undefined,
        user: typeof user === 'string' ? user : undefined,
        password: typeof password === 'string' ? password : undefined,
        ssl: Boolean(ssl),
        connectionString: typeof connectionString === 'string' ? connectionString : undefined,
      });
      return res.status(result.success ? 200 : 400).json(result);
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'خطا در تست اتصال PostgreSQL' });
    }
  });

  // 5. Save & Activate PostgreSQL Configuration (SystemAdmin only)
  app.post('/api/database/configure-postgres', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const { enabled, host, port, database, user, password, ssl, migrateNow } = req.body || {};
      const resCfg = await postgresEngine.saveAndActivateConfig({
        enabled: enabled !== false,
        host: typeof host === 'string' ? host : undefined,
        port: port !== undefined ? Number(port) : undefined,
        database: typeof database === 'string' ? database : undefined,
        user: typeof user === 'string' ? user : undefined,
        password: typeof password === 'string' ? password : undefined,
        ssl: Boolean(ssl),
      });

      if (!resCfg.success) {
        return res.status(400).json(resCfg);
      }

      let migration: { success: boolean; tablesMigrated: number; totalRows: number; message: string } | null = null;
      if (resCfg.connected && migrateNow !== false) {
        migration = await postgresEngine.migrateFullState(serverStore.getState());
      }

      return res.json({
        ...resCfg,
        migration,
        message: migration?.success ? `${resCfg.message} — ${migration.message}` : resCfg.message,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'خطا در ذخیره تنظیمات PostgreSQL' });
    }
  });

  // 6. One-Click Full ACID Migration to Active PostgreSQL (SystemAdmin only)
  app.post('/api/database/migrate-to-postgres', requireAdmin, sensitiveRateLimiter, async (req, res) => {
    try {
      const result = await postgresEngine.migrateFullState(serverStore.getState());
      return res.status(result.success ? 200 : 400).json(result);
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'خطا در انتقال داده‌ها به PostgreSQL' });
    }
  });

  // Serve Installer Scripts Download (SystemAdmin only)
  app.get('/api/installer/script', requireAdmin, (req, res) => {
    const batDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
    const batPath = path.join(batDir, 'setup.bat');
    if (fs.existsSync(batPath)) {
      res.download(batPath, 'AnbarMeh_Installer.bat');
    } else {
      res.status(404).send('Installer file not found');
    }
  });

  // =========================================================================
  //  24/7 AUTOMATIC SERVER DISK & MESSENGER BACKUP SCHEDULER (Linux & Windows)
  // =========================================================================
  let lastServerDiskAutoBackupMs = Date.now();
  const AUTO_CHECK_INTERVAL_MS = 5 * 60 * 1000; // Check every 5 minutes
  setInterval(async () => {
    try {
      const state = serverStore.getState();
      const now = Date.now();

      // 1. Server-side Scheduled Local Disk Auto-Backup (runs even if all browser/Tauri windows are closed)
      const autoHours = Number(state.autoBackupIntervalHours || 0);
      if (autoHours > 0) {
        const autoIntervalMs = autoHours * 60 * 60 * 1000;
        if (now - lastServerDiskAutoBackupMs >= autoIntervalMs) {
          lastServerDiskAutoBackupMs = now;
          const { record, filePath } = await serverStore.createOfficialBackupFileAsync('Auto');
          console.log(`[AutoBackup-Disk] Created scheduled ${autoHours}h disk backup: ${record.fileName} at ${filePath}`);
        }
      }

      // 2. Messenger Offsite Auto-Backup (Telegram & Bale)
      const config = state.messengerConfig;
      if (!config) return;

      const isTelegramEnabled = config.telegram?.enabled && config.telegram?.sendAutoBackups && config.telegram?.botToken && config.telegram?.adminChatId;
      const isBaleEnabled = config.bale?.enabled && config.bale?.sendAutoBackups && config.bale?.botToken && config.bale?.adminChatId;

      if (!isTelegramEnabled && !isBaleEnabled) return;

      const intervalHours = config.autoSendIntervalHours || 24;
      const intervalMs = intervalHours * 60 * 60 * 1000;

      let shouldSendTelegram = false;
      let shouldSendBale = false;

      if (isTelegramEnabled) {
        const lastSent = config.lastSentTelegramTimestamp ? new Date(config.lastSentTelegramTimestamp).getTime() : 0;
        if (now - lastSent >= intervalMs) {
          shouldSendTelegram = true;
        }
      }

      if (isBaleEnabled) {
        const lastSent = config.lastSentBaleTimestamp ? new Date(config.lastSentBaleTimestamp).getTime() : 0;
        if (now - lastSent >= intervalMs) {
          shouldSendBale = true;
        }
      }

      if (shouldSendTelegram || shouldSendBale) {
        console.log(`[AutoBackup] Initiating automated messenger backup dispatch (Telegram: ${shouldSendTelegram}, Bale: ${shouldSendBale})...`);
        const target = shouldSendTelegram && shouldSendBale ? 'all' : shouldSendTelegram ? 'telegram' : 'bale';
        
        const results = await dispatchBackupToMessengers(config, state, {
          target,
          title: `پشتیبان خودکار دوره‌ای سامانه انبارمه (${intervalHours} ساعته)`,
        });

        const timeFa = new Date().toLocaleString('fa-IR');
        const nowIso = new Date().toISOString();

        const updatedMessengerConfig = {
          ...config,
          ...(results.telegram ? {
            lastSentTelegramTimestamp: results.telegram.success ? nowIso : config.lastSentTelegramTimestamp,
            lastTelegramStatus: {
              success: results.telegram.success,
              time: timeFa,
              message: results.telegram.message,
            },
          } : {}),
          ...(results.bale ? {
            lastSentBaleTimestamp: results.bale.success ? nowIso : config.lastSentBaleTimestamp,
            lastBaleStatus: {
              success: results.bale.success,
              time: timeFa,
              message: results.bale.message,
            },
          } : {}),
        };

        serverStore.updateState({
          messengerConfig: updatedMessengerConfig,
          lastBackupTimestamp: timeFa,
        });
        console.log(`[AutoBackup] Completed messenger backup dispatch.`);
      }
    } catch (schedulerErr) {
      console.error('[AutoBackup] Error in automated backup loop:', schedulerErr);
    }
  }, AUTO_CHECK_INTERVAL_MS);

  // Mount Static Assets or Vite Middleware
  // Auto-detect production mode: check if running bundled file, NODE_ENV=production, dist/index.html on disk, or embedded bundle in RAM
  const isBundled = typeof __filename !== 'undefined' && __filename.endsWith('.cjs');
  const scriptDir = typeof __filename !== 'undefined' ? path.dirname(__filename) : SERVER_ROOT_DIR;
  const possibleDistDirs = [
    path.resolve(SERVER_ROOT_DIR, 'dist'),
    path.resolve(scriptDir),
    path.resolve(scriptDir, 'dist'),
    path.resolve(scriptDir, '..', 'dist'),
    path.resolve(scriptDir, '..', '..', '..', 'dist'),
    path.resolve(scriptDir, '..', '..', '..', '..', 'dist'),
    path.resolve(NODE_CONFIG_DIR, '..', 'dist'),
  ];
  const activeDistPath = possibleDistDirs.find(d => fs.existsSync(path.join(d, 'index.html'))) || possibleDistDirs[0];
  const hasStaticDist = fs.existsSync(path.join(activeDistPath, 'index.html'));
  const embeddedStaticMap: Record<string, { mime: string; gz: string; size: number }> | undefined =
    (global as any).__ANBARMEH_EMBEDDED_STATIC__;
  const hasEmbeddedStatic = Boolean(embeddedStaticMap && embeddedStaticMap['/index.html']);
  const isExplicitProduction = process.env.NODE_ENV === 'production';
  const shouldServeStatic = isExplicitProduction || isBundled || hasStaticDist || hasEmbeddedStatic;

  const serveEmbeddedAsset = (req: express.Request, res: express.Response, assetKey: string): boolean => {
    if (!embeddedStaticMap || !embeddedStaticMap[assetKey]) return false;
    const entry = embeddedStaticMap[assetKey];
    res.setHeader('Content-Type', entry.mime);
    if (assetKey.startsWith('/assets/')) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Cache-Control', 'no-cache');
    }
    const gzBuffer = Buffer.from(entry.gz, 'base64');
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      res.send(gzBuffer);
    } else {
      res.send(zlib.gunzipSync(gzBuffer));
    }
    return true;
  };

  if (shouldServeStatic && (hasStaticDist || hasEmbeddedStatic)) {
    if (hasStaticDist) {
      console.log(`[Production] Serving static files from disk: ${activeDistPath}`);
      app.use(express.static(activeDistPath, { maxAge: '1d', index: 'index.html' }));
    }
    if (hasEmbeddedStatic) {
      console.log(`[Production] Embedded Web UI active in memory (${Object.keys(embeddedStaticMap!).length} files ready for LAN clients)`);
      app.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        if (req.path.startsWith('/api/')) return next();
        const lookupKey = req.path === '/' ? '/index.html' : req.path;
        if (serveEmbeddedAsset(req, res, lookupKey)) return;
        next();
      });
    }
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      const indexPath = path.join(activeDistPath, 'index.html');
      if (fs.existsSync(indexPath)) {
        return res.sendFile(indexPath);
      }
      if (serveEmbeddedAsset(req, res, '/index.html')) {
        return;
      }
      res.status(404).send('Application build not found. Please run: npm run build');
    });
  } else if (!isBundled && !isExplicitProduction) {
    // Development mode with Vite middleware (loaded dynamically so bundled server.cjs never requires vite)
    try {
      console.log(`[Development] Initializing Vite middleware...`);
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (viteError) {
      console.warn('[Server] Vite middleware initialization bypassed. Serving fallback:', viteError);
      if (hasStaticDist) {
        app.use(express.static(activeDistPath));
        app.get('*', (req, res) => res.sendFile(path.join(activeDistPath, 'index.html')));
      }
    }
  } else {
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      if (serveEmbeddedAsset(req, res, '/index.html')) return;
      res.status(200).send('AnbarMeh Central SQL Server is active.');
    });
  }

  // Global Express Error Handler (never leak internal error details in production)
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error('[Server Error Handler]:', err);
    if (res.headersSent) return next(err);
    res.status(500).json({
      success: false,
      error: 'Internal Server Error',
      message: isProductionAssetMode ? 'خطای داخلی سرور رخ داد.' : (err?.message || 'Unknown error')
    });
  });

  const serverInstance = app.listen(PORT, '0.0.0.0', () => {
    boundPortServers.set(PORT, serverInstance);
    activeCustomPort = PORT;
    activeListeningPort = PORT;
    console.log(`=======================================================`);
    console.log(` AnbarMeh Enterprise Central Server is LIVE!`);
    console.log(` Running EXCLUSIVELY on port: ${PORT}`);
    console.log(`   - Local:    http://127.0.0.1:${PORT}`);
    console.log(`   - Network:  http://0.0.0.0:${PORT}`);
    console.log(` Storage Path: ${serverStore.getStorageInfo().filePath}`);
    console.log(` Storage Size: ${serverStore.getStorageInfo().sizeKb} KB`);
    console.log(` Multi-client Real-Time Sync: ENABLED`);
    console.log(`=======================================================`);
  });

  // Keep HTTP & SSE sockets warm for 500+ concurrent LAN/Browser clients without 5-min requestTimeout drops
  serverInstance.keepAliveTimeout = 65000;
  serverInstance.headersTimeout = 66000;
  serverInstance.requestTimeout = 0;
  serverInstance.maxRequestsPerSocket = 0;

  let isShuttingDown = false;
  async function handleGracefulShutdown(signal: string) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[Server] Received ${signal}. Executing pre-update emergency backup...`);
    try {
      const state = serverStore.getState();
      serverStore.createSnapshotBackup('pre_shutdown');
      const config = state.messengerConfig || DEFAULT_MESSENGER_CONFIG;
      const tgToken = config.telegram?.botToken || process.env.TELEGRAM_BOT_TOKEN;
      const baleToken = config.bale?.botToken || process.env.BALE_BOT_TOKEN;
      if (tgToken || baleToken) {
        console.log('[Server] Dispatching pre-update backup to messenger bots...');
        await Promise.race([
          dispatchBackupToMessengers(config, state, {
            target: 'all',
            title: `🚨 پشتیبان خودکار پیش از ری‌استارت/آپدیت سرور (${new Date().toLocaleTimeString('fa-IR')})`
          }),
          new Promise(resolve => setTimeout(resolve, 8000))
        ]);
        console.log('[Server] Pre-update messenger backup dispatch finished.');
      }
    } catch (err) {
      console.error('[Server] Error during pre-update backup dispatch:', err);
    } finally {
      for (const [, srv] of boundPortServers.entries()) {
        try {
          srv.close();
          (srv as any).closeAllConnections?.();
        } catch {}
      }
      try {
        await postgresEngine.disconnect();
      } catch {}
      process.exit(0);
    }
  }

  process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));
  process.on('SIGHUP', () => handleGracefulShutdown('SIGHUP'));

  serverInstance.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[CRITICAL] Configured port ${PORT} is already in use by another process!`);
      process.exit(1);
    } else {
      console.error('[Server Fatal Error]:', err);
      process.exit(1);
    }
  });
}

startServer().catch((err) => {
  console.error('[FATAL STARTUP ERROR]:', err);
  try {
    fs.writeFileSync(path.join(process.cwd(), 'startup_error.log'), String(err?.stack || err), 'utf-8');
  } catch (_) {}
  process.exit(1);
});
