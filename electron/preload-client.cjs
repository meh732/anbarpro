const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__ANBARMEH_ELECTRON__', {
  isElectron: true,
  edition: 'client',
  platform: process.platform,
  arch: process.arch,
  getConfig: () => ipcRenderer.invoke('client:get-config'),
  testServer: (rawUrl) => ipcRenderer.invoke('client:test-server', rawUrl),
  saveAndConnect: (rawUrl) => ipcRenderer.invoke('client:save-and-connect', rawUrl),
  openServerSettings: () => ipcRenderer.invoke('client:open-settings'),
});
