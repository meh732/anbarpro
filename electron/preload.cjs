const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('__ANBARMEH_ELECTRON__', {
  isElectron: true,
  platform: process.platform,
  arch: process.arch,
});
