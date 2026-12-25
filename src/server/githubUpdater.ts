import fs from 'fs';
import path from 'path';
import https from 'https';
import zlib from 'zlib';
import { execFile } from 'child_process';
import { resolveCentralDataDir } from './dataDirResolver.ts';

const GITHUB_REPO_REGEX = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const GITHUB_BRANCH_REGEX = /^[A-Za-z0-9._\/-]{1,100}$/;

const ALLOWED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
  'raw.githubusercontent.com',
]);

export type GitHubUpdateStrategy = 'hot_bundle' | 'windows_installer' | 'source_branch';

export interface GitHubReleaseAssetSummary {
  id: number;
  name: string;
  size: number;
  sizeFormatted: string;
  strategy: 'hot_bundle' | 'windows_installer' | 'other';
  contentType: string;
  downloadUrl: string;
}

export interface GitHubReleaseSummary {
  tagName: string;
  version: string;
  name: string;
  body: string;
  publishedAt: string;
  htmlUrl: string;
  prerelease: boolean;
  hotBundleAsset: GitHubReleaseAssetSummary | null;
  windowsInstallerAsset: GitHubReleaseAssetSummary | null;
  recommendedStrategy: 'hot_bundle' | 'windows_installer' | null;
}

export interface GitHubBranchCommitSummary {
  branch: string;
  sha: string;
  shortSha: string;
  message: string;
  authorName: string;
  committedAt: string;
  htmlUrl: string;
  hasNewCommit: boolean;
}

export interface GitHubUpdateHistoryRecord {
  updatedAt: string;
  fromVersion: string;
  toVersion: string;
  tagName: string;
  strategy: GitHubUpdateStrategy | 'rollback';
  repo: string;
  branch?: string;
  commitSha?: string | null;
  backupFile?: string | null;
}

function getUpdatesBaseDir(): string {
  const base = path.resolve(resolveCentralDataDir(), 'updates');
  if (!fs.existsSync(base)) {
    fs.mkdirSync(base, { recursive: true });
  }
  return base;
}

function getInstallersBaseDir(): string {
  const dir = path.resolve(getUpdatesBaseDir(), 'installers');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function confinePath(baseDir: string, fileName: string): string {
  const safeName = path.basename(fileName).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('نام فایل نامعتبر است.');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, safeName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('مسیر فایل خارج از پوشه مجاز آپدیت است.');
  }
  return resolvedTarget;
}

export function validateGitHubRepoSlug(rawRepo: unknown): string | null {
  if (typeof rawRepo !== 'string') return null;
  let cleaned = rawRepo.trim();
  const urlMatch = cleaned.match(/^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git|\/.*)?$/i);
  if (urlMatch && urlMatch[1]) {
    cleaned = urlMatch[1];
  }
  if (!GITHUB_REPO_REGEX.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function validateGitHubBranch(rawBranch: unknown): string {
  if (typeof rawBranch !== 'string' || !rawBranch.trim()) return 'main';
  const cleaned = rawBranch.trim();
  if (!GITHUB_BRANCH_REGEX.test(cleaned) || cleaned.includes('..') || cleaned.startsWith('/') || cleaned.endsWith('/')) {
    throw new Error('نام برنچ گیت‌هاب معتبر نیست (مثال صحیح: main یا master).');
  }
  return cleaned;
}

export function readCurrentPackageVersion(): string {
  const embeddedVer = (globalThis as any).__ANBARMEH_APP_VERSION__;
  if (typeof embeddedVer === 'string' && embeddedVer.trim()) {
    return embeddedVer.trim();
  }
  const baseDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
  const candidates = [
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(baseDir, '..', 'package.json'),
    path.resolve(baseDir, '..', '..', 'package.json'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
        if (parsed?.version && typeof parsed.version === 'string') {
          return parsed.version.trim();
        }
      }
    } catch {}
  }
  return '1.0.0';
}

export function normalizeSemver(raw: string): string {
  return String(raw || '').trim().replace(/^v/i, '').split('-')[0].trim();
}

