const { app, BrowserWindow, WebContentsView, clipboard, Menu, Tray, dialog, ipcMain, net,
  powerSaveBlocker, protocol, screen, session, shell } = require('electron')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { Store } = require('./store')
const { isLogin, opensOutside } = require('./links')
const { findUpdate, runInstaller } = require('./update')
const { prepareExport, prepareImport, runPendingJob } = require('./backup')
const { runDiagnostic } = require('./diagnostic')
const { setupLogins, loginMenu } = require('./login')
const { askText } = require('./prompt')
const { improveWithClaude, stopWatching } = require('./claude')
const { version, updateDir } = require('./package.json')

const ICON = path.join(__dirname, 'assets', 'icon.png')
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write'])
const CAPACITY = { single: 1, cols2: 2, cols3: 3, grid: 4 }
const METRICS_MS = 2000
const SAMPLE_MS = 10_000
const MAX_SAMPLES = 360 // uma hora
const MAX_LOG = 30
const UPDATE_CHECK_MS = 60_000

// Intervalo mínimo entre quadros dos jogos. Fora da tela não vai além de 90 ms porque
// motores comuns (como o Pixi) descartam o tempo que passa de 100 ms por quadro.
const PACE_NORMAL = { interval: 0, hidden: false, hold: 'none' }
const PACE_ECO = { interval: 33, hidden: false, hold: 'step' }
const PACE_HIDDEN = { interval: 90, hidden: true, hold: 'step' }

// Idle precisa rodar em velocidade normal mesmo fora da tela.
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

// Jogos em pasta local usam game://<id>/ em vez de file://, para que módulos JS
// funcionem e cada jogo tenha seu próprio save.
protocol.registerSchemesAsPrivileged([{
  scheme: 'game',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
}])

let store, win, tray
let quitting = false
let readyToQuit = false
let focusMode = false
let fullscreenId = null
let blockerId = null
let update = null // { version, file } quando há versão nova
let installOnQuit = false
let relaunchOnQuit = false
let diagnosticPace = null // ritmo forçado durante o diagnóstico
let diagnosing = false
let importFile = null // escolhido, esperando a senha
let placement = new Map() // id da conta -> retângulo medido pela interface
const running = new Map() // id da conta -> { view, window (se destacada), error, startedAt, samples }
const gameSessions = new Map() // partição -> sessão

const findGame = (id) => store.data.games.find((g) => g.id === id)
function findAccount(id) {
  for (const game of store.data.games) {
    const account = game.accounts.find((a) => a.id === id)
    if (account) return { game, account }
  }
  return null
}

// ---------- Estado da interface ----------

function visibleSlots() {
  const { activeId, slots } = store.data
  return focusMode && activeId ? [activeId] : slots
}

function pushState() {
  if (!win || win.isDestroyed()) return
  for (const [id, entry] of running) entry.window?.setTitle(windowTitle(id))
  const { games, activeId, layout, leftCollapsed, rightCollapsed, keepAwake, eco } = store.data
  win.webContents.send('state', {
    activeId, layout, leftCollapsed, rightCollapsed, keepAwake, eco, focusMode,
    version,
    update: update?.version ?? null,
    diagnosing,
    slots: visibleSlots(),
    games: games.map(({ id, name, icon, collapsed, accounts }) => ({
      id, name, icon, collapsed: !!collapsed,
      accounts: accounts.map((a) => ({
        id: a.id,
        name: a.name,
        muted: !!a.muted,
        detached: !!running.get(a.id)?.window,
        log: a.log.slice(-10).reverse(),
        running: running.has(a.id),
        startedAt: running.get(a.id)?.startedAt ?? null,
        error: running.get(a.id)?.error ?? null,
      })),
    })),
  })
}

function placeViews() {
  if (!win || win.isDestroyed()) return
  const { width, height } = win.getContentBounds()
  for (const [id, entry] of running) {
    const { view, error } = entry
    if (entry.window) {
      const [w, h] = entry.window.getContentSize()
      view.setBounds({ x: 0, y: 0, width: w, height: h })
      view.setVisible(!error)
      entry.onScreen = !error
      continue
    }
    const rect = fullscreenId === id ? { x: 0, y: 0, width, height } : placement.get(id)
    const visible = !!rect && !error && (!fullscreenId || fullscreenId === id)
    if (visible) view.setBounds(rect)
    view.setVisible(visible)
    entry.onScreen = visible
  }
  updatePace()
}

