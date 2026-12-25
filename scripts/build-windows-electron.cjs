#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawnSync } = require('child_process');

const mode = (process.argv[2] || 'server').toLowerCase();
if (mode !== 'server' && mode !== 'client') {
  console.error('[ERROR] Usage: node scripts/build-windows-electron.cjs <server|client>');
  process.exit(1);
}

const ROOT_DIR = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(ROOT_DIR, 'vendor');
const PGSQL_DIR = path.join(VENDOR_DIR, 'pgsql');
const PGSQL_BIN_DIR = path.join(PGSQL_DIR, 'bin');
const PGSQL_BIN_EXE = path.join(PGSQL_BIN_DIR, 'postgres.exe');
const REQUIRED_PG_EXES = [
  'postgres.exe',
  'initdb.exe',
  'pg_ctl.exe',
  'psql.exe',
  'pg_dump.exe',
  'pg_restore.exe',
  'createdb.exe',
  'pg_isready.exe',
];
const REQUIRED_PG_SUBDIRS = ['bin', 'lib', 'share'];
const VCREDIST_DIR = path.join(VENDOR_DIR, 'vcredist');
const VCREDIST_EXE = path.join(VCREDIST_DIR, 'vc_redist.x64.exe');
const VC_REDIST_URL = 'https://aka.ms/vs/17/release/vc_redist.x64.exe';
const ALLOW_MISSING_VCREDIST = process.argv.includes('--allow-missing-vcredist');

const PG_DOWNLOAD_URLS = [
  'https://get.enterprisedb.com/postgresql/postgresql-16.9-1-windows-x64-binaries.zip',
  'https://get.enterprisedb.com/postgresql/postgresql-16.8-1-windows-x64-binaries.zip',
  'https://get.enterprisedb.com/postgresql/postgresql-16.6-1-windows-x64-binaries.zip',
  'https://get.enterprisedb.com/postgresql/postgresql-16.4-1-windows-x64-binaries.zip',
  'https://get.enterprisedb.com/postgresql/postgresql-16.2-1-windows-x64-binaries.zip',
];

function getMissingPostgresComponents(baseDir = PGSQL_DIR) {
  const missing = [];
  for (const sub of REQUIRED_PG_SUBDIRS) {
    const dirPath = path.join(baseDir, sub);
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
      missing.push(`${sub}/`);
    }
  }
  const binDir = path.join(baseDir, 'bin');
  for (const exe of REQUIRED_PG_EXES) {
    if (!fs.existsSync(path.join(binDir, exe))) {
      missing.push(`bin/${exe}`);
    }
  }
  return missing;
}

function runCmd(command, args, extraEnv = {}) {
  const res = spawnSync(command, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...extraEnv },
  });
  if (res.error) {
    console.error(`[ERROR] Failed to execute "${command}": ${res.error.message}`);
    process.exit(1);
  }
  if (typeof res.status === 'number' && res.status !== 0) {
    console.error(`[ERROR] Command exited with code ${res.status}: ${command} ${args.join(' ')}`);
    process.exit(res.status);
  }
}

function downloadFile(url, destPath, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'AnbarMeh-Enterprise-Builder/1.0',
          Accept: '*/*',
        },
        timeout: 60000,
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          if (redirectsLeft <= 0) {
            return reject(new Error('Too many HTTP redirects'));
          }
          const nextUrl = new URL(res.headers.location, url).toString();
          return resolve(downloadFile(nextUrl, destPath, redirectsLeft - 1));
        }

        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }

        const totalBytes = Number(res.headers['content-length'] || 0);
        let receivedBytes = 0;
        let lastPrintedMb = -10;
        const fileStream = fs.createWriteStream(destPath);

        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          const mb = Math.floor(receivedBytes / (1024 * 1024));
          if (mb >= lastPrintedMb + 15) {
            lastPrintedMb = mb;
            if (totalBytes > 0) {
              const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
              const pct = Math.min(100, Math.round((receivedBytes / totalBytes) * 100));
              console.log(`   Downloading PostgreSQL 16: ${mb} MB / ${totalMb} MB (${pct}%)`);
            } else {
              console.log(`   Downloading PostgreSQL 16: ${mb} MB...`);
            }
          }
        });

        res.pipe(fileStream);

        fileStream.on('finish', () => {
          fileStream.close(() => resolve(receivedBytes));
        });

        fileStream.on('error', (err) => {
          try { fs.unlinkSync(destPath); } catch (_) {}
          reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Connection timed out'));
    });

    req.on('error', (err) => {
      try { fs.unlinkSync(destPath); } catch (_) {}
      reject(err);
    });
  });
}

