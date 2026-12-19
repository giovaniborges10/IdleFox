const $ = (id) => document.getElementById(id)
const SVG = 'http://www.w3.org/2000/svg'
const HEAVY_MB = 1024

let state = null
let metrics = { total: null, accounts: {}, samples: [] }
let renamingId = null

// ---------- Ajudantes ----------

// h('button.ghost', { onclick }, filho, 'texto')
function h(selector, props, ...children) {
  const [tag, ...classes] = selector.split('.')
  const node = document.createElement(tag)
  node.className = classes.join(' ')
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key.includes('-')) node.setAttribute(key, value)
    else node[key] = value
  }
  node.append(...children.filter((c) => c !== null && c !== false))
  return node
}

function icon(name) {
  const svg = document.createElementNS(SVG, 'svg')
  const use = document.createElementNS(SVG, 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.append(use)
  return svg
}

const iconButton = (name, label, onclick) =>
  h('button.ghost', { title: label, 'aria-label': label, onclick }, icon(name))

const gameIcon = (game, size = '') => h(`span.icon${size}`, {},
  game.icon ? h('img', { src: game.icon, alt: '' }) : game.name[0].toUpperCase())

const formatMb = (mb) => mb >= HEAVY_MB
  ? `${(mb / 1024).toFixed(1).replace('.', ',')} GB`
  : `${Math.round(mb)} MB`

function formatDuration(ms) {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return 'menos de 1 min'
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}

const tint = (text) => [...text].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 0) % 5

function find(id) {
  for (const game of state.games) {
    const account = game.accounts.find((a) => a.id === id)
    if (account) return { game, account }
  }
  return null
}

function renameInput({ id, name }) {
  let done = false
  const finish = (save) => {
    if (done) return
    done = true
    renamingId = null
    if (save) idlefox.rename({ id, name: input.value })
    else render()
  }
  const input = h('input', {
    value: name,
    maxLength: 60,
    'aria-label': 'Novo nome',
    onblur: () => finish(true),
    onkeydown: (e) => {
      if (e.key === 'Enter') finish(true)
      if (e.key === 'Escape') finish(false)
    },
  })
  return input
}

// ---------- Painel esquerdo ----------

function accountRow(account) {
  const row = h(`div.account${account.id === state.activeId ? '.active' : ''}`,
    { oncontextmenu: () => idlefox.accountMenu(account.id) })
  if (renamingId === account.id) {
    row.append(renameInput(account))
    return row
  }
  const status = account.error ? 'com erro' : account.detached ? 'em janela própria' : account.running ? 'ligada' : 'desligada'
  row.append(
    h('button.account-main', { title: `${account.name} (${status})`, onclick: () => idlefox.select(account.id) },
      h(`span.dot${account.error ? '.bad' : account.running ? '.on' : ''}`),
      h('span.label', {}, account.name),
      account.detached && icon('detach'),
      h('span.mem', { 'data-mem': account.id })),
    iconButton('power', account.running ? `Desligar ${account.name}` : `Ligar ${account.name}`,
      () => idlefox.power(account.id)))
  return row
}

function groupCard(game) {
  const on = game.accounts.filter((a) => a.running).length
  const classes = [`tint-${tint(game.id)}`, on ? 'on' : 'off', game.collapsed && 'collapsed',
    game.accounts.some((a) => a.id === state.activeId) && 'active'].filter(Boolean)
  const head = h('div.group-head', { oncontextmenu: () => idlefox.gameMenu(game.id) })
  if (renamingId === game.id) head.append(renameInput(game))
  else {
    head.append(
      h('button.group-toggle', {
        title: game.name,
        'aria-expanded': String(!game.collapsed),
        // Com a lista recolhida só há o ícone: ele abre a lista.
        onclick: () => state.leftCollapsed ? idlefox.togglePanel('left') : idlefox.collapseGame(game.id),
      },
      icon('chevron'), gameIcon(game), h('span.label', {}, game.name),
      h(`span.pill${on ? '.on' : ''}`, { title: 'Contas ligadas' }, `${on}/${game.accounts.length}`)),
      iconButton('more', `Opções de ${game.name}`, () => idlefox.gameMenu(game.id)))
  }
  return h(`div.group.${classes.join('.')}`, {}, head,
    ...(game.collapsed ? [] : [
      ...game.accounts.map(accountRow),
      h('button.new-account', { onclick: () => idlefox.addAccount(game.id) }, icon('plus'), 'Nova conta'),
    ]))
}