// ---------- Ritmo dos jogos ----------
// Fora da tela, sempre o mínimo. Na tela, depende do modo econômico.

function paceFor(entry) {
  if (!entry) return PACE_NORMAL
  const host = entry.window ?? win
  const windowShown = host.isVisible() && !host.isMinimized()
  if (!entry.onScreen || !windowShown) return PACE_HIDDEN
  return diagnosticPace ?? (store.data.eco ? PACE_ECO : PACE_NORMAL)
}

function updatePace() {
  for (const entry of running.values()) {
    const pace = paceFor(entry)
    if (entry.pace === pace || entry.view.webContents.isDestroyed()) continue
    entry.pace = pace
    for (const frame of entry.view.webContents.mainFrame.framesInSubtree) frame.send('pace', pace)
  }
}

// A interface mede onde cada jogo deve aparecer e avisa aqui.
function setPlacement(rects) {
  placement = new Map(rects
    .filter((r) => r.width > 0 && r.height > 0)
    .map(({ id, x, y, width, height }) => [id, {
      x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
    }]))
  placeViews()
}

function saveAndPush() {
  store.save()
  pushState()
}

function log(account, text) {
  account.log.push({ at: Date.now(), text })
  account.log = account.log.slice(-MAX_LOG)
}

// ---------- Sessões: uma por conta ----------

function getGameSession(partition) {
  if (gameSessions.has(partition)) return gameSessions.get(partition)
  const ses = session.fromPartition(partition)
  gameSessions.set(partition, ses)
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
  ses.protocol.handle('game', serveLocalGame)
  ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'login-preload.js') })
  return ses
}

function serveLocalGame(request) {
  const { hostname, pathname } = new URL(request.url)
  const dir = findGame(hostname)?.dir
  if (!dir) return new Response('Jogo não encontrado', { status: 404 })
  let file
  try {
    file = path.resolve(dir, `.${decodeURIComponent(pathname)}`)
  } catch {
    return new Response('Endereço inválido', { status: 400 })
  }
  const relative = path.relative(dir, file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return new Response('Acesso negado', { status: 403 })
  }
  return net.fetch(pathToFileURL(file).href, { headers: request.headers })
    .catch(() => new Response('Arquivo não encontrado', { status: 404 }))
}

const popupOpeners = new WeakMap() // janela aberta por um jogo -> quem a abriu
const loginPopups = new WeakSet()

function gameUrls(wc) {
  let root = wc
  while (popupOpeners.has(root)) root = popupOpeners.get(root)
  for (const [id, entry] of running) {
    if (entry.view.webContents === root) return [findAccount(id)?.game.url, root.getURL()].filter(Boolean)
  }
  return []
}

function openInBrowser(url) {
  shell.openExternal(url).catch((err) => console.error('Não foi possível abrir o navegador:', err.message))
}

// Vale para os jogos e para as janelas que eles abrem (login, por exemplo).
app.on('web-contents-created', (_e, wc) => {
  if (![...gameSessions.values()].includes(wc.session)) return
  wc.setWindowOpenHandler(({ url, postBody }) => {
    if (!/^(https?:|about:blank)/.test(url)) return { action: 'deny' }
    if (!postBody && opensOutside(url, gameUrls(wc), true)) {
      openInBrowser(url)
      return { action: 'deny' }
    }
    return { action: 'allow', overrideBrowserWindowOptions: { width: 900, height: 720, autoHideMenuBar: true, icon: ICON } }
  })
  wc.on('did-create-window', (child) => popupOpeners.set(child.webContents, wc))

  const onNavigate = (details) => {
    if (!details.isMainFrame) return
    const { url } = details
    if (!/^(https?|game):/.test(url)) return details.preventDefault()
    const popup = popupOpeners.has(wc)
    if (isLogin(url)) loginPopups.add(wc)
    // Uma janela de login pode passar por outros sites até voltar ao jogo.
    if ((popup && loginPopups.has(wc)) || !opensOutside(url, gameUrls(wc), popup)) return
    details.preventDefault()
    openInBrowser(url)
    // A janela só serviu de passagem: não deixa uma em branco para trás.
    if (popup && /^(about:blank)?$/.test(wc.getURL())) {
      setImmediate(() => { if (!wc.isDestroyed()) wc.close() })
    }
  }
  wc.on('will-navigate', onNavigate)
  wc.on('will-redirect', onNavigate)
  // "Deseja sair da página?" bloquearia fechar e recarregar sem mostrar nada.
  wc.on('will-prevent-unload', (event) => event.preventDefault())
})