function extractZipWindows(zipPath, destDir) {
  // Prefer built-in tar.exe (Windows 10/11 & Server 2019/2022) because Expand-Archive is slow and can truncate large archives
  const tarRes = spawnSync('tar', ['-xf', zipPath, '-C', destDir], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    shell: false,
  });
  if (!tarRes.error && tarRes.status === 0 && getMissingPostgresComponents(path.join(destDir, 'pgsql')).length === 0) {
    return;
  }

  console.log('   Falling back to PowerShell Expand-Archive...');
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      'Expand-Archive -LiteralPath $env:ANBAR_PG_ZIP -DestinationPath $env:ANBAR_PG_DEST -Force',
    ],
    {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      shell: false,
      env: {
        ...process.env,
        ANBAR_PG_ZIP: zipPath,
        ANBAR_PG_DEST: destDir,
      },
    }
  );
  if (res.error || res.status !== 0) {
    throw new Error(`Archive extraction failed (exit ${res.status})`);
  }
}

function ensurePostgresVcRuntimeDlls() {
  if (process.platform !== 'win32') return;
  const pgBinDir = path.join(PGSQL_DIR, 'bin');
  if (!fs.existsSync(pgBinDir)) return;
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const dlls = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'concrt140.dll'];
  for (const dll of dlls) {
    const dest = path.join(pgBinDir, dll);
    const src = path.join(sys32, dll);
    if (!fs.existsSync(dest) && fs.existsSync(src)) {
      try {
        fs.copyFileSync(src, dest);
        console.log(`   Bundled ${dll} into vendor/pgsql/bin for clean Windows Server 2022 compatibility.`);
      } catch (_) {}
    }
  }
}

async function ensureBundledVcRedist() {
  fs.mkdirSync(VCREDIST_DIR, { recursive: true });
  const markerPath = path.join(VCREDIST_DIR, 'vcredist.info');
  if (!fs.existsSync(markerPath)) {
    fs.writeFileSync(markerPath, 'Microsoft Visual C++ 2015-2022 Redistributable (x64)\n', 'utf-8');
  }

  if (fs.existsSync(VCREDIST_EXE)) {
    try {
      if (fs.statSync(VCREDIST_EXE).size > 10 * 1024 * 1024) {
        console.log('[OK] vendor/vcredist/vc_redist.x64.exe is already cached (skipping download).');
        return;
      }
    } catch (_) {}
  }

  console.log('   Downloading Microsoft Visual C++ 2015-2022 Redistributable (x64)...');
  try {
    const bytes = await downloadFile(VC_REDIST_URL, VCREDIST_EXE);
    if (bytes > 10 * 1024 * 1024) {
      console.log(`[OK] Bundled vc_redist.x64.exe (${(bytes / (1024 * 1024)).toFixed(1)} MB) for 100% offline Windows Server setups.`);
      return;
    }
    try { fs.unlinkSync(VCREDIST_EXE); } catch (_) {}
  } catch (err) {
    try { fs.unlinkSync(VCREDIST_EXE); } catch (_) {}
    if (!ALLOW_MISSING_VCREDIST) {
      console.error(`[ERROR] Failed to bundle offline vc_redist.x64.exe (${err.message}).`);
      console.error('Place vc_redist.x64.exe inside vendor/vcredist/vc_redist.x64.exe for a 100% offline installer,');
      console.error('or re-run with --allow-missing-vcredist only if target Windows Server already has VC++ 2015-2022 x64 installed.');
      process.exit(1);
    }
    console.warn(`[WARN] Proceeding without vc_redist.x64.exe due to --allow-missing-vcredist (${err.message}).`);
  }
}

function trimBundledPostgres() {
  const removable = ['pgAdmin 4', 'doc', 'StackBuilder', 'symbols', 'include'];
  for (const name of removable) {
    const target = path.join(PGSQL_DIR, name);
    if (fs.existsSync(target)) {
      try {
        fs.rmSync(target, { recursive: true, force: true });
      } catch (_) {}
    }
  }
}