export function compareSemver(a: string, b: string): number {
  const pa = normalizeSemver(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = normalizeSemver(b).split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function assertAllowedGitHubUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('آدرس گیت‌هاب معتبر نیست.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('فقط اتصال امن HTTPS به گیت‌هاب مجاز است.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_GITHUB_HOSTS.has(host)) {
    throw new Error(`دامنه مقصد (${host}) در لیست دامنه‌های رسمی گیت‌هاب نیست.`);
  }
  return parsed;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function resolveEffectiveToken(oneTimeToken?: string): string {
  if (typeof oneTimeToken === 'string' && oneTimeToken.trim()) {
    return oneTimeToken.trim();
  }
  return (process.env.GITHUB_UPDATE_TOKEN || '').trim();
}

function githubApiGetJson<T = any>(url: string, token?: string, redirectsLeft = 4): Promise<T> {
  const target = assertAllowedGitHubUrl(url);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      'User-Agent': 'AnbarMeh-Enterprise-Updater/1.0',
      Accept: 'application/vnd.github+json',
    };
    if (token && target.hostname.toLowerCase() === 'api.github.com') {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = https.get(target.toString(), { headers, timeout: 15000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('تعداد ریدایرکت‌های گیت‌هاب بیش از حد است.'));
        const nextUrl = new URL(res.headers.location, target.toString()).toString();
        return resolve(githubApiGetJson<T>(nextUrl, token, redirectsLeft - 1));
      }

      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf-8');
        if (res.statusCode === 404) {
          return reject(new Error('مخزن، برنچ یا Release موردنظر در گیت‌هاب یافت نشد (یا مخزن Private است و نیاز به Token دارد).'));
        }
        if (res.statusCode === 401 || res.statusCode === 403) {
          return reject(new Error('دسترسی گیت‌هاب رد شد یا محدودیت Rate-Limit فعال شده است. در صورت Private بودن مخزن، GitHub Token معتبر وارد کنید.'));
        }
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`پاسخ ناموفق گیت‌هاب (کد وضعیت: ${res.statusCode || 'نامشخص'}).`));
        }
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error('ساختار پاسخ JSON گیت‌هاب نامعتبر است.'));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('زمان اتصال به گیت‌هاب به پایان رسید.'));
    });
    req.on('error', (err) => reject(err));
  });
}

function downloadGitHubAssetToFile(
  assetUrl: string,
  destPath: string,
  token?: string,
  redirectsLeft = 6,
  acceptHeader = 'application/octet-stream'
): Promise<number> {
  const target = assertAllowedGitHubUrl(assetUrl);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      'User-Agent': 'AnbarMeh-Enterprise-Updater/1.0',
      Accept: acceptHeader,
    };
    if (token && target.hostname.toLowerCase() === 'api.github.com') {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = https.get(target.toString(), { headers, timeout: 180000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('تعداد ریدایرکت‌های دانلود گیت‌هاب بیش از حد است.'));
        const nextUrl = new URL(res.headers.location, target.toString()).toString();
        return resolve(downloadGitHubAssetToFile(nextUrl, destPath, token, redirectsLeft - 1, acceptHeader));
      }

      if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`خطا در دانلود فایل از گیت‌هاب (کد ${res.statusCode || 'نامشخص'}).`));
      }

      let bytes = 0;
      const maxBytes = 450 * 1024 * 1024;
      const out = fs.createWriteStream(destPath);

      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          req.destroy(new Error('حجم فایل دانلودی از سقف مجاز (450 MB) بیشتر است.'));
        }
      });

      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(bytes)));
      out.on('error', (err) => {
        try { fs.unlinkSync(destPath); } catch {}
        reject(err);
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('زمان دانلود فایل از گیت‌هاب به پایان رسید.'));
    });
    req.on('error', (err) => {
      try { fs.unlinkSync(destPath); } catch {}
      reject(err);
    });
  });
}