// ---------- Ligar e desligar contas ----------

const startUrl = (game) => game.dir
  ? `game://${game.id}/${encodeURIComponent(game.entry)}`
  : game.url

function load(wc, url) {
  // Falhas chegam por did-fail-load; aqui só evitamos a rejeição sem tratamento.
  wc.loadURL(url).catch(() => {})
}

function startAccount(id) {
  const found = findAccount(id)
  if (!found || running.has(id)) return
  const { game, account } = found
  const ses = getGameSession(account.partition)
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      backgroundThrottling: false,
      sandbox: true,
      preload: path.join(__dirname, 'game-preload.js'),
      nodeIntegrationInSubFrames: true, // só para o preload valer também em iframes (o sandbox continua)
    },
  })
  const wc = view.webContents
  const entry = { view, error: null, startedAt: Date.now(), samples: [] }
  running.set(id, entry)
  account.open = true
  log(account, 'ligada')
  wc.setAudioMuted(!!account.muted)

  const setError = (message, logText) => {
    if (entry.error === message) return
    entry.error = message
    if (logText) log(account, logText)
    placeViews()
    saveAndPush()
  }

  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) setError(null)
  })
  wc.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      setError(`Não foi possível abrir o jogo (${description || code}).`, 'falha ao abrir o jogo')
    }
  })
  wc.on('render-process-gone', (_e, { reason }) => {
    if (reason !== 'clean-exit') setError('O jogo travou e foi encerrado.', 'o jogo travou')
  })
  wc.on('page-title-updated', (_e, title) => {
    if (!game.autoName || !title) return
    game.name = title.slice(0, 60)
    game.autoName = false
    saveAndPush()
  })
  wc.on('page-favicon-updated', (_e, urls) => saveIcon(game, ses, urls[0]))
  wc.on('focus', () => {
    if (store.data.activeId === id || !(entry.window || visibleSlots().includes(id))) return
    store.data.activeId = id
    saveAndPush()
  })
  wc.on('enter-html-full-screen', () => { if (!entry.window) fullscreenId = id; placeViews() })
  wc.on('leave-html-full-screen', () => { fullscreenId = null; placeViews() })
  wc.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F5') reloadAccount(id)
  })
  wc.on('destroyed', () => {
    if (running.get(id) !== entry) return
    running.delete(id)
    if (quitting) return
    const host = entry.window ?? win
    if (!host.isDestroyed()) host.contentView.removeChildView(view)
    entry.window?.destroy()
    account.detached = false
    if (fullscreenId === id) fullscreenId = null
    account.open = false
    log(account, 'desligada')
    placeViews()
    saveAndPush()
  })

  win.contentView.addChildView(view)
  view.setVisible(false) // aparece quando a interface informar o lugar
  load(wc, startUrl(game))
  if (account.detached) openDetachedWindow(id) // estava destacada ao sair do app
  placeViews()
}

// Desliga dando ao jogo a chance de salvar (beforeunload/pagehide).
function stopAccount(id, timeout = 3000) {
  const entry = running.get(id)
  if (!entry) return Promise.resolve()
  const wc = entry.view.webContents
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!wc.isDestroyed()) wc.close()
      resolve()
    }, timeout)
    wc.once('destroyed', () => { clearTimeout(timer); resolve() })
    wc.close({ waitForBeforeUnload: true })
  })
}

function togglePower(id) {
  if (running.has(id)) return stopAccount(id)
  startAccount(id)
  saveAndPush()
}

function reloadAccount(id) {
  const entry = running.get(id)
  if (!entry) return
  const { game, account } = findAccount(id)
  log(account, 'recarregada')
  if (entry.error) load(entry.view.webContents, startUrl(game))
  else entry.view.webContents.reload()
  saveAndPush()
}

// Os arquivos do jogo mudaram (o Claude salvou): as contas ligadas mostram a nova versão.
function reloadGame(gameId) {
  findGame(gameId)?.accounts.forEach((a) => reloadAccount(a.id))
}

