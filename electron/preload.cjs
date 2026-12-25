const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__ANBARMEH_ELECTRON__', {
  isElectron: true,
  edition: 'server',
  isSecureContextTrusted: true,
  platform: process.platform,
  arch: process.arch,
  getAppVersion: () => ipcRenderer.invoke('desktop:get-app-version'),
  getActivePort: () => ipcRenderer.invoke('server:get-active-port'),
  applyNewPort: (newPort) => ipcRenderer.invoke('server:apply-new-port', newPort),
  applyHotBundleRestart: () => ipcRenderer.invoke('server:apply-hot-bundle-restart'),
  launchInstallerUpgrade: (installerPath) => ipcRenderer.invoke('server:launch-installer-upgrade', installerPath),
  getDaemonStatus: () => ipcRenderer.invoke('server:get-daemon-status'),
  restartBackgroundDaemon: () => ipcRenderer.invoke('server:restart-daemon'),
  fullStopServerAndPostgres: () => ipcRenderer.invoke('server:full-stop-all'),
  showNotification: (payload) => ipcRenderer.invoke('desktop:show-notification', payload),
  getSavedCredentials: () => ipcRenderer.invoke('desktop:get-saved-credentials'),
  saveCredentials: (payload) => ipcRenderer.invoke('desktop:save-credentials', payload),
  clearCredentials: () => ipcRenderer.invoke('desktop:clear-credentials'),
  onNotificationClick: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, data) => {
      try {
        callback({
          linkTab: typeof data?.linkTab === 'string' ? data.linkTab : undefined,
          metadata: data?.metadata && typeof data.metadata === 'object' ? data.metadata : undefined,
        });
      } catch {}
    };
    ipcRenderer.on('desktop:notification-clicked', listener);
    return () => {
      ipcRenderer.removeListener('desktop:notification-clicked', listener);
    };
  },
});