function classifyReleaseAssets(rawAssets: any[]): {
  hotBundleAsset: GitHubReleaseAssetSummary | null;
  windowsInstallerAsset: GitHubReleaseAssetSummary | null;
} {
  let hotBundleAsset: GitHubReleaseAssetSummary | null = null;
  let windowsInstallerAsset: GitHubReleaseAssetSummary | null = null;

  for (const a of Array.isArray(rawAssets) ? rawAssets : []) {
    const name = String(a?.name || '');
    const lower = name.toLowerCase();
    const downloadUrl = String(a?.url || a?.browser_download_url || '');
    if (!downloadUrl) continue;

    const base: GitHubReleaseAssetSummary = {
      id: Number(a?.id || 0),
      name,
      size: Number(a?.size || 0),
      sizeFormatted: formatBytes(Number(a?.size || 0)),
      strategy: 'other',
      contentType: String(a?.content_type || 'application/octet-stream'),
      downloadUrl,
    };

    if (lower === 'server.cjs' || lower === 'server.cjs.gz' || lower === 'anbarmeh-server.cjs' || lower === 'anbarmeh-server.cjs.gz') {
      base.strategy = 'hot_bundle';
      if (!hotBundleAsset || lower === 'server.cjs.gz') {
        hotBundleAsset = base;
      }
    } else if (
      lower.endsWith('.exe') &&
      !lower.includes('client') &&
      (lower.includes('server') || lower.includes('setup') || lower.includes('anbarmeh'))
    ) {
      base.strategy = 'windows_installer';
      if (!windowsInstallerAsset || lower.includes('server')) {
        windowsInstallerAsset = base;
      }
    }
  }

  return { hotBundleAsset, windowsInstallerAsset };
}

function runFixedShellCommand(
  cmdArgs: string[],
  cwd: string,
  timeoutMs = 300000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const executable = process.platform === 'win32' ? 'cmd.exe' : 'npm';
    const finalArgs = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', ...cmdArgs] : cmdArgs;
    execFile(
      executable,
      finalArgs,
      {
        cwd,
        env: { ...process.env },
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      }
    );
  });
}

export async function canBuildSourceLocally(): Promise<boolean> {
  try {
    const res = await runFixedShellCommand(['--version'], resolveCentralDataDir(), 4500);
    return res.ok && res.stdout.trim().length > 0;
  } catch {
    return false;
  }
}