function goHome(id) {
  const entry = running.get(id)
  if (entry) load(entry.view.webContents, startUrl(findAccount(id).game))
}

function toggleMute(id) {
  const { account } = findAccount(id)
  account.muted = !account.muted
  running.get(id)?.view.webContents.setAudioMuted(account.muted)
  saveAndPush()
}

// ---------- Janela própria ----------

function windowTitle(id) {
  const { game, account } = findAccount(id)
  return `${account.name} – ${game.name}`
}

// Usa a última posição; se o monitor dela não existe mais, deixa o sistema escolher.
function detachedBounds(id) {
  const saved = findAccount(id).account.windowBounds
  if (saved) {
    const area = screen.getDisplayMatching(saved).workArea
    const reachable = saved.x < area.x + area.width - 80 && saved.x + saved.width > area.x + 80
      && saved.y >= area.y - 10 && saved.y < area.y + area.height - 40
    return reachable ? saved : { width: saved.width, height: saved.height }
  }
  const pane = placement.get(id)
  return { width: pane?.width ?? 900, height: pane?.height ?? 640 }
}

// Move o jogo, já rodando, para uma janela só dele. Nada é recarregado.
function openDetachedWindow(id) {
  const entry = running.get(id)
  const { account } = findAccount(id)
  const window = new BrowserWindow({
    ...detachedBounds(id),
    minWidth: 320,
    minHeight: 240,
    title: windowTitle(id),
    icon: ICON,
    backgroundColor: '#0c0e18',
    alwaysOnTop: !!account.onTop,
  })
  window.on('page-title-updated', (e) => e.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (e) => {
    e.preventDefault()
    reloadAccount(id) // o único link da página é "Tentar de novo"
  })
  window.loadFile(path.join(__dirname, 'ui', 'detached.html'))
  for (const event of ['resize', 'move']) {
    window.on(event, () => { account.windowBounds = window.getNormalBounds() })
  }
  window.on('resize', placeViews)
  for (const event of ['minimize', 'restore', 'show', 'hide']) window.on(event, updatePace)
  window.on('focus', () => entry.view.webContents.focus())
  // Fechar a janela devolve o jogo ao IdleFox, sem desligar.
  window.on('close', () => { if (!quitting) attachAccount(id) })

  if (fullscreenId === id) fullscreenId = null
  win.contentView.removeChildView(entry.view)
  window.contentView.addChildView(entry.view)
  entry.window = window
  account.detached = true
}

function detachAccount(id) {
  const entry = running.get(id)
  if (!entry || entry.window) return
  openDetachedWindow(id)
  store.data.slots = store.data.slots.filter((s) => s !== id)
  store.data.activeId = id
  focusMode = false
  placeViews()
  saveAndPush()
}

function attachAccount(id) {
  const entry = running.get(id)
  if (!entry?.window) return
  const { window, view } = entry
  window.contentView.removeChildView(view)
  entry.window = null
  findAccount(id).account.detached = false
  view.setVisible(false) // aparece quando a interface informar o lugar
  win.contentView.addChildView(view)
  selectAccount(id)
  window.destroy()
}

function toggleDetached(id) {
  if (running.get(id)?.window) attachAccount(id)
  else detachAccount(id)
}

function toggleOnTop(id) {
  const { account } = findAccount(id)
  account.onTop = !account.onTop
  running.get(id)?.window?.setAlwaysOnTop(account.onTop)
  store.save()
}

