const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__ANBARMEH_ELECTRON__', {
  isElectron: true,
  edition: 'client',
  isSecureContextTrusted: true,
  platform: process.platform,
  arch: process.arch,
  getAppVersion: () => ipcRenderer.invoke('desktop:get-app-version'),
  getConfig: () => ipcRenderer.invoke('client:get-config'),
  testServer: (rawUrl) => ipcRenderer.invoke('client:test-server', rawUrl),
  saveAndConnect: (rawUrl) => ipcRenderer.invoke('client:save-and-connect', rawUrl),
  openServerSettings: () => ipcRenderer.invoke('client:open-settings'),
  installClientUpdate: (downloadUrl) => ipcRenderer.invoke('client:download-and-install-update', downloadUrl),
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
