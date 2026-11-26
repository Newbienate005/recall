'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The only bridge between the UI and the system. No shell, no arbitrary file paths.
contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('data:load'),
  save: data => ipcRenderer.invoke('data:save', data),
  applySettings: () => ipcRenderer.invoke('settings:apply'),
  info: () => ipcRenderer.invoke('app:info'),
  testNotify: () => ipcRenderer.invoke('notify:test'),
  openLink: url => ipcRenderer.invoke('link:open', url),
  openCSV: () => ipcRenderer.invoke('csv:open'),
  saveCSV: (defaultName, text) => ipcRenderer.invoke('csv:save', { defaultName, text }),
  onNavigate: cb => ipcRenderer.on('navigate', (_e, where) => cb(where))
});
