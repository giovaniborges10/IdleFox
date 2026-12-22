// O Electron não tem a caixa de digitar do navegador (window.prompt). Jogos a usam para confirmar
// ações sérias, como "digite RESETAR". Esta janela faz o papel dela.
const { BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')

const MAX_TEXT = 2000
const open = new Map() // webContents da caixa -> função que responde

ipcMain.handle('prompt:data', (event) => open.get(event.sender)?.data)
ipcMain.on('prompt:answer', (event, value) => open.get(event.sender)?.finish(typeof value === 'string' ? value : null))

// Resolve com o texto digitado, ou null se a pessoa cancelar ou fechar.
function askText({ parent, title, message, value }) {
  return new Promise((resolve) => {
    const box = new BrowserWindow({
      parent: parent?.isVisible() ? parent : undefined,
      modal: !!parent?.isVisible(),
      width: 460,
      height: 330,
      resizable: false,
      minimizable: false,
      maximizable: false,
      autoHideMenuBar: true,
      backgroundColor: '#11131f',
      title,
      webPreferences: { preload: path.join(__dirname, 'prompt-preload.js') },
    })
    const wc = box.webContents
    let done = false
    const finish = (answer) => {
      if (done) return
      done = true
      open.delete(wc)
      resolve(answer)
      if (!box.isDestroyed()) box.close()
    }
    open.set(wc, { data: { message: String(message).slice(0, MAX_TEXT), value: String(value).slice(0, MAX_TEXT) }, finish })
    box.on('closed', () => finish(null))
    // A caixa não navega nem abre nada.
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    box.loadFile(path.join(__dirname, 'ui', 'prompt.html'))
  })
}

module.exports = { askText }
