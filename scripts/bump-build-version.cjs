#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PKG_PATH = path.join(ROOT_DIR, 'package.json');
const TAURI_CONF_PATH = path.join(ROOT_DIR, 'src-tauri', 'tauri.conf.json');
const CARGO_TOML_PATH = path.join(ROOT_DIR, 'src-tauri', 'Cargo.toml');

function parseSemver(ver) {
  const clean = String(ver || '1.0.0').trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((n) => parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) && parts[0] >= 0 ? parts[0] : 1,
    Number.isFinite(parts[1]) && parts[1] >= 0 ? parts[1] : 0,
    Number.isFinite(parts[2]) && parts[2] >= 0 ? parts[2] : 0,
  ];
}

function bumpBuildVersion(options = {}) {
  const skip = Boolean(options.skip || process.argv.includes('--no-bump'));
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf-8'));
  const prevVersion = String(pkg.version || '1.0.0').trim();
  const prevBuildNumber = Number.isInteger(pkg.buildNumber) && pkg.buildNumber >= 0 ? pkg.buildNumber : 0;

  if (skip) {
    return {
      bumped: false,
      previousVersion: prevVersion,
      version: prevVersion,
      buildNumber: prevBuildNumber,
    };
  }

  const [major, minor, patch] = parseSemver(prevVersion);
  const nextVersion = `${major}.${minor}.${patch + 1}`;
  const nextBuildNumber = prevBuildNumber + 1;
  const buildDate = new Date().toISOString();

  // 1. Update package.json (preserving exact indentation & key order)
  pkg.version = nextVersion;
  pkg.buildNumber = nextBuildNumber;
  pkg.buildDate = buildDate;
  fs.writeFileSync(PKG_PATH, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');

  // 2. Sync src-tauri/tauri.conf.json
  if (fs.existsSync(TAURI_CONF_PATH)) {
    try {
      const tauriConf = JSON.parse(fs.readFileSync(TAURI_CONF_PATH, 'utf-8'));
      if (tauriConf && tauriConf.package) {
        tauriConf.package.version = nextVersion;
        fs.writeFileSync(TAURI_CONF_PATH, JSON.stringify(tauriConf, null, 2) + '\n', 'utf-8');
      }
    } catch (err) {
      console.warn('[WARN] Could not sync src-tauri/tauri.conf.json version:', err.message);
    }
  }

  // 3. Sync src-tauri/Cargo.toml [package] version line
  if (fs.existsSync(CARGO_TOML_PATH)) {
    try {
      const cargoContent = fs.readFileSync(CARGO_TOML_PATH, 'utf-8');
      const updated = cargoContent.replace(
        /^(\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
        `$1${nextVersion}$3`
      );
      if (updated !== cargoContent) {
        fs.writeFileSync(CARGO_TOML_PATH, updated, 'utf-8');
      }
    } catch (err) {
      console.warn('[WARN] Could not sync src-tauri/Cargo.toml version:', err.message);
    }
  }

  console.log(`[VERSION] Auto-bumped build: v${prevVersion} -> v${nextVersion} (Build #${nextBuildNumber})`);
  return {
    bumped: true,
    previousVersion: prevVersion,
    version: nextVersion,
    buildNumber: nextBuildNumber,
    buildDate,
  };
}

if (require.main === module) {
  bumpBuildVersion();
}

module.exports = { bumpBuildVersion, parseSemver };