function raise(window) {
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

// ---------- Disposição na tela ----------

function selectAccount(id) {
  if (!findAccount(id)) return
  const detachedWindow = running.get(id)?.window
  if (detachedWindow) {
    store.data.activeId = id
    focusMode = false
    saveAndPush()
    raise(detachedWindow)
    return
  }
  const { slots, activeId, layout } = store.data
  if (!slots.includes(id)) {
    if (slots.length < CAPACITY[layout]) slots.push(id)
    else slots[Math.max(0, slots.indexOf(activeId))] = id
  }
  store.data.activeId = id
  startAccount(id)
  saveAndPush()
  running.get(id)?.view.webContents.focus()
}

function setLayout(layout) {
  if (!(layout in CAPACITY)) return
  const { activeId, slots } = store.data
  const candidates = [...slots, ...running.keys()]
  const unique = [...new Set(candidates)].filter((id) => findAccount(id) && !running.get(id)?.window)
  let next = unique.slice(0, CAPACITY[layout])
  if (activeId && !next.includes(activeId) && !running.get(activeId)?.window) next = [activeId, ...next.slice(0, CAPACITY[layout] - 1)]
  Object.assign(store.data, { layout, slots: next })
  focusMode = false
  saveAndPush()
}

function toggleFocus(id) {
  if (running.get(id)?.window) return
  const turnOn = !focusMode
  if (id) store.data.activeId = id
  focusMode = turnOn
  saveAndPush()
}

function hideSlot(id) {
  const { slots, activeId } = store.data
  store.data.slots = slots.filter((s) => s !== id)
  if (activeId === id) store.data.activeId = store.data.slots[0] ?? null
  focusMode = false
  saveAndPush()
}

// ---------- Jogos e contas ----------

async function saveIcon(game, ses, url) {
  if (!url || game.iconUrl === url) return
  try {
    const res = await ses.fetch(url)
    const type = res.headers.get('content-type') || 'image/x-icon'
    const body = Buffer.from(await res.arrayBuffer())
    if (!res.ok || !type.startsWith('image/') || body.length > 300_000) return
    game.icon = `data:${type};base64,${body.toString('base64')}`
    game.iconUrl = url
    saveAndPush()
  } catch { /* sem ícone: a interface mostra a inicial do nome */ }
}

function addAccount(gameId) {
  const game = findGame(gameId)
  if (!game) return
  const names = new Set(game.accounts.map((a) => a.name))
  let n = 1
  while (names.has(`Conta ${n}`)) n++
  const id = randomUUID()
  game.accounts.push({ id, name: `Conta ${n}`, partition: `persist:conta-${id}`, open: true, muted: false, log: [] })
  game.collapsed = false
  selectAccount(id)
}

function addGame(fields) {
  const game = { id: randomUUID(), icon: null, accounts: [], ...fields }
  store.data.games.push(game)
  addAccount(game.id)
}

function addByUrl({ url, name }) {
  let parsed
  try {
    const text = String(url).trim()
    parsed = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return 'Esse link não parece válido.'
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return 'Use um link http ou https.'
  const custom = String(name || '').trim().slice(0, 60)
  addGame({ url: parsed.href, name: custom || parsed.hostname, autoName: !custom })
  return null
}

async function addByFolder() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Escolha o arquivo HTML que abre o jogo',
    properties: ['openFile'],
    filters: [{ name: 'Página do jogo', extensions: ['html', 'htm'] }],
  })
  if (canceled) return
  const dir = path.dirname(filePaths[0])
  addGame({ dir, entry: path.basename(filePaths[0]), name: path.basename(dir) || 'Jogo', autoName: false })
}

async function confirmRemoval(message) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Remover', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    message,
    detail: 'O login e o progresso guardados neste app serão apagados. O que o jogo salva no servidor dele não muda.',
  })
  return response === 0
}

async function deleteAccount(id) {
  const { game, account } = findAccount(id)
  await stopAccount(id)
  game.accounts = game.accounts.filter((a) => a.id !== id)
  if (store.data.slots.includes(id) || store.data.activeId === id) hideSlot(id)
  else saveAndPush()
  const ses = getGameSession(account.partition)
  if (account.partition !== 'persist:games') await ses.clearStorageData()
  else if (game.url) {
    // Partição antiga, dividida com outros jogos: limpa só este site.
    await ses.clearStorageData({ origin: new URL(game.url).origin })
  }
}

async function removeAccount(id) {
  const { game, account } = findAccount(id)
  if (await confirmRemoval(`Remover "${account.name}" de ${game.name}?`)) await deleteAccount(id)
}

async function removeGame(id) {
  const game = findGame(id)
  const count = game.accounts.length
  if (!(await confirmRemoval(`Remover "${game.name}" e ${count === 1 ? 'a conta dele' : `as ${count} contas dele`}?`))) return
  for (const account of [...game.accounts]) await deleteAccount(account.id)
  stopWatching(id)
  store.data.games = store.data.games.filter((g) => g.id !== id)
  saveAndPush()
}

