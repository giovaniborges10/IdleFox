// Roda o app de verdade com dados temporários. "seed" parte de dados da versão 1, mede a
// velocidade em segundo plano e grava saves; "verify" abre de novo, confere se voltaram e se
// a exportação foi feita; "import" e "imported" levam o arquivo para outra pasta de dados.
const { app, BrowserWindow, clipboard, desktopCapturer, dialog, session, shell, webContents } = require('electron')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { isLogin, opensOutside } = require('../links')
const { findUpdate } = require('../update')
const diagnostic = require('../diagnostic')

const phase = process.argv.at(-1)
const importing = phase.startsWith('import')
const dir = path.join(os.tmpdir(), importing ? 'idlefox-smoke-2' : 'idlefox-smoke')
const backup = path.join(os.tmpdir(), 'idlefox-smoke', 'contas.idlefox')
const PASSWORD = 'raposa-de-teste'
const messages = []
dialog.showMessageBox = async (_win, options) => { messages.push(options); return { response: 0 } }
dialog.showSaveDialog = async () => ({ canceled: false, filePath: backup })
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [backup] })
let copied = ''
clipboard.writeText = (text) => { copied = text } // não mexe na área de transferência de quem testa
Object.assign(diagnostic.TIMES, { settle: 500, cpu: 1500, trace: 1000 })
app.relaunch = () => {} // a próxima fase faz o papel do reinício
if (phase === 'import') {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'idlefox.json'), JSON.stringify({
    version: 2,
    games: [{ id: 'ccc', name: 'Jogo C', dir: path.join(__dirname, 'fixture'), entry: 'index.html',
      accounts: [{ id: 'ccc-1', name: 'Conta 1', partition: 'persist:conta-ccc-1', open: true, log: [] }] }],
  }))
}
if (phase === 'seed') {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const game = (id, name) => ({ id, name, dir: path.join(__dirname, 'fixture'), entry: 'index.html', open: true })
  fs.writeFileSync(path.join(dir, 'idlefox.json'),
    JSON.stringify({ games: [game('aaa', 'Jogo A'), game('bbb', 'Jogo B')], activeId: 'aaa', trayHintShown: true }))
}
app.setPath('userData', dir)
require('../main.js')

// Como no Ro Classic: campos em shadow DOM, sem <form>.
const LOGIN_PAGE = `<!DOCTYPE html><title>fora</title><div id="host"></div><script>
  const root = document.getElementById('host').attachShadow({ mode: 'open' })
  let quem = null
  const show = () => {
    root.innerHTML = '<input id="user" autocomplete="username"><input id="pass" type="password" autocomplete="current-password"><button id="go" type="submit">Entrar</button>'
    document.title = 'fora'
    root.querySelector('#go').onclick = async () => {
      const senha = root.querySelector('#pass').value
      const user = root.querySelector('#user').value
      if (await (await fetch('/validar?senha=' + encodeURIComponent(senha))).text() !== 'true') return
      quem = user
      root.innerHTML = '<button id="sair" type="button">Sair</button>'
      root.querySelector('#sair').onclick = show
      document.title = 'dentro'
    }
  }
  show()
</script>`