function renderLeft() {
  const accounts = state.games.flatMap((g) => g.accounts)
  const on = accounts.filter((a) => a.running).length
  $('game-count').textContent = state.games.length === 1 ? '1 jogo' : `${state.games.length} jogos`
  $('on-count').textContent = `${on}/${accounts.length}`
  $('on-count').title = 'Contas ligadas'
  $('on-count').classList.toggle('on', on > 0)
  $('awake').checked = state.keepAwake
  $('eco').checked = state.eco
  // Não recria a lista no meio de uma edição de nome.
  if (renamingId && $('games').querySelector('input')) return
  const scroll = $('games').scrollTop
  $('games').replaceChildren(...state.games.map(groupCard))
  $('games').scrollTop = scroll
}

// ---------- Centro ----------

const message = (title, text, action) => h('div.message', {}, h('h2', {}, title), h('p', {}, text), action ?? null)

function pane(id) {
  const { game, account } = find(id)
  let body = null
  if (account.error) {
    body = message('Algo deu errado', account.error,
      h('button.primary.retry', { onclick: () => idlefox.reload(id) }, 'Tentar de novo'))
  } else if (!account.running) {
    body = message('Conta desligada', 'Ela não está rodando nem usando memória.',
      h('button.primary', { onclick: () => idlefox.select(id) }, 'Ligar'))
  }
  return h(`div.pane${id === state.activeId ? '.active' : ''}`, {},
    h('div.pane-head', { title: game.name, oncontextmenu: () => idlefox.accountMenu(id) },
      gameIcon(game), h('strong.label', {}, account.name), h('small.label', {}, game.name),
      h('span.pill', { 'data-mem': id }), h('span.spacer'),
      iconButton(account.muted ? 'mute' : 'sound', account.muted ? 'Ligar som' : 'Silenciar', () => idlefox.mute(id)),
      iconButton('reload', 'Recarregar', () => idlefox.reload(id)),
      account.running && iconButton('detach', 'Destacar em janela própria', () => idlefox.detach(id)),
      iconButton('minimize', account.running ? 'Minimizar (continua rodando)' : 'Tirar da tela', () => idlefox.hide(id)),
      iconButton('focus', state.focusMode ? 'Sair do foco' : 'Ver só este jogo', () => idlefox.focus(id)),
      iconButton('more', `Opções de ${account.name}`, () => idlefox.accountMenu(id))),
    h('div.pane-body', { 'data-body': id }, body))
}

function renderPanes() {
  const slots = state.slots.filter(find)
  const panes = $('panes')
  panes.className = `${state.layout} n${slots.length}`
  if (slots.length) panes.replaceChildren(...slots.map(pane))
  else if (state.games.length) panes.replaceChildren(message('Escolha uma conta', 'Clique em uma conta na lista para vê-la aqui.'))
  else {
    panes.replaceChildren(message('Nenhum jogo ainda', 'Cole o link de um jogo idle para começar. Ele continua rodando enquanto você faz outras coisas.',
      h('button.primary', { onclick: openAdd }, 'Adicionar jogo')))
  }
}

// Os jogos são camadas nativas por cima da página: o main precisa saber onde colocá-las.
function sendPlacement() {
  idlefox.place([...document.querySelectorAll('[data-body]')].map((node) => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return { id: node.dataset.body, x, y, width, height }
  }))
}

// ---------- Painel direito ----------

const action = (name, label, onclick, disabled) => h('button', { onclick, disabled }, icon(name), label)