function startRename(id) {
  win.webContents.focus()
  win.webContents.send('rename', id)
}

function showAccountMenu(id) {
  const found = findAccount(id)
  if (!found) return
  const on = running.has(id)
  const detached = !!running.get(id)?.window
  Menu.buildFromTemplate([
    { label: on ? 'Desligar' : 'Ligar', click: () => togglePower(id) },
    { label: 'Recarregar', enabled: on, click: () => reloadAccount(id) },
    { label: 'Silenciar', type: 'checkbox', checked: !!found.account.muted, click: () => toggleMute(id) },
    { label: detached ? 'Voltar para o IdleFox' : 'Destacar em janela própria', enabled: on, click: () => toggleDetached(id) },
    ...(detached ? [{ label: 'Janela sempre visível', type: 'checkbox', checked: !!found.account.onTop, click: () => toggleOnTop(id) }] : []),
    { label: 'Minimizar (continua rodando)', enabled: store.data.slots.includes(id), click: () => hideSlot(id) },
    { type: 'separator' },
    ...loginMenu(found.account, saveAndPush),
    { type: 'separator' },
    { label: 'Renomear', click: () => startRename(id) },
    { label: 'Remover conta…', click: () => removeAccount(id) },
  ]).popup({ window: win })
}

function showGameMenu(id) {
  const game = findGame(id)
  if (!game) return
  const each = (fn) => () => { game.accounts.forEach((a) => fn(a.id)); saveAndPush() }
  Menu.buildFromTemplate([
    { label: 'Nova conta', click: () => addAccount(id) },
    { label: 'Ligar todas', click: each(startAccount) },
    { label: 'Desligar todas', click: each((a) => stopAccount(a)) },
    { type: 'separator' },
    game.dir
      ? { label: 'Melhorar com o Claude…', click: () => improveWithClaude({ parent: win, game, reloadGame }) }
      : { label: 'Melhorar com o Claude (só jogos com arquivos no PC)', enabled: false },
    { type: 'separator' },
    { label: 'Renomear', click: () => startRename(id) },
    { label: 'Remover jogo…', click: () => removeGame(id) },
  ]).popup({ window: win })
}

// ---------- Consumo e tempo ligado ----------

function startMetrics() {
  let lastSample = 0
  let lastTick = Date.now()
  let ticks = 0
  setInterval(() => {
    if (quitting) return
    const now = Date.now()
    const day = new Date(now).toDateString()
    // Depois de o PC suspender, o intervalo é enorme e não conta como tempo ligado.
    const elapsed = Math.min(now - lastTick, METRICS_MS * 3)
    lastTick = now
    const processes = new Map(app.getAppMetrics().map((m) => [m.pid, {
      mb: (m.memory.privateBytes ?? m.memory.workingSetSize) / 1024,
      cpu: m.cpu.percentCPUUsage,
    }]))
    const takeSample = now - lastSample >= SAMPLE_MS
    if (takeSample) lastSample = now
    const total = { mb: 0, cpu: 0 }
    for (const p of processes.values()) { total.mb += p.mb; total.cpu += p.cpu }

    const accounts = {}
    for (const { accounts: list } of store.data.games) {
      for (const account of list) {
        const entry = running.get(account.id)
        if (account.usage?.day !== day) account.usage = { day, ms: 0 }
        if (!entry) { accounts[account.id] = { today: account.usage.ms }; continue }
        account.usage.ms += elapsed
        // Um jogo pode usar mais de um processo, por causa de iframes de outros sites.
        const pids = new Set(entry.view.webContents.mainFrame.framesInSubtree.map((f) => f.osProcessId))
        const use = { mb: 0, cpu: 0 }
        for (const pid of pids) {
          use.mb += processes.get(pid)?.mb ?? 0
          use.cpu += processes.get(pid)?.cpu ?? 0
        }
        if (takeSample) {
          entry.samples.push(use)
          if (entry.samples.length > MAX_SAMPLES) entry.samples.shift()
        }
        accounts[account.id] = { ...use, today: account.usage.ms }
      }
    }
    if (++ticks % 30 === 0) {
      store.save()
      // Grava em disco de tempos em tempos, caso o PC desligue de repente.
      for (const ses of gameSessions.values()) ses.flushStorageData()
    }
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized()) return
    win.webContents.send('metrics', {
      total, accounts, activeId: store.data.activeId, samples: running.get(store.data.activeId)?.samples ?? [],
    })
  }, METRICS_MS)
}