// Como no Ro Classic: o jogo em um iframe do mesmo site, que herda a janela vazia inicial.
const shellPage = (src) => `<!DOCTYPE html><style>body{margin:0}</style><script>
  const frame = document.createElement('iframe')
  frame.src = '${src}'
  frame.style.cssText = 'border:0;width:100%;height:600px;display:block'
  document.documentElement.appendChild(document.createElement('body')).appendChild(frame)
  window.inner = frame.contentWindow
</script>`
const FRAME_PAGE = `<!DOCTYPE html><style>@keyframes g{to{transform:rotate(360deg)}}i{display:block;width:20px;height:20px;animation:g 2s linear infinite}</style><i></i><div></div><script>
  window.frames_ = 0
  let pads = 0
  addEventListener('gamepadconnected', () => pads++)
  window.padHeard = () => { pads = 0; dispatchEvent(new Event('gamepadconnected')); return pads }
  const go = () => { frames_++; requestAnimationFrame(go) }
  go()
  document.querySelector('div').attachShadow({ mode: 'open' }).innerHTML = '<style>@keyframes g{to{transform:rotate(360deg)}}i{display:block;width:20px;height:20px;animation:g 2s linear infinite}</style><i></i>'
  window.states = () => [document.querySelector('i'), document.querySelector('div').shadowRoot.querySelector('i')].map((e) => e.getAnimations()[0].playState).join()
</script>`

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const readData = () => JSON.parse(fs.readFileSync(path.join(dir, 'idlefox.json'), 'utf8'))
const find = (id, partition = 'persist:games') => webContents.getAllWebContents()
  .find((w) => w.getURL().startsWith(`game://${id}/`) && w.session === session.fromPartition(partition))
const run = (id, code, partition) => find(id, partition).executeJavaScript(code)
let failed = false
const check = (label, ok, info = '') => {
  console.log(`${ok ? 'OK   ' : 'FALHA'} ${label} ${info}`)
  if (ok || failed) return
  failed = true
  app.on('will-quit', () => app.exit(1)) // já aqui: algumas fases terminam com o app saindo
}

const cpuOf = (pid) => app.getAppMetrics().find((m) => m.pid === pid).cpu.cumulativeCPUUsage

const HIDDEN_FPS = [9.5, 12]

// As animações contínuas devem manter a velocidade, seguradas por nós ou não.
async function decorations(label, id, state) {
  const a = await run(id, '({ list: decor(), now: performance.now() })')
  await wait(2000)
  const b = await run(id, '({ list: decor(), now: performance.now() })')
  const speeds = b.list.map((d, i) => (d.time - a.list[i].time) / (b.now - a.now))
  check(label, b.list.every((d) => d.state === state) && speeds.every((s) => s > 0.7 && s < 1.3),
    `${b.list.map((d) => d.state)} velocidade ${speeds.map((s) => s.toFixed(2))}`)
}

async function measure(label, id, [minFps, maxFps] = [18, Infinity]) {
  const pid = find(id).getOSProcessId()
  const cpu = cpuOf(pid)
  const read = () => run(id, '[ticks, frames, performance.now()]')
  const a = await read()
  await wait(3000)
  const b = await read()
  const seconds = (b[2] - a[2]) / 1000
  const ticks = (b[0] - a[0]) / seconds
  const fps = (b[1] - a[1]) / seconds
  check(label, ticks > 15 && fps >= minFps && fps <= maxFps, `${ticks.toFixed(1)} ticks/s (ideal 20), ${fps.toFixed(0)} fps, ${((cpuOf(pid) - cpu) / seconds * 100).toFixed(0)}% de um núcleo`)
}

// Captura só a janela do próprio app, com os jogos por cima da interface.
async function screenshot(win, name) {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1440, height: 880 } })
  const source = sources.find((s) => s.id === win.getMediaSourceId())
  if (source) fs.writeFileSync(path.join(dir, `${name}.png`), source.thumbnail.toPNG())
}

