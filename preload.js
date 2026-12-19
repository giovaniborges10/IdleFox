const { contextBridge, ipcRenderer } = require('electron')

const channels = ['place', 'select', 'power', 'reload', 'home', 'mute', 'focus', 'layout', 'accountMenu',
  'gameMenu', 'addAccount', 'addUrl', 'addFolder', 'rename', 'collapseGame', 'togglePanel', 'keepAwake', 'eco', 'detach', 'hide', 'update', 'diagnostic',
  'exportAccounts', 'pickImport', 'importAccounts']

const api = Object.fromEntries(channels.map((c) => [c, (arg) => ipcRenderer.invoke(c, arg)]))
for (const [name, channel] of [['onState', 'state'], ['onMetrics', 'metrics'], ['onRename', 'rename']]) {
  api[name] = (fn) => ipcRenderer.on(channel, (_e, data) => fn(data))
}

contextBridge.exposeInMainWorld('idlefox', api)
