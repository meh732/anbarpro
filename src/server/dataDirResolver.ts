import fs from 'fs';
import path from 'path';

/**
 * Resolves a single unified `data` directory on the Server PC so that
 * whether `server.cjs` is executed by the Windows Boot Service (Session 0 SYSTEM),
 * interactive Electron Server GUI, Tauri, or dev server, all processes share the
 * exact same central database without %APPDATA% split-brain.
 */
export function resolveCentralDataDir(): string {
  if (process.env.DATA_DIR && process.env.DATA_DIR.trim()) {
    const resolved = path.resolve(process.env.DATA_DIR.trim());
    try {
      if (!fs.existsSync(resolved)) fs.mkdirSync(resolved, { recursive: true });
    } catch {}
    return resolved;
  }

  const cwd = process.cwd();
  const scriptDir = typeof __dirname !== 'undefined' ? __dirname : cwd;

  // 1. Check development source checkout first (repo with package.json + src-tauri)
  const rootCandidates = [
    cwd,
    path.resolve(cwd, '..'),
    path.resolve(cwd, '..', '..', '..'),
    path.resolve(scriptDir, '..'),
    path.resolve(scriptDir, '..', '..'),
    path.resolve(scriptDir, '..', '..', '..', '..'),
  ];

  for (const candidate of rootCandidates) {
    try {
      const pkgPath = path.join(candidate, 'package.json');
      if (fs.existsSync(pkgPath) && fs.existsSync(path.join(candidate, 'src-tauri'))) {
        const hasAnbarMehCfg = fs.existsSync(path.join(candidate, 'electron-builder-server.json'));
        const pkgText = hasAnbarMehCfg ? '' : fs.readFileSync(pkgPath, 'utf-8');
        if (hasAnbarMehCfg || /anbarmeh/i.test(pkgText)) {
          const unifiedData = path.join(candidate, 'data');
          if (!fs.existsSync(unifiedData)) {
            fs.mkdirSync(unifiedData, { recursive: true });
          }
          return unifiedData;
        }
      }
    } catch {}
  }

  // 2. Check portable `<exeDir>/data` directory if running from packaged Electron/Node binary
  const exeDir = path.dirname(process.execPath);
  const exeBase = path.basename(process.execPath).toLowerCase();
  const isNodeCli = exeBase === 'node' || exeBase === 'node.exe';
  if (!isNodeCli) {
    const portableData = path.join(exeDir, 'data');
    if (
      fs.existsSync(path.join(portableData, 'server_database.json')) ||
      fs.existsSync(path.join(portableData, 'pgdata'))
    ) {
      try {
        fs.mkdirSync(portableData, { recursive: true });
      } catch {}
      return portableData;
    }
  }

  // 3. Machine-wide Windows ProgramData pointer & central directory (shared by Session-0 SYSTEM + RDP Admins)
  const programDataRoot = process.env.ProgramData || process.env.ALLUSERSPROFILE;
  if (process.platform === 'win32' && programDataRoot) {
    const sharedRoot = path.join(programDataRoot, 'AnbarMeh Enterprise Server');
    const pointerFile = path.join(sharedRoot, 'data_path.txt');
    if (fs.existsSync(pointerFile)) {
      try {
        const pointed = fs.readFileSync(pointerFile, 'utf-8').replace(/^\uFEFF/, '').trim();
        if (pointed) {
          fs.mkdirSync(pointed, { recursive: true });
          return pointed;
        }
      } catch {}
    }

    const machineData = path.join(sharedRoot, 'data');
    if (fs.existsSync(machineData) || !isNodeCli) {
      try {
        fs.mkdirSync(machineData, { recursive: true });
        return machineData;
      } catch {}
    }
  }

  // 4. Fallback inside cwd/data
  const fallback = path.resolve(cwd, 'data');
  try {
    if (!fs.existsSync(fallback)) {
      fs.mkdirSync(fallback, { recursive: true });
    }
  } catch {}
  return fallback;
}