app.whenReady().then(async () => {
  try {
    await wait(2500)
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('index.html'))
    const ui = (code) => win.webContents.executeJavaScript(code)
    const count = (selector) => ui(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
    win.webContents.on('console-message', (e) => { if (e.level === 'error') check('console', false, e.message) })
    const visible = () => win.contentView.children.filter((v) => v.webContents?.getURL().startsWith('game:') && v.getVisible())

    const idb = {
      put: 'new Promise((ok, no) => { const r = indexedDB.open("banco", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => { const t = r.result.transaction("s", "readwrite"); t.objectStore("s").put("sessao", "k"); t.oncomplete = () => { r.result.close(); ok() } }; r.onerror = no })',
      get: 'new Promise((ok) => { const r = indexedDB.open("banco", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => { const q = r.result.transaction("s").objectStore("s").get("k"); q.onsuccess = () => ok(q.result) } })',
    }
    if (phase === 'import') {
      await ui('document.getElementById("import").click()')
      await wait(300)
      const submit = (password) => ui(`document.getElementById("backup-password").value = "${password}"; document.getElementById("backup-submit").click()`)
      await submit('senha-errada')
      await wait(3000)
      const error = await ui('document.getElementById("backup-error").textContent')
      check('senha errada recusada', /Senha incorreta/.test(error) && !fs.existsSync(path.join(dir, 'tarefa-pendente.json')), error)
      await screenshot(win, 'importar')
      await submit(PASSWORD)
      await wait(15_000)
      check('importar reinicia o app', false)
    } else if (phase === 'imported') {
      const data = readData()
      const accounts = data.games.flatMap((g) => g.accounts)
      const imported = data.games.find((g) => g.id === 'aaa').accounts
      check('aviso de importação', /importada/.test(messages[0]?.message), messages[0]?.message)
      check('conta que já existia continua', data.games.some((g) => g.id === 'ccc') && !!find('ccc', 'persist:conta-ccc-1'))
      check('contas chegam desligadas', imported.length === 2 && imported.every((a) => !a.open))
      check('cada conta em sua sessão', new Set(accounts.map((a) => a.partition)).size === accounts.length)
      check('configurações vieram', data.layout === 'grid')
      const [first, second] = imported
      await ui(`idlefox.select("${first.id}")`)
      await ui(`idlefox.select("${second.id}")`)
      await wait(1500)
      check('progresso veio', await run('aaa', 'localStorage.getItem("save")', first.partition) === 'ok')
      check('login separado veio', await run('aaa', 'localStorage.getItem("conta")', second.partition) === 'dois')
      check('IndexedDB veio', await run('aaa', idb.get, second.partition) === 'sessao')
      const [cookie] = await session.fromPartition(second.partition).cookies.get({ name: 'login' })
      check('cookie veio', cookie?.value === 'cookie-de-teste' && cookie.httpOnly && cookie.secure)
      check('sem sobras', !fs.existsSync(path.join(dir, 'importacao')) && !fs.existsSync(path.join(dir, 'tarefa-pendente.json')))
    } else if (phase === 'verify') {
      const content = fs.existsSync(backup) ? fs.readFileSync(backup) : Buffer.alloc(0)
      check('arquivo exportado', content.subarray(0, 8).toString() === 'IDLEFOX1', `${Math.round(content.length / 1024)} KB`)
      check('arquivo cifrado', !content.includes('cookie-de-teste') && !content.includes('Jogo A'))
      check('aviso de exportação', messages[0]?.message === 'Contas exportadas', messages[0]?.detail?.split('\n')[0])
      const extra = readData().games[0].accounts[1].partition
      const save = 'localStorage.getItem("save")'
      check('save voltou (conta migrada)', await run('aaa', save) === 'ok')
      check('save voltou (conta nova)', await run('aaa', save, extra) === 'ok')
      check('login separado voltou', await run('aaa', 'localStorage.getItem("conta")', extra) === 'dois')
      check('disposição voltou', await ui('state.layout') === 'grid' && await count('.pane') === 3)
      check('janela destacada voltou', BrowserWindow.getAllWindows().some((w) => w.getTitle() === 'Conta 1 – Jogo B'))
    } else {
      check('dados da versão 1 convertidos', await count('.group') === 2 && await count('.account .dot.on') === 2)
      check('dois jogos lado a lado', visible().length === 2 && visible()[0].getBounds().x !== visible()[1].getBounds().x)
      check('pasta do jogo isolada', await run('aaa', 'fetch("/..%2fsmoke.js").then(r => r.status)') === 403)
      await measure('jogo na tela', 'aaa')
      await ui('idlefox.focus("aaa-1")')
      await wait(500)
      check('foco mostra só um', visible().length === 1)
      await measure('jogo oculto', 'bbb', HIDDEN_FPS)
      win.minimize()
      await wait(1000)
      await measure('minimizado, jogo ativo', 'aaa', HIDDEN_FPS)
      win.restore()
      win.close()
      await wait(1000)
      check('fechar vai para a bandeja', !win.isDestroyed() && !win.isVisible())
      await measure('na bandeja', 'bbb', HIDDEN_FPS)
      win.show()
      await ui('idlefox.layout("cols2")')

      await ui('document.querySelector(\'[data-body="bbb-1"]\').parentNode.querySelector("[title^=Minimizar]").click()')
      await wait(500)
      check('minimizar tira só esse jogo da tela', visible().length === 1 && await count('.account .dot.on') === 2)
      await measure('minimizado pelo botão', 'bbb', HIDDEN_FPS)
      await ui('idlefox.select("bbb-1")')
      await wait(500)
      check('clicar na lista traz de volta', visible().length === 2)

      // Jogo mais pesado: 3 ms de trabalho por quadro.
      for (const id of ['aaa', 'bbb']) {
        await run(id, '(function work() { const t = performance.now(); while (performance.now() - t < 3); requestAnimationFrame(work) })()')
      }
      await measure('pesado, na tela, normal', 'aaa')
      await ui('idlefox.focus("aaa-1")')
      await wait(500)
      await measure('pesado, oculto, normal', 'bbb', HIDDEN_FPS)
      await decorations('animações normais na tela', 'aaa', 'running')
      await decorations('animações seguradas fora da tela', 'bbb', 'paused')
      await ui('document.getElementById("eco").click()')
      await wait(500)
      await measure('pesado, na tela, econômico', 'aaa', [25, 35])
      await decorations('animações seguradas no econômico', 'aaa', 'paused')
      const countSteps = (i) => run('aaa', `new Promise((ok) => {
        let changes = 0, last = decor()[${i}].time
        const end = performance.now() + 2000
        const look = () => {
          const now = decor()[${i}].time
          if (now !== last) changes++
          last = now
          performance.now() < end ? requestAnimationFrame(look) : ok(changes / 2)
        }
        requestAnimationFrame(look)
      })`)
      const steps = await countSteps(0)
      check('animações avançam 10 vezes por segundo no econômico', steps >= 7 && steps <= 12, `${steps}/s`)
      const layoutSteps = await countSteps(2)
      check('animações de tamanho avançam 4 vezes por segundo no econômico', layoutSteps >= 3 && layoutSteps <= 5, `${layoutSteps}/s`)
      await measure('pesado, oculto, econômico', 'bbb', [9.5, 12])
      win.minimize()
      await wait(500)
      await measure('pesado, minimizado, econômico', 'aaa', [9.5, 12])
      win.restore()
      await wait(500)
      find('aaa').reload()
      await wait(1000)
      await measure('econômico continua após recarregar', 'aaa', [25, 35])
      await ui('document.getElementById("eco").click()')
      await wait(500)
      await measure('normal de novo', 'aaa', [40, Infinity])
      await decorations('animações soltas de novo', 'aaa', 'running')
      await ui('idlefox.layout("cols2")')

      await ui('document.querySelector(".new-account").click()')
      await wait(1500)
      const account = readData().games[0].accounts[1]
      await run('aaa', 'localStorage.setItem("conta", "dois")', account.partition)
      await run('aaa', idb.put, account.partition)
      await session.fromPartition(account.partition).cookies.set({
        url: 'https://jogo.example/', name: 'login', value: 'cookie-de-teste',
        httpOnly: true, secure: true, expirationDate: Date.now() / 1000 + 86_400,
      })
      check('contas do mesmo jogo são separadas', await run('aaa', 'localStorage.getItem("conta")') === null)
      await ui(`idlefox.power("${account.id}")`)
      await wait(1000)
      check('desligar conta', !find('aaa', account.partition) && await count('.danger') === 0)
      await ui(`idlefox.select("${account.id}")`)

      check('link inválido recusado', !!(await ui('idlefox.addUrl({ url: "javascript://x" })')))
      await ui('idlefox.layout("grid")')
      await ui('idlefox.addUrl({ url: "http://127.0.0.1:9/", name: "Fora do ar" })')
      await wait(1500)
      check('erro de conexão aparece', await count('.retry') === 1)
      await screenshot(win, 'grade')
      await ui('idlefox.layout("cols2")')
      await ui('idlefox.select("aaa-1")')
      await wait(12_000)
      check('consumo aparece', /MB|GB/.test(await ui('document.querySelector(".chart b").textContent')))
      await screenshot(win, 'colunas')
      await ui('idlefox.togglePanel("left")')
      await ui('idlefox.togglePanel("right")')
      await wait(800)
      await screenshot(win, 'recolhido')
      await ui('idlefox.togglePanel("left")')
      await ui('idlefox.togglePanel("right")')

      const others = () => BrowserWindow.getAllWindows().filter((w) => w !== win)
      const before = await run('aaa', 'window.marca = 1; ticks')
      await ui('idlefox.detach("aaa-1")')
      await wait(1000)
      const [own] = others()
      check('destacar sem recarregar', own?.contentView.children.length > 0 && await run('aaa', 'window.marca === 1 && ticks') > before)
      check('título da janela', own.getTitle() === 'Conta 1 – Jogo A', own.getTitle())
      check('sai do painel central', await count('[data-body="aaa-1"]') === 0)
      const view = own.contentView.children.find((v) => v.webContents === find('aaa'))
      own.setContentSize(700, 500)
      await wait(500)
      check('jogo acompanha o tamanho da janela', view.getBounds().width === own.getContentSize()[0] && view.getBounds().height === own.getContentSize()[1])
      win.close()
      await wait(500)
      await measure('destacado, com o IdleFox na bandeja', 'aaa', [40, Infinity])
      win.show()
      await find('aaa').executeJavaScript('document.documentElement.requestFullscreen()', true)
      await wait(1000)
      check('tela cheia na janela certa', own.isFullScreen() && !win.isFullScreen(), `própria=${own.isFullScreen()} principal=${win.isFullScreen()}`)
      await run('aaa', 'document.exitFullscreen()')
      await wait(1000)
      await ui('document.getElementById("eco").click()')
      await wait(300)
      await measure('destacado, econômico', 'aaa', [25, 35])
      own.minimize()
      await wait(500)
      await measure('destacado e minimizado, econômico', 'aaa', [9.5, 12])
      own.restore()
      await ui('document.getElementById("eco").click()')
      await wait(500)
      await screenshot(win, 'destacado')
      own.close()
      await wait(1000)
      check('fechar a janela devolve o jogo', own.isDestroyed() && await count('[data-body="aaa-1"]') === 1
        && await run('aaa', 'window.marca') === 1 && visible().some((v) => v.webContents === find('aaa')))

      await ui('idlefox.detach("bbb-1")')
      await wait(500)
      await ui('idlefox.power("bbb-1")')
      await wait(1000)
      check('desligar fecha a janela', others().length === 0 && !find('bbb'))
      await ui('idlefox.select("bbb-1")')
      await wait(1000)
      await ui('idlefox.detach("bbb-1")')

      const broken = readData().games[2].accounts[0].id
      await ui(`idlefox.detach("${broken}")`)
      await wait(1000)
      const brokenWindow = others().find((w) => w.getTitle().includes('Fora do ar'))
      const logs = () => readData().games[2].accounts[0].log.length
      const logged = logs()
      await brokenWindow.webContents.executeJavaScript('document.querySelector("a").click()')
      await wait(1000)
      check('tentar de novo na janela destacada', logs() > logged && brokenWindow.webContents.getURL().endsWith('detached.html'))
      brokenWindow.close()
      await wait(500)
      await ui('idlefox.layout("cols2")')
      await ui('idlefox.select("aaa-1")')
      await wait(500)
      await ui('document.querySelector(".diagnostic").click()')
      await wait(1000)
      check('diagnóstico mostra que está medindo', await ui('document.querySelector(".diagnostic").disabled'))
      for (let i = 0; i < 60 && !copied; i++) await wait(1000)
      fs.writeFileSync(path.join(dir, 'diagnostico.txt'), copied)
      check('diagnóstico copiado', (copied.match(/^== /gm) ?? []).length === 5 && /CrRendererMain > FunctionCall/.test(copied) && /contínua visível/.test(copied))
      check('diagnóstico sem endereços nem contas', !/https?:|game:|Conta|Moedas|aaa/.test(copied))
      await wait(500)
      await decorations('ritmo volta ao normal depois', 'aaa', 'running')

      const feed = path.join(dir, 'versoes')
      fs.mkdirSync(feed)
      for (const v of ['0.1.2', '0.1.9', '0.1.10']) {
        fs.writeFileSync(path.join(feed, `IdleFox-Setup-${v}.exe`), '')
        fs.writeFileSync(path.join(feed, `IdleFox-Setup-${v}.exe.blockmap`), '')
      }
      fs.writeFileSync(path.join(feed, 'IdleFox-Setup-0.2.0.exe'), '') // ainda sendo gerado
      check('atualização: acha a mais nova pronta', findUpdate(feed, '0.1.3')?.version === '0.1.10')
      check('atualização: nada a fazer', findUpdate(feed, '0.1.10') === null && findUpdate(path.join(dir, 'nada'), '0.1.0') === null)

      // Navegador padrão: nada é aberto de verdade, só registrado.
      const ro = ['https://roclassicidle.com.br/']
      const outside = (url, popup = true) => opensOutside(url, ro, popup)
      check('regras: votação e links de fora saem', outside('https://topservers.example/vote/12') && outside('https://discord.com/invite/x')
        && outside('https://www.xtremetop100.com/in.php?site=1', false))
      check('regras: jogo, login e pagamento na mesma tela ficam', !outside('https://play.roclassicidle.com.br/votar')
        && !outside('https://accounts.google.com/o/oauth2/v2/auth?x=1') && !outside('https://discord.com/oauth2/authorize?x=1')
        && !outside('https://api.roclassicidle.com.br/social/google/iniciar') && !outside('https://pagamento.example/checkout', false)
        && isLogin('https://accounts.google.com/x'))
      const opened = []
      shell.openExternal = async (url) => { opened.push(url) }
      let sitePassword = 'segredo-de-teste'
      let attempts = 0
      const server = http.createServer((req, res) => {
        if (req.url === '/votar') return res.writeHead(302, { location: 'https://top.example/vote/9' }).end()
        if (req.url.startsWith('/validar')) {
          attempts++
          return res.end(String(new URL(req.url, 'http://x').searchParams.get('senha') === sitePassword))
        }
        res.setHeader('content-type', 'text/html')
        if (req.url === '/entrar') return res.end(LOGIN_PAGE)
        if (req.url === '/casca-entrar') return res.end(shellPage('/entrar'))
        if (req.url === '/casca') return res.end(shellPage('/quadro'))
        if (req.url === '/quadro') return res.end(FRAME_PAGE)
        res.end('<title>Site</title>ok')
      })
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
      const base = `http://127.0.0.1:${server.address().port}`
      await ui(`idlefox.addUrl({ url: "${base}/", name: "Site" })`)
      await wait(1000)
      const site = webContents.getAllWebContents().find((w) => w.getURL().startsWith(base))

      // Login automático. A senha aceita pelo site muda no meio, como se a pessoa a trocasse.
      const USER = 'raposa'
      const gameId = readData().games.at(-1).id
      const loginAccount = () => readData().games.find((g) => g.id === gameId).accounts[0]
      const loginId = loginAccount().id
      const inPage = (code) => site.mainFrame.framesInSubtree.at(-1).executeJavaScript(code) // a página de dentro, se houver
      const signed = () => inPage('document.title')
      const openLogin = async () => { await site.loadURL(`${base}/entrar`); await wait(500) }
      const clickOn = async (selector) => {
        const { x, y } = await inPage(`(() => { const r = root.querySelector('${selector}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
        site.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
        site.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      }
      const type = (password) => inPage(`root.querySelector('#user').value = '${USER}'; root.querySelector('#pass').value = '${password}'; 0`)
      const asked = () => messages.filter((m) => /Entrar sozinho/.test(m.message)).length

      await openLogin()
      await type('errada')
      await clickOn('#go')
      await wait(21_500)
      check('login: senha errada não é oferecida', asked() === 0)
      await type(sitePassword)
      await clickOn('#go')
      await wait(3500)
      check('login: oferece salvar depois de entrar', asked() === 1 && await signed() === 'dentro')
      check('login: senha cifrada no disco', Object.keys(loginAccount().logins ?? {}).join() === base
        && !fs.readFileSync(path.join(dir, 'idlefox.json'), 'utf8').includes(sitePassword))
      await openLogin()
      await wait(5000)
      check('login: entra sozinho', await signed() === 'dentro' && await inPage('quem') === USER)
      await wait(1000)
      check('login: registra no histórico', loginAccount().log.at(-1).text === 'entrou sozinho')
      await clickOn('#sair')
      await wait(4000)
      check('login: respeita quem saiu', await signed() === 'fora')
      await site.loadURL(`${base.replace('127.0.0.1', 'localhost')}/entrar`)
      await wait(4000)
      check('login: não preenche em outro endereço', await signed() === 'fora' && await inPage('root.querySelector("#pass").value') === '')
      sitePassword = 'senha-trocada'
      attempts = 0
      for (let i = 0; i < 3; i++) { await openLogin(); await wait(i < 2 ? 24_000 : 4000) }
      check('login: para depois de 2 falhas', attempts === 2 && Object.values(loginAccount().logins)[0].auto === false, `${attempts} tentativas`)

      // Tudo de novo com o jogo dentro de um iframe.
      messages.length = 0
      await site.loadURL(`${base}/casca-entrar`)
      await wait(1500)
      await type(sitePassword)
      await clickOn('#go')
      await wait(3500)
      check('iframe: oferece atualizar o login', messages.some((m) => /Atualizar o login/.test(m.message)) && await signed() === 'dentro')
      attempts = 0
      await site.loadURL(`${base}/casca-entrar`)
      await wait(5000)
      check('iframe: entra sozinho, uma vez só', await signed() === 'dentro' && attempts === 1, `${attempts} tentativas`)

      await site.loadURL(`${base}/casca`)
      const rate = async () => {
        await wait(1200)
        const before = await inPage('frames_')
        const start = performance.now()
        await wait(2000)
        return (await inPage('frames_') - before) / ((performance.now() - start) / 1000)
      }
      const setEco = (on) => ui(`idlefox.eco(${on})`)
      await setEco(false)
      const free = await rate()
      const freeStates = await inPage('states()')
      const padsHeard = [await inPage('padHeard()')]
      await setEco(true)
      const eco = await rate()
      const ecoStates = await inPage('states()')
      padsHeard.push(await inPage('padHeard()'))
      await site.reload()
      await wait(1000)
      const reloaded = await rate()
      padsHeard.push(await inPage('padHeard()'))
      await setEco(false)
      await wait(300)
      padsHeard.push(await inPage('padHeard()'))
      check('iframe: econômico não procura controles', padsHeard.join() === '1,0,0,1', padsHeard.join())
      check('iframe: econômico limita os quadros', free > 45 && eco > 20 && eco < 35 && reloaded > 20 && reloaded < 35, `${free.toFixed(0)}, ${eco.toFixed(0)} e ${reloaded.toFixed(0)} fps`)
      check('iframe: econômico segura as animações', freeStates === 'running,running' && ecoStates === 'paused,paused', `${freeStates} | ${ecoStates}`)
      await site.loadURL(`${base}/`)
      await wait(500)

      // Caixa de digitar (window.prompt), que o Electron não tem. Também dentro de um iframe.
      const answerPrompt = async (code, reply) => {
        const before = new Set(BrowserWindow.getAllWindows())
        const pending = site.mainFrame.framesInSubtree.at(-1).executeJavaScript(code)
        let box
        for (let i = 0; i < 50 && !box; i++) {
          await wait(100)
          box = BrowserWindow.getAllWindows().find((w) => !before.has(w))
        }
        if (!box) return 'sem caixa'
        await wait(500)
        const shown = await box.webContents.executeJavaScript('document.getElementById("message").textContent + "|" + document.getElementById("value").value')
        await box.webContents.executeJavaScript(reply)
        return `${shown} -> ${JSON.stringify(await pending)}`
      }
      check('caixa de digitar: responde', await answerPrompt('prompt("Digite <b>RESETAR</b>", "x")',
        'document.getElementById("value").value = "RESETAR"; document.getElementById("form").requestSubmit()') === 'Digite <b>RESETAR</b>|x -> "RESETAR"')
      check('caixa de digitar: cancelar', await answerPrompt('prompt("Tem certeza?")',
        'document.getElementById("cancel").click()') === 'Tem certeza?| -> null')
      await site.loadURL(`${base}/casca`)
      await wait(800)
      check('caixa de digitar: dentro de iframe', (await answerPrompt('prompt("dentro")',
        'document.getElementById("value").value = "ok"; document.getElementById("form").requestSubmit()')).endsWith('-> "ok"'))
      await site.loadURL(`${base}/`)
      await wait(500)

      const windows = BrowserWindow.getAllWindows().length
      const click = async (code) => {
        opened.length = 0
        await site.executeJavaScript(`${code}; 0`, true)
        await wait(800)
        return opened.join()
      }
      check('voto em nova janela', await click('window.open("https://top.example/vote/1")') === 'https://top.example/vote/1')
      check('voto em janela vazia', await click('w = window.open("about:blank"); w.location.href = "https://top.example/vote/2"') === 'https://top.example/vote/2')
      check('voto por redirecionamento', await click('window.open("/votar")') === 'https://top.example/vote/9')
      check('voto na mesma tela', await click('location.href = "https://top.example/vote/3"') === 'https://top.example/vote/3' && site.getURL() === `${base}/`)
      check('não sobra janela em branco', BrowserWindow.getAllWindows().length === windows)
      check('login continua no app', await click('window.open("/login")') === '' && BrowserWindow.getAllWindows().length === windows + 1)
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/login')).close()
      await ui(`idlefox.power("${readData().games.at(-1).accounts[0].id}")`)
      await wait(800)
      server.close()
      await ui(`idlefox.hide("${readData().games.at(-1).accounts[0].id}")`)
      await ui('idlefox.layout("grid")')

      await ui('document.getElementById("export").click()')
      await ui('document.getElementById("backup-password").value = "' + PASSWORD + '"; document.getElementById("backup-repeat").value = "outra-senha"; document.getElementById("backup-submit").click()')
      await wait(300)
      check('senhas diferentes recusadas', /não são iguais/.test(await ui('document.getElementById("backup-error").textContent')))
      await screenshot(win, 'exportar')
      await ui('document.getElementById("backup-repeat").value = "' + PASSWORD + '"; document.getElementById("backup-submit").click()')
      await wait(15_000)
      check('exportar reinicia o app', false)
    }
  } catch (err) {
    check('execução', false, err.stack)
  }
  app.quit()
})
