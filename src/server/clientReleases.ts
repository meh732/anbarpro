import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { compareSemver } from './githubUpdater.ts';

export type ClientReleasePlatform = 'electron-client' | 'tauri-client' | 'desktop-client';

export interface ClientReleaseItem {
  fileName: string;
  version: string;
  platform: ClientReleasePlatform;
  sizeBytes: number;
  sizeLabel: string;
  modifiedAt: string;
  sha256: string;
  downloadUrl: string;
}

const checksumCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>();

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Resolves the primary `client-releases` folder (inside centralDataDir) plus optional
 * `<installDir>/client-releases` beside the server executable, ensuring the primary folder exists.
 */
export function resolveClientReleasesDirs(centralDataDir: string): {
  primaryDir: string;
  scanDirs: string[];
} {
  const primaryDir = path.resolve(centralDataDir, 'client-releases');
  try {
    if (!fs.existsSync(primaryDir)) {
      fs.mkdirSync(primaryDir, { recursive: true });
    }
    const readmePath = path.join(primaryDir, 'README.txt');
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(
        readmePath,
        [
          'AnbarMeh Enterprise - Local Client Releases Folder',
          '==================================================',
          '',
          'Place built Windows client installers (.exe or .msi) in this folder:',
          '  - Electron Client: AnbarMeh Enterprise Client Setup 1.0.1.exe',
          '  - Tauri Client:    AnbarMeh Enterprise_1.0.1_x64-setup.exe',
          '',
          'Connected Electron & Tauri clients automatically compare their installed version',
          'against the latest matching file here and offer a 1-click download & update.',
          '',
        ].join('\r\n'),
        'utf-8'
      );
    }
  } catch {}

  const scanDirs = [primaryDir];
  try {
    const exeDir = path.dirname(process.execPath);
    const exeBase = path.basename(process.execPath).toLowerCase();
    if (exeBase !== 'node' && exeBase !== 'node.exe') {
      const siblingDir = path.resolve(exeDir, 'client-releases');
      if (siblingDir !== primaryDir && fs.existsSync(siblingDir)) {
        scanDirs.push(siblingDir);
      }
    }
  } catch {}

  return { primaryDir, scanDirs };
}

function classifyReleaseFile(fileName: string): ClientReleasePlatform | null {
  const lower = fileName.toLowerCase();
  if (!/\.(exe|msi)$/i.test(lower)) return null;
  // Ignore Server installer files so clients never accidentally download the full server package
  if (lower.includes('server')) return null;
  if (lower.includes('tauri') || lower.includes('_x64-setup') || lower.includes('_x64_en-us')) {
    return 'tauri-client';
  }
  if (lower.includes('electron') || lower.includes('client')) {
    return 'electron-client';
  }
  return 'desktop-client';
}

function extractVersionFromFileName(fileName: string): string | null {
  const match = fileName.match(/(?:^|[\s._\-v])(\d+\.\d+\.\d+)(?=$|[\s._\-])/i);
  return match ? match[1] : null;
}

function computeFileSha256Cached(fullPath: string, stat: fs.Stats): string {
  const cached = checksumCache.get(fullPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.sha256;
  }
  try {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(fullPath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    try {
      let bytesRead = 0;
      do {
        bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
        if (bytesRead > 0) hash.update(buf.subarray(0, bytesRead));
      } while (bytesRead > 0);
    } finally {
      fs.closeSync(fd);
    }
    const digest = hash.digest('hex');
    checksumCache.set(fullPath, { mtimeMs: stat.mtimeMs, size: stat.size, sha256: digest });
    return digest;
  } catch {
    return '';
  }
}

export function listClientReleases(centralDataDir: string): {
  primaryDir: string;
  scanDirs: string[];
  releases: ClientReleaseItem[];
} {
  const { primaryDir, scanDirs } = resolveClientReleasesDirs(centralDataDir);
  const seenNames = new Set<string>();
  const releases: ClientReleaseItem[] = [];

  for (const dir of scanDirs) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fileName = entry.name;
      if (seenNames.has(fileName.toLowerCase())) continue;

      const platform = classifyReleaseFile(fileName);
      if (!platform) continue;

      const version = extractVersionFromFileName(fileName);
      if (!version) continue;

      const fullPath = path.join(dir, fileName);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size < 100 * 1024) continue;

      seenNames.add(fileName.toLowerCase());
      releases.push({
        fileName,
        version,
        platform,
        sizeBytes: stat.size,
        sizeLabel: formatSize(stat.size),
        modifiedAt: stat.mtime.toISOString(),
        sha256: computeFileSha256Cached(fullPath, stat),
        downloadUrl: `/api/client-releases/download/${encodeURIComponent(fileName)}`,
      });
    }
  }

  releases.sort((a, b) => {
    const cmp = compareSemver(b.version, a.version);
    if (cmp !== 0) return cmp;
    return new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime();
  });

  return { primaryDir, scanDirs, releases };
}

export function findLatestClientRelease(
  centralDataDir: string,
  runtimeHint?: string,
  currentVersion?: string
): {
  latest: ClientReleaseItem | null;
  updateAvailable: boolean;
  currentVersion: string;
} {
  const { releases } = listClientReleases(centralDataDir);
  const normalizedRuntime = String(runtimeHint || '').toLowerCase();
  const preferredPlatform: ClientReleasePlatform | null =
    normalizedRuntime === 'tauri'
      ? 'tauri-client'
      : normalizedRuntime === 'electron'
      ? 'electron-client'
      : null;

  let candidate: ClientReleaseItem | null = null;
  if (preferredPlatform) {
    candidate =
      releases.find((r) => r.platform === preferredPlatform) ||
      releases.find((r) => r.platform === 'desktop-client') ||
      null;
  } else {
    candidate = releases[0] || null;
  }

  const cleanCurrent = String(currentVersion || '').trim() || '0.0.0';
  const updateAvailable = Boolean(candidate && compareSemver(candidate.version, cleanCurrent) > 0);

  return {
    latest: candidate,
    updateAvailable,
    currentVersion: cleanCurrent,
  };
}

/**
 * Safely resolves an installer file by basename strictly inside approved `client-releases` folders.
 */
export function resolveSafeClientReleaseFile(
  centralDataDir: string,
  rawFileName: string
): { filePath: string; fileName: string; sizeBytes: number } | null {
  const decoded = (() => {
    try {
      return decodeURIComponent(String(rawFileName || ''));
    } catch {
      return '';
    }
  })();

  const baseName = path.basename(decoded);
  if (
    !baseName ||
    baseName !== decoded ||
    baseName.includes('..') ||
    baseName.includes('/') ||
    baseName.includes('\\') ||
    !classifyReleaseFile(baseName)
  ) {
    return null;
  }

  const { scanDirs } = resolveClientReleasesDirs(centralDataDir);
  for (const dir of scanDirs) {
    const resolvedDir = path.resolve(dir);
    const candidatePath = path.resolve(resolvedDir, baseName);
    if (!candidatePath.startsWith(resolvedDir + path.sep)) continue;
    try {
      if (fs.existsSync(candidatePath)) {
        const stat = fs.statSync(candidatePath);
        if (stat.isFile() && stat.size >= 100 * 1024) {
          return { filePath: candidatePath, fileName: baseName, sizeBytes: stat.size };
        }
      }
    } catch {}
  }
  return null;
}
