const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wpc', {
  status: () => ipcRenderer.invoke('status'),
  connect: () => ipcRenderer.invoke('connect'),
  disconnect: () => ipcRenderer.invoke('disconnect'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  launch: (key) => ipcRenderer.invoke('launch', key),
  trace: () => ipcRenderer.invoke('trace'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onLog: (cb) => ipcRenderer.on('log', (_e, p) => cb(p)),
  onStatus: (cb) => ipcRenderer.on('status-update', (_e, p) => cb(p)),
  onUpdateAvailable: (cb) => ipcRenderer.on('update-available', (_e, p) => cb(p)),
  onUpdateNone: (cb) => ipcRenderer.on('update-none', (_e, p) => cb(p)),
  onUpdateProgress: (cb) => ipcRenderer.on('update-progress', (_e, p) => cb(p)),
  onUpdateApplying: (cb) => ipcRenderer.on('update-applying', (_e, p) => cb(p)),
  onUpdateError: (cb) => ipcRenderer.on('update-error', (_e, p) => cb(p)),
});
