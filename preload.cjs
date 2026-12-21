'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desk', {
  check: () => ipcRenderer.send('updateCheck'),
  restart: () => ipcRenderer.send('updateRestart'),
  downloadPage: () => ipcRenderer.send('downloadPage'),
  init: () => ipcRenderer.invoke('init'),
  start: (options) => ipcRenderer.invoke('start', options),
  pasteCode: (field) => ipcRenderer.invoke('pasteCode', field),
  copy: () => ipcRenderer.invoke('copy'),
  directPhase: (phase) => ipcRenderer.send('directPhase', phase),
  directCode: (sdp) => ipcRenderer.invoke('directCode', sdp),
  acceptDirect: (code) => ipcRenderer.invoke('acceptDirect', code),
  pause: () => ipcRenderer.send('pause'),
  stop: () => ipcRenderer.send('stop'),
  theme: (mode) => ipcRenderer.send('theme', mode),
  fullscreen: () => ipcRenderer.send('fullscreen'),
  signal: (m) => ipcRenderer.send('signal', m),
  input: (m) => ipcRenderer.send('input', m),
  release: () => ipcRenderer.send('release'),
  live: (ok) => ipcRenderer.send('live', ok),
  on: (fn) => ipcRenderer.on('event', (_, m) => fn(m)),
});