function applyKeepAwake() {
  if (store.data.keepAwake && blockerId === null) {
    blockerId = powerSaveBlocker.start('prevent-app-suspension')
  } else if (!store.data.keepAwake && blockerId !== null) {
    powerSaveBlocker.stop(blockerId)
    blockerId = null
  }
}

// ---------- Atualização ----------

function checkUpdate() {
  const found = findUpdate(updateDir, version)
  if (found?.version === update?.version) return
  update = found
  pushState()
}

function installUpdate() {
  checkUpdate()
  if (!update) return
  installOnQuit = true
  app.quit()
}

// ---------- Diagnóstico ----------

async function copyDiagnostic() {
  if (diagnosing) return
  const onScreen = [...running].filter(([, entry]) => paceFor(entry) !== PACE_HIDDEN)
  if (!onScreen.length) {
    dialog.showMessageBox(win, { type: 'info', message: 'Deixe pelo menos um jogo na tela para medir.', buttons: ['OK'] })
    return
  }
  diagnosing = true
  pushState()
  try {
    const report = await runDiagnostic({
      version,
      targets: onScreen.map(([id, { view }]) => {
        const { width, height } = view.getBounds()
        return { name: findAccount(id).game.name, webContents: view.webContents, size: `${width}x${height}` }
      }),
      setPace: (pace) => { diagnosticPace = pace; updatePace() },
    })
    clipboard.writeText(report)
    dialog.showMessageBox(win, { type: 'info', message: 'Diagnóstico copiado', detail: 'Cole onde quiser com Ctrl+V. Ele só tem medições, sem dados das suas contas.', buttons: ['OK'] })
  } catch (err) {
    dialog.showMessageBox(win, { type: 'error', message: 'Não foi possível concluir o diagnóstico', detail: err.message, buttons: ['OK'] })
  } finally {
    diagnosing = false
    pushState()
  }
}

// ---------- Exportar e importar contas ----------

const BACKUP_FILTER = [{ name: 'Backup do IdleFox', extensions: ['idlefox'] }]
const MIN_PASSWORD = 8

function restart() {
  relaunchOnQuit = true
  app.quit()
}

// Os dois devolvem uma mensagem de erro ou null.
async function exportAccounts({ password }) {
  if (String(password).length < MIN_PASSWORD) return `Use uma senha com pelo menos ${MIN_PASSWORD} caracteres.`
  const day = new Date().toLocaleDateString('sv-SE') // AAAA-MM-DD
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Exportar contas e configurações',
    defaultPath: path.join(app.getPath('documents'), `IdleFox-${day}.idlefox`),
    filters: BACKUP_FILTER,
  })
  if (canceled) return null
  await prepareExport(app.getPath('userData'), filePath, String(password))
  restart()
  return null
}

async function pickImport() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Importar contas e configurações',
    properties: ['openFile'],
    filters: BACKUP_FILTER,
  })
  importFile = canceled ? null : filePaths[0]
  return importFile && path.basename(importFile)
}

async function importAccounts({ password }) {
  if (!importFile) return 'Escolha o arquivo de novo.'
  const error = await prepareImport(app.getPath('userData'), importFile, String(password))
  if (!error) restart()
  return error
}

// ---------- Aplicativo ----------

function showWindow() {
  if (win && !win.isDestroyed()) raise(win)
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 880,
    minWidth: 960,
    minHeight: 600,
    title: 'IdleFox',
    icon: ICON,
    backgroundColor: '#0c0e18',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('did-finish-load', pushState)
  win.on('resize', placeViews)
  for (const event of ['minimize', 'restore', 'show', 'hide']) win.on(event, updatePace)
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
    if (!store.data.trayHintShown) {
      tray.displayBalloon({
        title: 'O IdleFox continua rodando',
        content: 'Seus jogos seguem ativos. Para encerrar, clique com o botão direito na raposa e escolha Sair.',
      })
      store.data.trayHintShown = true
      store.save()
    }
  })
  win.on('session-end', () => {
    for (const ses of gameSessions.values()) ses.flushStorageData()
  })
  win.loadFile(path.join(__dirname, 'ui', 'index.html'))
}

