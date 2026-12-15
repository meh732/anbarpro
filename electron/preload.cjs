const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__ANBARMEH_ELECTRON__', {
  isElectron: true,
  edition: 'server',
  platform: process.platform,
  arch: process.arch,
  getActivePort: () => ipcRenderer.invoke('server:get-active-port'),
  applyNewPort: (newPort) => ipcRenderer.invoke('server:apply-new-port', newPort),
  applyHotBundleRestart: () => ipcRenderer.invoke('server:apply-hot-bundle-restart'),
  launchInstallerUpgrade: (installerPath) => ipcRenderer.invoke('server:launch-installer-upgrade', installerPath),
  getDaemonStatus: () => ipcRenderer.invoke('server:get-daemon-status'),
  restartBackgroundDaemon: () => ipcRenderer.invoke('server:restart-daemon'),
  fullStopServerAndPostgres: () => ipcRenderer.invoke('server:full-stop-all'),
});