export async function fetchLatestGitHubRelease(
  rawRepo: string,
  oneTimeToken?: string,
  rawBranch?: string,
  installedCommitSha?: string | null
): Promise<{
  repo: string;
  branch: string;
  currentVersion: string;
  installedCommitSha: string | null;
  canBuildFromSource: boolean;
  latestRelease: GitHubReleaseSummary | null;
  latestCommit: GitHubBranchCommitSummary | null;
  hasUpdate: boolean;
}> {
  const repo = validateGitHubRepoSlug(rawRepo);
  if (!repo) {
    throw new Error('فرمت مخزن گیت‌هاب معتبر نیست. مثال صحیح: username/anbarmeh-erp');
  }
  const branch = validateGitHubBranch(rawBranch);
  const token = resolveEffectiveToken(oneTimeToken);
  const currentVersion = readCurrentPackageVersion();

  const [releasesRes, commitRes, sourceBuildReady] = await Promise.allSettled([
    githubApiGetJson<any[]>(`https://api.github.com/repos/${repo}/releases?per_page=5`, token),
    githubApiGetJson<any>(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`, token),
    canBuildSourceLocally(),
  ]);

  let latestRelease: GitHubReleaseSummary | null = null;
  if (releasesRes.status === 'fulfilled' && Array.isArray(releasesRes.value) && releasesRes.value.length > 0) {
    const list = releasesRes.value;
    // Pick the most recently published release (supports both tagged v* releases and rolling live-latest)
    const sorted = [...list].sort((a, b) => {
      const ta = new Date(a?.published_at || a?.created_at || 0).getTime();
      const tb = new Date(b?.published_at || b?.created_at || 0).getTime();
      return tb - ta;
    });
    const r = sorted[0];
    const tagName = String(r?.tag_name || '0.0.0');
    const cleanVer = tagName === 'live-latest' ? String(r?.name || 'live-latest') : (normalizeSemver(tagName) || tagName);
    const { hotBundleAsset, windowsInstallerAsset } = classifyReleaseAssets(r?.assets || []);
    latestRelease = {
      tagName,
      version: cleanVer,
      name: String(r?.name || tagName),
      body: String(r?.body || '').slice(0, 4000),
      publishedAt: String(r?.published_at || ''),
      htmlUrl: String(r?.html_url || `https://github.com/${repo}/releases`),
      prerelease: Boolean(r?.prerelease),
      hotBundleAsset,
      windowsInstallerAsset,
      recommendedStrategy: hotBundleAsset ? 'hot_bundle' : windowsInstallerAsset ? 'windows_installer' : null,
    };
  }

  let latestCommit: GitHubBranchCommitSummary | null = null;
  if (commitRes.status === 'fulfilled' && commitRes.value?.sha) {
    const c = commitRes.value;
    const sha = String(c.sha);
    latestCommit = {
      branch,
      sha,
      shortSha: sha.slice(0, 7),
      message: String(c?.commit?.message || '').split('\n')[0].slice(0, 180),
      authorName: String(c?.commit?.author?.name || c?.author?.login || 'Developer'),
      committedAt: String(c?.commit?.author?.date || ''),
      htmlUrl: String(c?.html_url || `https://github.com/${repo}/commits/${branch}`),
      hasNewCommit: !installedCommitSha || installedCommitSha !== sha,
    };
  }

  if (!latestRelease && !latestCommit) {
    const errMsg =
      commitRes.status === 'rejected'
        ? (commitRes.reason?.message || 'دسترسی به مخزن گیت‌هاب امکان‌پذیر نشد.')
        : 'هیچ Release یا Commit در مخزن یافت نشد.';
    throw new Error(errMsg);
  }

  const releaseHasNewerVer = latestRelease
    ? latestRelease.tagName === 'live-latest'
      ? Boolean(latestCommit?.hasNewCommit)
      : compareSemver(latestRelease.version, currentVersion) > 0
    : false;

  const hasUpdate = releaseHasNewerVer || Boolean(latestCommit?.hasNewCommit && latestCommit.sha !== installedCommitSha);

  return {
    repo,
    branch,
    currentVersion,
    installedCommitSha: installedCommitSha || null,
    canBuildFromSource: sourceBuildReady.status === 'fulfilled' ? sourceBuildReady.value : false,
    latestRelease,
    latestCommit,
    hasUpdate,
  };
}

function verifyNodeSyntax(jsFilePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--check', jsFilePath],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        timeout: 20000,
      },
      (err, _stdout, stderr) => {
        if (err) {
          return reject(new Error(`فایل server.cjs دانلودشده ساختار سالم جاوااسکریپت ندارد: ${stderr || err.message}`));
        }
        resolve();
      }
    );
  });
}

function extractZipToDir(zipPath: string, extractDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'Expand-Archive -LiteralPath $env:ANBAR_SRC_ZIP -DestinationPath $env:ANBAR_SRC_DIR -Force',
        ],
        {
          env: {
            ...process.env,
            ANBAR_SRC_ZIP: zipPath,
            ANBAR_SRC_DIR: extractDir,
          },
          windowsHide: true,
          timeout: 120000,
        },
        (err, _stdout, stderr) => {
          if (err) return reject(new Error(`خطا در اکسترکت کدهای گیت‌هاب: ${stderr || err.message}`));
          resolve();
        }
      );
    } else {
      execFile(
        'unzip',
        ['-oq', zipPath, '-d', extractDir],
        { timeout: 120000 },
        (err, _stdout, stderr) => {
          if (err) return reject(new Error(`خطا در اکسترکت کدهای گیت‌هاب: ${stderr || err.message}`));
          resolve();
        }
      );
    }
  });
}

