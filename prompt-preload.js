const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('promptBox', {
  data: () => ipcRenderer.invoke('prompt:data'),
  answer: (value) => ipcRenderer.send('prompt:answer', value),
})