async function ensureBundledPostgres() {
  console.log('[1/5] Preparing complete offline PostgreSQL 16 engine (vendor/pgsql)...');

  if (fs.existsSync(PGSQL_DIR)) {
    const initialMissing = getMissingPostgresComponents(PGSQL_DIR);
    if (initialMissing.length === 0) {
      console.log('[OK] vendor/pgsql contains complete PostgreSQL 16 binaries (bin/lib/share verified).');
      trimBundledPostgres();
      ensurePostgresVcRuntimeDlls();
      return;
    }
    console.warn(`[WARN] Existing vendor/pgsql is INCOMPLETE! Missing: ${initialMissing.join(', ')}`);
    console.warn('       Removing incomplete vendor/pgsql so a full offline PostgreSQL 16 bundle can be installed...');
    try {
      fs.rmSync(PGSQL_DIR, { recursive: true, force: true });
    } catch (_) {}
  }

  fs.mkdirSync(VENDOR_DIR, { recursive: true });
  const zipPath = path.join(VENDOR_DIR, 'pgsql-win64.zip');
  let downloaded = false;

  for (const url of PG_DOWNLOAD_URLS) {
    console.log(`   Trying official EnterpriseDB archive: ${url}`);
    try {
      const size = await downloadFile(url, zipPath);
      if (size > 50 * 1024 * 1024) {
        downloaded = true;
        console.log(`   Download complete (${(size / (1024 * 1024)).toFixed(1)} MB).`);
        break;
      }
      try { fs.unlinkSync(zipPath); } catch (_) {}
    } catch (err) {
      console.log(`   Skipped (${err.message})`);
      try { fs.unlinkSync(zipPath); } catch (_) {}
    }
  }

  if (downloaded && fs.existsSync(zipPath)) {
    console.log('   Extracting complete PostgreSQL 16 binaries into vendor/pgsql...');
    try {
      extractZipWindows(zipPath, VENDOR_DIR);
    } finally {
      try { fs.unlinkSync(zipPath); } catch (_) {}
    }
  }

  let missingAfterDownload = getMissingPostgresComponents(PGSQL_DIR);
  if (missingAfterDownload.length > 0) {
    const localVersions = ['16', '17', '15', '14'];
    for (const ver of localVersions) {
      const localRoot = path.join('C:\\Program Files\\PostgreSQL', ver);
      if (getMissingPostgresComponents(localRoot).length === 0) {
        console.log(`[FALLBACK] Copying complete local PostgreSQL ${ver} from ${localRoot}...`);
        try { fs.rmSync(PGSQL_DIR, { recursive: true, force: true }); } catch (_) {}
        for (const sub of REQUIRED_PG_SUBDIRS) {
          const src = path.join(localRoot, sub);
          const dst = path.join(PGSQL_DIR, sub);
          if (fs.existsSync(src)) {
            fs.cpSync(src, dst, { recursive: true, force: true });
          }
        }
        break;
      }
    }
    missingAfterDownload = getMissingPostgresComponents(PGSQL_DIR);
  }

  if (missingAfterDownload.length > 0) {
    console.error('');
    console.error('[ERROR] Bundled PostgreSQL 16 engine is missing critical components!');
    console.error(`        Missing: ${missingAfterDownload.join(', ')}`);
    console.error('Refusing to build an incomplete offline installer.');
    console.error('Solution: Download the official Windows x64 PostgreSQL 16 binaries ZIP and extract it');
    console.error(`so that all required files exist under: ${PGSQL_DIR}`);
    console.error('Then run build-electron-server-windows.bat again.');
    process.exit(1);
  }

  console.log('   Trimming non-essential PostgreSQL files (pgAdmin, docs, symbols, include)...');
  trimBundledPostgres();
  ensurePostgresVcRuntimeDlls();
  console.log(`[OK] Complete PostgreSQL 16 engine verified (${REQUIRED_PG_EXES.length} core tools + lib/share) inside vendor/pgsql.`);
}

function clearWinCodeSignCache() {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return;
  const cacheDir = path.join(localAppData, 'electron-builder', 'Cache', 'winCodeSign');
  if (fs.existsSync(cacheDir)) {
    try {
      fs.rmSync(cacheDir, { recursive: true, force: true });
      console.log('   Cleared stale electron-builder winCodeSign cache.');
    } catch (_) {}
  }
}

