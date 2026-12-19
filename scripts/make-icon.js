// Desenha a raposa e grava assets/icon.png (npm run icon).
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<path d="M28 20 L92 66 H164 L228 20 L236 128 L128 240 L20 128 Z" fill="#f5843c"/>
<path d="M44 52 L76 78 L46 104 Z M212 52 L180 78 L210 104 Z" fill="#5a2a14"/>
<path d="M20 128 L96 140 L128 240 Z M236 128 L160 140 L128 240 Z" fill="#fff3e8"/>
<circle cx="90" cy="122" r="12" fill="#24130a"/><circle cx="166" cy="122" r="12" fill="#24130a"/>
<path d="M108 208 H148 L128 240 Z" fill="#24130a"/></svg>`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('about:blank')
  const data = await win.webContents.executeJavaScript(`new Promise((ok, fail) => {
    const img = new Image()
    img.onerror = () => fail(new Error('svg'))
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = c.height = 256
      c.getContext('2d').drawImage(img, 0, 0)
      ok(c.toDataURL('image/png'))
    }
    img.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(svg)})
  })`)
  const out = path.join(__dirname, '..', 'assets', 'icon.png')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, Buffer.from(data.split(',')[1], 'base64'))
  app.quit()
})