async function buildFromGitHubSourceBranch(params: {
  repo: string;
  branch: string;
  oneTimeToken?: string;
  commitSha?: string | null;
}): Promise<{
  toVersion: string;
  tagName: string;
  assetName: string;
  stagedPath: string;
  commitSha: string | null;
}> {
  if (!(await canBuildSourceLocally())) {
    throw new Error(
      'ابزار کامپایل Node/npm روی این سرور نصب نیست. برای آپدیت روی سرورهای بدون ابزار برنامه‌نویسی، فایل .github/workflows/release-server-update.yml کدها را خودکار روی گیت‌هاب می‌سازد تا گزینه «آپدیت فوری هسته» استفاده شود.'
    );
  }

  const updatesDir = getUpdatesBaseDir();
  const zipPath = confinePath(updatesDir, `source_${Date.now()}.zip`);
  const extractTempDir = path.resolve(updatesDir, `src_extract_${Date.now()}`);
  const workspaceDir = path.resolve(updatesDir, 'source-workspace');
  const stagingBundlePath = confinePath(updatesDir, 'server.cjs.staging');
  const activeOverridePath = confinePath(updatesDir, 'server.cjs');
  const prevBackupPath = confinePath(updatesDir, 'server.cjs.prev');

  if (!extractTempDir.startsWith(updatesDir + path.sep) || !workspaceDir.startsWith(updatesDir + path.sep)) {
    throw new Error('مسیر کاری بیلد سورس معتبر نیست.');
  }

  const token = resolveEffectiveToken(params.oneTimeToken);
  const zipApiUrl = `https://api.github.com/repos/${params.repo}/zipball/${encodeURIComponent(params.branch)}`;

  try {
    await downloadGitHubAssetToFile(zipApiUrl, zipPath, token, 6, 'application/vnd.github+json');

    fs.mkdirSync(extractTempDir, { recursive: true });
    await extractZipToDir(zipPath, extractTempDir);

    const extractedEntries = fs.readdirSync(extractTempDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    if (extractedEntries.length === 0) {
      throw new Error('فایل سورس دانلودشده از گیت‌هاب خالی یا نامعتبر است.');
    }
    const repoRootExtracted = path.resolve(extractTempDir, extractedEntries[0].name);
    if (!repoRootExtracted.startsWith(extractTempDir + path.sep)) {
      throw new Error('مسیر پوشه استخراج‌شده معتبر نیست.');
    }

    // Preserve cached node_modules in workspaceDir so rebuilds take seconds!
    let prevPkgDepsHash = '';
    const existingPkgFile = path.join(workspaceDir, 'package.json');
    if (fs.existsSync(existingPkgFile)) {
      try {
        const p = JSON.parse(fs.readFileSync(existingPkgFile, 'utf-8'));
        prevPkgDepsHash = JSON.stringify({ d: p.dependencies || {}, dd: p.devDependencies || {} });
      } catch {}
    }

    const cachedNodeModulesBackup = path.resolve(updatesDir, `nm_cache_${Date.now()}`);
    const workspaceNodeModules = path.join(workspaceDir, 'node_modules');
    const hadCachedNodeModules = fs.existsSync(workspaceNodeModules);
    if (hadCachedNodeModules) {
      fs.renameSync(workspaceNodeModules, cachedNodeModulesBackup);
    }

    if (fs.existsSync(workspaceDir)) {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.cpSync(repoRootExtracted, workspaceDir, { recursive: true, force: true });

    if (hadCachedNodeModules && fs.existsSync(cachedNodeModulesBackup)) {
      fs.renameSync(cachedNodeModulesBackup, path.join(workspaceDir, 'node_modules'));
    }

    let newPkgDepsHash = '';
    let pkgVersion = '1.0.0';
    const newPkgFile = path.join(workspaceDir, 'package.json');
    if (fs.existsSync(newPkgFile)) {
      const p = JSON.parse(fs.readFileSync(newPkgFile, 'utf-8'));
      newPkgDepsHash = JSON.stringify({ d: p.dependencies || {}, dd: p.devDependencies || {} });
      if (p.version) pkgVersion = String(p.version).trim();
    }

    if (!fs.existsSync(path.join(workspaceDir, 'node_modules')) || prevPkgDepsHash !== newPkgDepsHash) {
      const installRes = await runFixedShellCommand(['install'], workspaceDir, 360000);
      if (!installRes.ok) {
        throw new Error(`خطا در نصب پکیج‌های پروژه جدید (npm install): ${installRes.stderr || installRes.stdout}`);
      }
    }

    const buildRes = await runFixedShellCommand(['run', 'build'], workspaceDir, 300000);
    if (!buildRes.ok) {
      throw new Error(`خطا در کامپایل کدهای دریافتی از گیت‌هاب (npm run build): ${buildRes.stderr || buildRes.stdout}`);
    }

    const builtServerCjs = path.join(workspaceDir, 'dist', 'server.cjs');
    if (!fs.existsSync(builtServerCjs)) {
      throw new Error('فایل خروجی dist/server.cjs پس از بیلد تولید نشد.');
    }

    fs.copyFileSync(builtServerCjs, stagingBundlePath);
    const stat = fs.statSync(stagingBundlePath);
    if (stat.size < 50 * 1024) {
      throw new Error('حجم فایل server.cjs کامپایل‌شده غیرعادی و کوچک است.');
    }

    await verifyNodeSyntax(stagingBundlePath);

    if (fs.existsSync(activeOverridePath)) {
      fs.copyFileSync(activeOverridePath, prevBackupPath);
    }
    fs.renameSync(stagingBundlePath, activeOverridePath);

    const shortSha = params.commitSha ? params.commitSha.slice(0, 7) : 'latest';
    return {
      toVersion: pkgVersion,
      tagName: `${params.branch}@${shortSha}`,
      assetName: `Source (${params.branch} @ ${shortSha})`,
      stagedPath: activeOverridePath,
      commitSha: params.commitSha || null,
    };
  } finally {
    try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch {}
    try { if (fs.existsSync(extractTempDir)) fs.rmSync(extractTempDir, { recursive: true, force: true }); } catch {}
    try { if (fs.existsSync(stagingBundlePath)) fs.unlinkSync(stagingBundlePath); } catch {}
  }
}

export async function downloadAndStageGitHubUpdate(params: {
  repo: string;
  branch?: string;
  strategy?: GitHubUpdateStrategy;
  oneTimeToken?: string;
}): Promise<{
  strategy: GitHubUpdateStrategy;
  tagName: string;
  toVersion: string;
  fromVersion: string;
  assetName: string;
  stagedPath: string;
  commitSha: string | null;
}> {
  const info = await fetchLatestGitHubRelease(params.repo, params.oneTimeToken, params.branch);
  const { repo, branch, latestRelease, latestCommit, currentVersion } = info;
  const token = resolveEffectiveToken(params.oneTimeToken);

  const chosenStrategy: GitHubUpdateStrategy | null =
    params.strategy === 'source_branch'
      ? 'source_branch'
      : params.strategy === 'windows_installer' && latestRelease?.windowsInstallerAsset
        ? 'windows_installer'
        : params.strategy === 'hot_bundle' && latestRelease?.hotBundleAsset
          ? 'hot_bundle'
          : latestRelease?.recommendedStrategy || (info.canBuildFromSource ? 'source_branch' : null);

  if (!chosenStrategy) {
    throw new Error(
      'در این مخزن فایل Release آماده (server.cjs.gz یا Setup.exe) وجود ندارد و ابزار بیلد Node/npm نیز روی این سیستم در دسترس نیست.'
    );
  }

  if (chosenStrategy === 'source_branch') {
    const built = await buildFromGitHubSourceBranch({
      repo,
      branch,
      oneTimeToken: params.oneTimeToken,
      commitSha: latestCommit?.sha || null,
    });
    return {
      strategy: 'source_branch',
      fromVersion: currentVersion,
      ...built,
    };
  }

  const updatesDir = getUpdatesBaseDir();

  if (chosenStrategy === 'hot_bundle' && latestRelease?.hotBundleAsset) {
    const asset = latestRelease.hotBundleAsset;
    const isGz = asset.name.toLowerCase().endsWith('.gz');
    const rawDownloadPath = confinePath(updatesDir, `download_${Date.now()}_${isGz ? 'server.cjs.gz' : 'server.cjs'}`);
    const stagingPath = confinePath(updatesDir, 'server.cjs.staging');
    const activeOverridePath = confinePath(updatesDir, 'server.cjs');
    const prevBackupPath = confinePath(updatesDir, 'server.cjs.prev');

    try {
      await downloadGitHubAssetToFile(asset.downloadUrl, rawDownloadPath, token);

      if (isGz) {
        const gzBuf = fs.readFileSync(rawDownloadPath);
        const decompressed = zlib.gunzipSync(gzBuf, { maxOutputLength: 150 * 1024 * 1024 });
        fs.writeFileSync(stagingPath, decompressed);
        try { fs.unlinkSync(rawDownloadPath); } catch {}
      } else {
        fs.renameSync(rawDownloadPath, stagingPath);
      }

      const stat = fs.statSync(stagingPath);
      if (stat.size < 50 * 1024) {
        throw new Error('حجم فایل server.cjs دریافت‌شده غیرعادی و کوچک‌تر از حد مجاز است.');
      }

      await verifyNodeSyntax(stagingPath);

      if (fs.existsSync(activeOverridePath)) {
        fs.copyFileSync(activeOverridePath, prevBackupPath);
      }
      fs.renameSync(stagingPath, activeOverridePath);

      return {
        strategy: 'hot_bundle',
        tagName: latestRelease.tagName,
        toVersion: latestRelease.version,
        fromVersion: currentVersion,
        assetName: asset.name,
        stagedPath: activeOverridePath,
        commitSha: latestCommit?.sha || null,
      };
    } catch (err) {
      try { if (fs.existsSync(rawDownloadPath)) fs.unlinkSync(rawDownloadPath); } catch {}
      try { if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath); } catch {}
      throw err;
    }
  }

  const exeAsset = latestRelease!.windowsInstallerAsset!;
  const installersDir = getInstallersBaseDir();
  const safeExeName = `AnbarMeh-Update-${normalizeSemver(latestRelease!.tagName) || 'latest'}.exe`;
  const installerDestPath = confinePath(installersDir, safeExeName);

  await downloadGitHubAssetToFile(exeAsset.downloadUrl, installerDestPath, token);

  const fd = fs.openSync(installerDestPath, 'r');
  try {
    const header = Buffer.alloc(2);
    fs.readSync(fd, header, 0, 2, 0);
    if (header[0] !== 0x4d || header[1] !== 0x5a) {
      throw new Error('فایل دانلودشده یک فایل اجرایی معتبر ویندوز (.exe) نیست.');
    }
  } finally {
    fs.closeSync(fd);
  }

  return {
    strategy: 'windows_installer',
    tagName: latestRelease!.tagName,
    toVersion: latestRelease!.version,
    fromVersion: currentVersion,
    assetName: exeAsset.name,
    stagedPath: installerDestPath,
    commitSha: latestCommit?.sha || null,
  };
}

export function getUpdaterLocalState(): {
  currentVersion: string;
  updatesDir: string;
  hasOverrideBundle: boolean;
  canRollbackBundle: boolean;
  overrideSizeKb: number | null;
} {
  const updatesDir = getUpdatesBaseDir();
  const activeOverride = path.join(updatesDir, 'server.cjs');
  const prevOverride = path.join(updatesDir, 'server.cjs.prev');
  const hasOverrideBundle = fs.existsSync(activeOverride);
  let overrideSizeKb: number | null = null;
  if (hasOverrideBundle) {
    try {
      overrideSizeKb = Math.round(fs.statSync(activeOverride).size / 1024);
    } catch {}
  }
  return {
    currentVersion: readCurrentPackageVersion(),
    updatesDir,
    hasOverrideBundle,
    canRollbackBundle: hasOverrideBundle || fs.existsSync(prevOverride),
    overrideSizeKb,
  };
}

export function rollbackOverrideBundleOnDisk(): { rolledBackTo: 'previous_override' | 'bundled_original' } {
  const updatesDir = getUpdatesBaseDir();
  const activeOverride = confinePath(updatesDir, 'server.cjs');
  const prevOverride = confinePath(updatesDir, 'server.cjs.prev');

  if (fs.existsSync(prevOverride)) {
    fs.renameSync(prevOverride, activeOverride);
    return { rolledBackTo: 'previous_override' };
  }
  if (fs.existsSync(activeOverride)) {
    fs.unlinkSync(activeOverride);
    return { rolledBackTo: 'bundled_original' };
  }
  throw new Error('نسخه آپدیت قبلی جهت بازگشت (Rollback) یافت نشد.');
}