function ensureElectronPackages() {
  const hasElectron = fs.existsSync(path.join(ROOT_DIR, 'node_modules', 'electron', 'package.json'));
  const hasBuilder = fs.existsSync(path.join(ROOT_DIR, 'node_modules', 'electron-builder', 'package.json'));
  const hasRcedit = fs.existsSync(path.join(ROOT_DIR, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe'));
  if (hasElectron && hasBuilder && hasRcedit) {
    console.log('[OK] electron, electron-builder & rcedit are already installed.');
    return;
  }
  console.log('   Installing electron@33, electron-builder@25 & rcedit (--no-save)...');
  runCmd('npm', ['install', '--no-save', 'electron@33', 'electron-builder@25', 'rcedit']);
}

function openOutputFolder(dirPath) {
  if (process.platform === 'win32' && fs.existsSync(dirPath)) {
    try {
      spawnSync('explorer.exe', [dirPath], { stdio: 'ignore', shell: false });
    } catch (_) {}
  }
}

const { bumpBuildVersion } = require('./bump-build-version.cjs');

async function main() {
  const versionInfo = bumpBuildVersion({ skip: process.argv.includes('--no-bump') });
  const targetVersion = versionInfo.version;

  console.log('===============================================================================');
  if (mode === 'server') {
    console.log(`  AnbarMeh Enterprise SERVER Edition v${targetVersion} (Build #${versionInfo.buildNumber})`);
    console.log('  Includes: Bundled PostgreSQL 16 + Backend API + Custom Port Setup Wizard');
  } else {
    console.log(`  AnbarMeh Enterprise CLIENT Edition v${targetVersion} (Build #${versionInfo.buildNumber})`);
    console.log('  Zero PostgreSQL / Zero Local Server - Connects to Server Backend API Only');
  }
  console.log('===============================================================================');
  console.log('');

  if (mode === 'server') {
    await ensureBundledPostgres();
    await ensureBundledVcRedist();

    console.log('');
    console.log('[2/5] Installing project dependencies (npm install)...');
    runCmd('npm', ['install']);

    console.log('');
    console.log('[3/5] Building frontend & server bundle (npm run build)...');
    runCmd('npm', ['run', 'build']);

    console.log('');
    console.log('[4/5] Checking Electron Builder packages...');
    ensureElectronPackages();

    console.log('');
    console.log('[5/5] Packaging AnbarMeh Enterprise Server Setup .exe...');
    clearWinCodeSignCache();
    runCmd(
      'npx',
      [
        'electron-builder',
        '--config',
        'electron-builder-server.json',
        '--win',
        'nsis',
        '-c.win.signAndEditExecutable=false',
      ],
      { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
    );

    const outDir = path.join(ROOT_DIR, 'dist-electron-server');
    const builtBundle = path.join(ROOT_DIR, 'dist', 'server.cjs');
    if (fs.existsSync(builtBundle) && fs.existsSync(outDir)) {
      try {
        const zlib = require('zlib');
        const rawBuf = fs.readFileSync(builtBundle);
        fs.copyFileSync(builtBundle, path.join(outDir, 'server.cjs'));
        fs.writeFileSync(path.join(outDir, 'server.cjs.gz'), zlib.gzipSync(rawBuf, { level: 9 }));
      } catch (_) {}
    }

    console.log('');
    console.log('===============================================================================');
    console.log(`[SUCCESS] Server Windows Setup v${targetVersion} built successfully!`);
    console.log(`  Output folder: ${outDir}`);
    console.log(`  Full Setup:    dist-electron-server\\AnbarMeh Enterprise Server Setup ${targetVersion}.exe`);
    console.log('  Hot Update:    dist-electron-server\\server.cjs.gz (upload to GitHub Releases for 2s updates)');
    console.log('===============================================================================');
    openOutputFolder(outDir);
  } else {
    console.log('[1/2] Checking Electron Builder packages...');
    ensureElectronPackages();
    runCmd('node', ['scripts/generate-tauri-icons.cjs']);

    console.log('');
    console.log('[2/2] Packaging AnbarMeh Enterprise Client Setup .exe...');
    clearWinCodeSignCache();
    runCmd(
      'npx',
      [
        'electron-builder',
        '--config',
        'electron-builder-client.json',
        '--win',
        'nsis',
        '-c.win.signAndEditExecutable=false',
      ],
      { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
    );

    const outDir = path.join(ROOT_DIR, 'dist-electron-client');
    console.log('');
    console.log('===============================================================================');
    console.log(`[SUCCESS] Client Windows Setup v${targetVersion} built successfully!`);
    console.log(`  Output folder: ${outDir}`);
    console.log(`  Installer:     dist-electron-client\\AnbarMeh Enterprise Client Setup ${targetVersion}.exe`);
    console.log('  Auto-Update:   Copy this .exe into the Server "client-releases" folder so');
    console.log('                 all connected Electron/Tauri clients automatically prompt to update.');
    console.log('===============================================================================');
    openOutputFolder(outDir);
  }
}

main().catch((err) => {
  console.error('[FATAL]', err && err.message ? err.message : err);
  process.exit(1);
});