function createTray() {
  tray = new Tray(ICON)
  tray.setToolTip('IdleFox')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir IdleFox', click: showWindow },
    { type: 'separator' },
    { label: 'Sair', click: () => app.quit() },
  ]))
  tray.on('click', showWindow)
}

function setupIpc() {
  const handlers = {
    place: setPlacement,
    select: selectAccount,
    power: togglePower,
    reload: reloadAccount,
    home: goHome,
    mute: toggleMute,
    focus: toggleFocus,
    detach: toggleDetached,
    hide: hideSlot,
    update: installUpdate,
    diagnostic: copyDiagnostic,
    exportAccounts,
    pickImport,
    importAccounts,
    layout: setLayout,
    accountMenu: showAccountMenu,
    gameMenu: showGameMenu,
    addAccount,
    addUrl: addByUrl,
    addFolder: addByFolder,
    rename: ({ id, name }) => {
      const target = findGame(id) ?? findAccount(id)?.account
      const text = String(name).trim().slice(0, 60)
      if (target && text) {
        target.name = text
        if (target.accounts) target.autoName = false
      }
      saveAndPush()
    },
    collapseGame: (id) => {
      const game = findGame(id)
      game.collapsed = !game.collapsed
      saveAndPush()
    },
    togglePanel: (side) => {
      const key = side === 'left' ? 'leftCollapsed' : 'rightCollapsed'
      store.data[key] = !store.data[key]
      saveAndPush()
    },
    eco: (on) => {
      store.data.eco = !!on
      updatePace()
      saveAndPush()
    },
    keepAwake: (on) => {
      store.data.keepAwake = !!on
      applyKeepAwake()
      saveAndPush()
    },
  }
  // Canais abertos aos jogos: o ritmo e a caixa de digitar, aqui, e os de login, em login.js.
  // A página fica parada até a resposta, como no navegador.
  ipcMain.on('prompt', (event, request) => {
    const found = [...running].find(([, { view }]) => view.webContents === event.sender)
    if (!found || typeof request !== 'object' || !request) {
      event.returnValue = null
      return
    }
    const [id, entry] = found
    askText({
      parent: entry.window ?? win,
      title: findAccount(id)?.game.name ?? 'IdleFox',
      message: request.message ?? '',
      value: request.value ?? '',
    }).then((answer) => { event.returnValue = answer })
  })
  ipcMain.handle('pace', (event) => paceFor(
    [...running.values()].find(({ view }) => view.webContents === event.sender)))
  setupLogins({
    getWindow: () => win,
    findByWebContents: (wc) => {
      for (const [id, { view }] of running) if (view.webContents === wc) return findAccount(id)
      return null
    },
    save: saveAndPush,
    log,
  })
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, arg) => {
      if (event.sender !== win.webContents) throw new Error('Origem não autorizada')
      return fn(arg)
    })
  }
}

app.on('before-quit', async (e) => {
  if (readyToQuit || !store) return
  e.preventDefault()
  if (quitting) return
  quitting = true
  await Promise.all([...running.keys()].map((id) => stopAccount(id)))
  for (const ses of gameSessions.values()) {
    ses.flushStorageData()
    await ses.cookies.flushStore().catch(() => {})
  }
  store.save()
  readyToQuit = true
  if (installOnQuit) runInstaller(update.file)
  if (relaunchOnQuit) app.relaunch()
  app.quit()
})

if (!app.requestSingleInstanceLock()) {
  app.exit()
} else {
  app.setAppUserModelId('app.idlefox')
  app.on('second-instance', showWindow)
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    store = new Store(app.getPath('userData'))
    const backupResult = await runPendingJob(app.getPath('userData'), store)
    setupIpc()
    createTray()
    createWindow()
    applyKeepAwake()
    // Reabre o que estava ligado da última vez.
    for (const game of store.data.games) {
      for (const account of game.accounts) if (account.open) startAccount(account.id)
    }
    if (!findAccount(store.data.activeId)) store.data.activeId = running.keys().next().value ?? null
    setLayout(store.data.layout)
    startMetrics()
    if (backupResult) dialog.showMessageBox(win, { buttons: ['OK'], ...backupResult })
    if (app.isPackaged) {
      checkUpdate()
      setInterval(checkUpdate, UPDATE_CHECK_MS)
    }
  })
}
