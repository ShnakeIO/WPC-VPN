const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wpc', {
  status: () => ipcRenderer.invoke('status'),
  connect: () => ipcRenderer.invoke('connect'),
  disconnect: () => ipcRenderer.invoke('disconnect'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  onLog: (cb) => ipcRenderer.on('log', (_e, p) => cb(p)),
  onStatus: (cb) => ipcRenderer.on('status-update', (_e, p) => cb(p)),
});