function formatLogTime(at) {
  const date = new Date(at)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

function renderRight() {
  const toggle = iconButton(state.rightCollapsed ? 'left' : 'right',
    state.rightCollapsed ? 'Abrir detalhes' : 'Recolher detalhes', () => idlefox.togglePanel('right'))
  const found = find(state.activeId)
  if (state.rightCollapsed) return $('right').replaceChildren(toggle)
  if (!found) {
    return $('right').replaceChildren(h('div.right-top', {}, toggle), h('p.empty', {}, 'Selecione uma conta para ver os detalhes.'))
  }
  const { game, account } = found
  const { id, running } = account
  $('right').replaceChildren(
    h('div.right-top', {}, toggle, gameIcon(game), h('span.label', {}, game.name)),
    h('div.hero', {}, gameIcon(game, '.large'),
      h('div', {}, h('h2.label', {}, account.name), h('small', { id: 'status' })),
      h('div.chips', {},
        h('span.pill', { title: 'Tempo ligada hoje' }, icon('clock'), h('span', { id: 'today' }, '–')),
        h('span.pill', { title: 'Memória' }, icon('memory'), h('span', { 'data-mem': id }, '–')))),
    h('div.actions', {},
      action('home', 'Início', () => idlefox.home(id), !running),
      action('reload', 'Recarregar', () => idlefox.reload(id), !running),
      action(account.muted ? 'mute' : 'sound', account.muted ? 'Ligar som' : 'Silenciar', () => idlefox.mute(id)),
      action(account.detached ? 'attach' : 'detach', account.detached ? 'Encaixar' : 'Destacar', () => idlefox.detach(id), !running)),
    h('section', {},
      h('div.section-head', {}, h('h3', {}, 'Consumo'), h('small', {}, 'última hora')),
      h('div.charts', {},
        h('div.chart.ram', {}, h('small', {}, 'Memória'), h('b', { 'data-mem': id }, '–'), h('span', { id: 'ram-chart' })),
        h('div.chart.cpu', {}, h('small', {}, 'CPU'), h('b', { id: 'cpu' }, '–'), h('span', { id: 'cpu-chart' }))),
      h('button.diagnostic', {
        title: 'Mede por cerca de 1 minuto os jogos na tela e copia o resultado. Não inclui dados das contas.',
        disabled: state.diagnosing,
        onclick: () => idlefox.diagnostic(),
      }, state.diagnosing ? 'Medindo por cerca de 1 min…' : 'Copiar diagnóstico')),
    h('section', {}, h('h3', {}, 'Histórico desta conta'),
      h('ul.log', {}, ...account.log.map((item) => h('li', {}, h('time', {}, formatLogTime(item.at)), item.text)))),
    h('div.right-foot', {},
      h('button', { onclick: () => idlefox.focus(id), disabled: account.detached }, icon('focus'), state.focusMode ? 'Sair do foco' : 'Foco'),
      h(running ? 'button.danger' : 'button.primary', { onclick: () => running ? idlefox.power(id) : idlefox.select(id) },
        icon('power'), running ? 'Desligar' : 'Ligar'),
      iconButton('more', 'Mais opções', () => idlefox.accountMenu(id))))
}

// ---------- Consumo: atualiza os números sem recriar a página ----------

function sparkline(values, floor) {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 100 30')
  svg.setAttribute('preserveAspectRatio', 'none')
  if (values.length < 2) return svg
  const max = Math.max(floor, ...values) * 1.1
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 100},${29 - (v / max) * 27}`).join(' L')
  for (const [name, d] of [['area', `M0,30 L${points} L100,30 Z`], ['line', `M${points}`]]) {
    const shape = document.createElementNS(SVG, 'path')
    shape.setAttribute('class', name)
    shape.setAttribute('d', d)
    svg.append(shape)
  }
  return svg
}

function renderMetrics() {
  for (const node of document.querySelectorAll('[data-mem]')) {
    const mb = find(node.dataset.mem)?.account.running ? metrics.accounts[node.dataset.mem]?.mb : undefined
    node.textContent = mb === undefined ? (node.closest('#right') ? '–' : '') : formatMb(mb)
    node.hidden = !node.textContent
    node.classList.toggle('heavy', mb >= HEAVY_MB)
  }
  if (metrics.total) {
    $('total-cpu').textContent = `${Math.round(metrics.total.cpu)}%`
    $('total-ram').textContent = formatMb(metrics.total.mb)
  }
  const account = find(state.activeId)?.account
  if (!account || state.rightCollapsed) return
  const use = metrics.accounts[account.id]
  $('status').textContent = account.error ? 'com erro'
    : account.running ? `ligada há ${formatDuration(Date.now() - account.startedAt)}` : 'desligada'
  if (use) $('today').textContent = `${formatDuration(use.today)} hoje`
  $('cpu').textContent = account.running && use?.cpu !== undefined ? `${Math.round(use.cpu)}%` : '–'
  const samples = metrics.activeId === account.id && account.running ? metrics.samples : []
  $('ram-chart').replaceChildren(sparkline(samples.map((s) => s.mb), 100))
  $('cpu-chart').replaceChildren(sparkline(samples.map((s) => s.cpu), 5))
}

// ---------- Geral ----------

function render() {
  document.body.classList.toggle('left-collapsed', state.leftCollapsed)
  document.body.classList.toggle('right-collapsed', state.rightCollapsed)
  $('version').textContent = `v${state.version}`
  $('update').hidden = !state.update
  $('update').textContent = `Atualizar para v${state.update}`
  for (const button of document.querySelectorAll('[data-layout]')) {
    button.setAttribute('aria-pressed', String(button.dataset.layout === state.layout))
  }
  renderLeft()
  renderPanes()
  renderRight()
  renderMetrics()
  sendPlacement()
}

function toggleAdd(open) {
  $('add').hidden = !open
  $('open-add').hidden = open
  $('add').reset()
  $('add-error').textContent = ''
  if (open) $('url').focus()
}

async function openAdd() {
  if (state.leftCollapsed) await idlefox.togglePanel('left')
  toggleAdd(true)
}

$('open-add').onclick = openAdd
$('cancel').onclick = () => toggleAdd(false)
$('folder').onclick = async () => {
  await idlefox.addFolder()
  toggleAdd(false)
}
$('add').onsubmit = async (e) => {
  e.preventDefault()
  const error = await idlefox.addUrl({ url: $('url').value, name: $('name').value })
  if (error) $('add-error').textContent = error
  else toggleAdd(false)
}
// ---------- Exportar e importar ----------

let backupMode = null // 'export' | 'import'

function toggleBackup(mode, fileName) {
  backupMode = mode
  $('backup').hidden = !mode
  $('backup-buttons').hidden = !!mode
  $('backup').reset()
  $('backup-error').textContent = ''
  if (!mode) return
  const exporting = mode === 'export'
  $('backup-title').textContent = exporting ? 'Exportar contas' : 'Importar contas'
  $('backup-text').textContent = exporting
    ? 'Salva suas contas logadas e configurações. O arquivo dá acesso às contas, por isso precisa de senha. O app reinicia.'
    : `${fileName}: soma as contas do arquivo às que já estão aqui. Contas repetidas são substituídas. O app reinicia.`
  $('backup-repeat-row').hidden = !exporting
  $('backup-repeat').required = exporting
  $('backup-submit').textContent = exporting ? 'Exportar' : 'Importar'
  $('backup-password').focus()
}

$('export').onclick = () => toggleBackup('export')
$('import').onclick = async () => {
  const fileName = await idlefox.pickImport()
  if (fileName) toggleBackup('import', fileName)
}
$('backup-cancel').onclick = () => toggleBackup(null)
$('backup').onsubmit = async (e) => {
  e.preventDefault()
  const password = $('backup-password').value
  if (backupMode === 'export' && password !== $('backup-repeat').value) {
    $('backup-error').textContent = 'As senhas não são iguais.'
    return
  }
  $('backup-error').textContent = ''
  $('backup-submit').disabled = true
  try {
    const error = backupMode === 'export'
      ? await idlefox.exportAccounts({ password })
      : await idlefox.importAccounts({ password })
    $('backup-error').textContent = error ?? ''
  } catch {
    $('backup-error').textContent = 'Algo deu errado. Tente de novo.'
  } finally {
    $('backup-submit').disabled = false
  }
}

$('update').onclick = () => {
  $('update').disabled = true
  idlefox.update()
}
$('eco').onchange = (e) => idlefox.eco(e.target.checked)
$('awake').onchange = (e) => idlefox.keepAwake(e.target.checked)
document.querySelector('[data-panel=left]').onclick = () => idlefox.togglePanel('left')
for (const button of document.querySelectorAll('[data-layout]')) {
  button.title += ' (os outros continuam rodando)'
  button.onclick = () => idlefox.layout(button.dataset.layout)
}
new ResizeObserver(() => { if (state) sendPlacement() }).observe($('panes'))

idlefox.onState((next) => {
  state = next
  render()
})
idlefox.onMetrics((next) => {
  metrics = next
  if (state) renderMetrics()
})
idlefox.onRename((id) => {
  renamingId = id
  render()
  $('games').querySelector('input')?.select()
})
