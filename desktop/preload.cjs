'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  chooseFolder: () => ipcRenderer.invoke('desktop:chooseFolder'),
  chooseOutputFolder: () => ipcRenderer.invoke('desktop:chooseOutputFolder'),
  readFile: async (relative) => new Uint8Array(await ipcRenderer.invoke('desktop:readFile', relative)),
  writeFile: (relative, data, mode, expectedSha256) => ipcRenderer.invoke('desktop:writeFile', relative, data, mode, expectedSha256),
});
