'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/**
 * Stamps the application icon, UAC execution level, and PE version metadata
 * onto the packaged Windows executable BEFORE electron-builder computes ASAR
 * integrity hashes. This avoids needing winCodeSign (which fails on Windows
 * without Developer Mode due to macOS symlinks) while guaranteeing the custom
 * AnbarMeh brand icon is embedded directly into the .exe and its shortcuts.
 */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') {
    return;
  }

  const projectDir = context.packager?.projectDir || path.resolve(__dirname, '..');
  const productFilename = context.packager?.appInfo?.productFilename || 'AnbarMeh Enterprise';
  const productName = context.packager?.appInfo?.productName || productFilename;
  const rawVersion = String(context.packager?.appInfo?.version || '1.0.0').replace(/[^0-9.]/g, '');
  const versionParts = rawVersion.split('.').filter(Boolean);
  while (versionParts.length < 4) versionParts.push('0');
  const winVersion = versionParts.slice(0, 4).join('.');

  const exePath = path.join(context.appOutDir, `${productFilename}.exe`);
  if (!fs.existsSync(exePath)) {
    throw new Error(`[afterPack] Packaged executable not found: ${exePath}`);
  }

  const iconCandidates = [
    path.join(projectDir, 'public', 'favicon.ico'),
    path.join(projectDir, 'src-tauri', 'icons', 'icon.ico'),
  ];
  const iconPath = iconCandidates.find((p) => fs.existsSync(p));
  if (!iconPath) {
    throw new Error(`[afterPack] Brand icon (.ico) not found in ${iconCandidates.join(' or ')}`);
  }

  const requestedLevel =
    context.packager?.platformSpecificBuildOptions?.requestedExecutionLevel || 'asInvoker';

  // Strict offline integrity check for Server edition: ensure Embedded PostgreSQL 16 bundle is complete
  const appId = String(context.packager?.config?.appId || '');
  if (appId.includes('.server') || /server/i.test(productName)) {
    const pgRoot = path.join(context.appOutDir, 'resources', 'pgsql');
    const requiredSubdirs = ['bin', 'lib', 'share'];
    const requiredExes = [
      'postgres.exe',
      'initdb.exe',
      'pg_ctl.exe',
      'psql.exe',
      'pg_dump.exe',
      'pg_restore.exe',
      'createdb.exe',
      'pg_isready.exe',
    ];
    const missing = [];
    for (const sub of requiredSubdirs) {
      if (!fs.existsSync(path.join(pgRoot, sub))) missing.push(`pgsql/${sub}/`);
    }
    for (const exe of requiredExes) {
      if (!fs.existsSync(path.join(pgRoot, 'bin', exe))) missing.push(`pgsql/bin/${exe}`);
    }
    if (missing.length > 0) {
      throw new Error(
        `[afterPack] Incomplete offline PostgreSQL 16 bundle in ${pgRoot}. Missing: ${missing.join(', ')}. Refusing to finalize broken installer.`
      );
    }
    console.log(`  • [afterPack] verified complete offline PostgreSQL 16 bundle (${requiredExes.length} tools + lib/share)`);
  }

  // Resolve rcedit binary from node_modules/rcedit/bin
  let rceditPkgDir = '';
  try {
    rceditPkgDir = path.dirname(require.resolve('rcedit/package.json', { paths: [projectDir, __dirname] }));
  } catch {
    rceditPkgDir = path.join(projectDir, 'node_modules', 'rcedit');
  }

  // Arch enum in builder-util: 0 = ia32, 1 = x64, 3 = arm64
  const isIa32 = context.arch === 0 || process.arch === 'ia32';
  const binName = isIa32 ? 'rcedit.exe' : 'rcedit-x64.exe';
  const rceditBin = path.join(rceditPkgDir, 'bin', binName);

  const args = [
    exePath,
    '--set-icon',
    iconPath,
    '--set-requested-execution-level',
    requestedLevel,
    '--set-file-version',
    winVersion,
    '--set-product-version',
    winVersion,
    '--set-version-string',
    'ProductName',
    productName,
    '--set-version-string',
    'FileDescription',
    productName,
    '--set-version-string',
    'CompanyName',
    'AnbarMeh Enterprise',
    '--set-version-string',
    'LegalCopyright',
    'AnbarMeh Enterprise',
    '--set-version-string',
    'InternalName',
    productFilename,
    '--set-version-string',
    'OriginalFilename',
    `${productFilename}.exe`,
  ];

  console.log(`  • [afterPack] embedding brand icon & metadata into ${path.basename(exePath)} (${requestedLevel})`);

  if (process.platform === 'win32') {
    if (!fs.existsSync(rceditBin)) {
      throw new Error(
        `[afterPack] rcedit binary not found at ${rceditBin}. Run: npm install --save-dev rcedit`
      );
    }
    execFileSync(rceditBin, args, { stdio: 'inherit', windowsHide: true });
    return;
  }

  // Non-Windows host fallback via rcedit ESM API (uses Wine if installed)
  try {
    const mod = await import('rcedit');
    if (typeof mod?.rcedit === 'function') {
      await mod.rcedit(exePath, {
        icon: iconPath,
        'requested-execution-level': requestedLevel,
        'file-version': winVersion,
        'product-version': winVersion,
        'version-string': {
          ProductName: productName,
          FileDescription: productName,
          CompanyName: 'AnbarMeh Enterprise',
          LegalCopyright: 'AnbarMeh Enterprise',
          InternalName: productFilename,
          OriginalFilename: `${productFilename}.exe`,
        },
      });
    }
  } catch (err) {
    console.warn(`[afterPack] Skipping rcedit on non-Windows host (${err?.message || err})`);
  }
};
