// Interface do celular. Os jogos são camadas nativas embaixo desta página; o app (MainActivity.kt)
// manda o estado e recebe os pedidos por window.idlefoxShell.
const $ = (id) => document.getElementById(id)
const SVG = 'http://www.w3.org/2000/svg'
const native = window.idlefoxShell

let state = null
let drawerOpen = false
let sheetOpen = false
let dialogDone = null
const collapsed = new Set(JSON.parse(localStorage.getItem('recolhidos') ?? '[]'))

const send = (cmd, fields = {}) => native?.postMessage(JSON.stringify({ cmd, ...fields }))

// ---------- Ajudantes (os mesmos da versão Windows) ----------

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

const iconButton = (name, label, onclick, extra = '') =>
  h(`button.ghost${extra}`, { 'aria-label': label, onclick }, icon(name))

const gameIcon = (game, size = '') => h(`span.icon${size}`, {},
  game.icon ? h('img', { src: game.icon, alt: '' }) : game.name[0].toUpperCase())

const tint = (text) => [...text].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 0) % 5

function find(id) {
  for (const game of state.games) {
    const account = game.accounts.find((a) => a.id === id)
    if (account) return { game, account }
  }
  return null
}

const message = (title, text, action) => h('div.message', {}, h('h2', {}, title), h('p', {}, text), action ?? null)

// ---------- Menu lateral ----------

function accountRow(account) {
  const row = h(`div.account${account.id === state.selected ? '.active' : ''}`)
  row.append(
    h('button.account-main', { onclick: () => { send('select', { id: account.id }); setDrawer(false) } },
      h(`span.dot${account.error ? '.bad' : account.running ? '.on' : ''}`),
      h('span.label', {}, account.name)),
    iconButton('power', account.running ? `Desligar ${account.name}` : `Ligar ${account.name}`,
      () => send('power', { id: account.id }), account.running ? '.on' : ''))
  return row
}

function groupCard(game) {
  const on = game.accounts.filter((a) => a.running).length
  const shut = collapsed.has(game.id)
  const classes = [`tint-${tint(game.id)}`, on ? 'on' : 'off', shut && 'collapsed',
    game.accounts.some((a) => a.id === state.selected) && 'active'].filter(Boolean)
  return h(`div.group.${classes.join('.')}`, {},
    h('div.group-head', {},
      h('button.group-toggle', { 'aria-expanded': String(!shut), onclick: () => toggleGroup(game.id) },
        icon('chevron'), gameIcon(game), h('span.label', {}, game.name),
        h(`span.pill${on ? '.on' : ''}`, {}, `${on}/${game.accounts.length}`)),
      iconButton('more', `Opções de ${game.name}`, () => gameSheet(game))),
    ...(shut ? [] : [
      ...game.accounts.map(accountRow),
      h('button.new-account', { onclick: () => { send('addAccount', { id: game.id }); setDrawer(false) } }, icon('plus'), 'Nova conta'),
    ]))
}

function toggleGroup(id) {
  if (!collapsed.delete(id)) collapsed.add(id)
  localStorage.setItem('recolhidos', JSON.stringify([...collapsed]))
  render()
}

function renderDrawer() {
  const accounts = state.games.flatMap((g) => g.accounts)
  const on = accounts.filter((a) => a.running).length
  $('game-count').textContent = state.games.length === 1 ? '1 jogo' : `${state.games.length} jogos`
  $('on-count').textContent = `${on}/${accounts.length}`
  $('on-count').classList.toggle('on', on > 0)
  $('battery').hidden = state.battery
  $('version').textContent = `v${state.version}`
  const scroll = $('games').scrollTop
  $('games').replaceChildren(...state.games.map(groupCard))
  $('games').scrollTop = scroll
}

// ---------- Barra e área do jogo ----------

function renderBar() {
  const found = state && find(state.selected)
  $('bar-reload').hidden = $('bar-more').hidden = !found
  if (!found) return $('current').replaceChildren(h('strong', {}, 'IdleFox'))
  const { game, account } = found
  $('current').replaceChildren(gameIcon(game),
    h('span', {}, h('strong.label', {}, account.name), h('small.label', {}, game.name)))
}

/** Há jogo para mostrar embaixo da barra? */
function gameShown() {
  const found = state && find(state.selected)
  return !!found && found.account.running && !found.account.error
}

function renderStage() {
  const found = state && find(state.selected)
  let content
  if (!native || state?.missingFeature) {
    content = message('Atualize o WebView', 'Este celular precisa de um Android System WebView mais novo. Atualize-o na Play Store e abra o IdleFox de novo.')
  } else if (!state) {
    content = null
  } else if (!state.games.length) {
    content = message('Nenhum jogo ainda', 'Cole o link de um jogo idle para começar. Ele continua rodando com a tela apagada.',
      h('button.primary', { onclick: openAdd }, 'Adicionar jogo'))
  } else if (!found) {
    content = message('Escolha uma conta', 'Abra a lista de jogos e toque em uma conta para vê-la aqui.',
      h('button.primary', { onclick: () => setDrawer(true) }, 'Abrir a lista'))
  } else if (found.account.error) {
    content = message('Algo deu errado', found.account.error,
      h('button.primary', { onclick: () => send('reload', { id: found.account.id }) }, 'Tentar de novo'))
  } else if (!found.account.running) {
    content = message('Conta desligada', 'Ela não está rodando nem gastando bateria.',
      h('button.primary', { onclick: () => send('select', { id: found.account.id }) }, icon('power'), 'Ligar'))
  }
  $('stage').hidden = !content
  $('stage').replaceChildren(...(content ? [content] : []))
}

// ---------- Opções que sobem de baixo ----------

const sheetButton = (name, label, onclick, bad) =>
  h(`button${bad ? '.bad' : ''}`, { onclick: () => { closeSheet(); onclick() } }, icon(name), label)

function openSheet(head, buttons) {
  $('sheet').querySelector('.sheet-head').replaceChildren(...head)
  $('sheet').querySelector('.sheet-body').replaceChildren(...buttons)
  sheetOpen = true
  update()
}

function closeSheet() {
  sheetOpen = false
  update()
}

function accountSheet(id) {
  const found = find(id)
  if (!found) return
  const { game, account } = found
  openSheet([gameIcon(game, '.large'), h('span', {}, h('strong.label', {}, account.name), h('small.label', {}, game.name))], [
    account.running && sheetButton('reload', 'Recarregar', () => send('reload', { id })),
    account.running && sheetButton('home', 'Voltar ao início do jogo', () => send('home', { id })),
    sheetButton('edit', 'Renomear conta', () => ask({
      title: 'Renomear conta', value: account.name, ok: 'Salvar',
      done: (name) => send('rename', { id, name }),
    })),
    sheetButton('power', account.running ? 'Desligar' : 'Ligar', () => send(account.running ? 'power' : 'select', { id })),
    sheetButton('trash', 'Remover conta', () => ask({
      title: `Remover "${account.name}" de ${game.name}?`,
      text: 'O login e o progresso guardados neste app serão apagados. O que o jogo salva no servidor dele não muda.',
      ok: 'Remover',
      done: () => send('remove', { id }),
    }), true),
  ].filter(Boolean))
}

function gameSheet(game) {
  const count = game.accounts.length
  openSheet([gameIcon(game, '.large'), h('span', {}, h('strong.label', {}, game.name), h('small.label', {}, game.url))], [
    sheetButton('plus', 'Nova conta', () => { send('addAccount', { id: game.id }); setDrawer(false) }),
    sheetButton('edit', 'Renomear jogo', () => ask({
      title: 'Renomear jogo', value: game.name, ok: 'Salvar',
      done: (name) => send('rename', { id: game.id, name }),
    })),
    sheetButton('trash', 'Remover jogo', () => ask({
      title: `Remover "${game.name}" e ${count === 1 ? 'a conta dele' : `as ${count} contas dele`}?`,
      text: 'O login e o progresso guardados neste app serão apagados. O que o jogo salva no servidor dele não muda.',
      ok: 'Remover',
      done: () => send('remove', { id: game.id }),
    }), true),
  ])
}

/** Pergunta com ou sem campo de texto. */
function ask({ title, text = '', value, ok, done }) {
  $('dialog-title').textContent = title
  $('dialog-text').textContent = text
  $('dialog-input').hidden = value === undefined
  $('dialog-input').required = value !== undefined
  $('dialog-input').value = value ?? ''
  $('dialog-ok').textContent = ok
  $('dialog-ok').classList.toggle('danger', value === undefined)
  $('dialog-ok').classList.toggle('primary', value !== undefined)
  dialogDone = done
  update()
  if (value !== undefined) $('dialog-input').select()
}

function closeDialog() {
  dialogDone = null
  update()
}

$('dialog').onsubmit = (e) => {
  e.preventDefault()
  const done = dialogDone
  closeDialog()
  done?.($('dialog-input').value)
}
$('dialog-cancel').onclick = closeDialog

// ---------- Adicionar jogo ----------

function toggleAdd(open) {
  $('add').hidden = !open
  $('open-add').hidden = open
  $('add').reset()
  $('add-error').textContent = ''
  if (open) $('url').focus()
}

function openAdd() {
  setDrawer(true)
  toggleAdd(true)
}

$('open-add').onclick = () => toggleAdd(true)
$('cancel').onclick = () => toggleAdd(false)
$('add').onsubmit = (e) => {
  e.preventDefault()
  send('addGame', { url: $('url').value, name: $('name').value })
}

// ---------- Importar do PC ----------

let importShown = '' // última etapa desenhada

/** O app (Importer.kt) guarda a etapa, que continua mesmo se esta página for refeita. */
function renderImport() {
  const { phase, file, text } = state.import
  const asking = phase === 'password'
  const busy = phase === 'opening' || phase === 'working'
  $('import').hidden = phase === 'idle'
  $('pick-import').hidden = phase !== 'idle' || state.missingFeature
  $('import-text').textContent = {
    opening: 'Abrindo o arquivo…',
    password: `${file}: soma as contas do arquivo às que já estão aqui. Contas repetidas são substituídas.`,
    working: 'Importando… Isso pode levar um minuto. Deixe o app aberto.',
    done: text,
  }[phase] ?? ''
  $('import-error').textContent = asking ? text : ''
  $('import-password-row').hidden = !asking
  $('import-password').required = asking
  $('import-buttons').hidden = busy
  $('import-submit').hidden = !asking
  $('import-cancel').textContent = asking ? 'Cancelar' : 'OK'
  if (phase === importShown) return
  importShown = phase
  $('import-password').value = ''
  if (phase === 'idle') return
  drawerOpen = true
  update()
  $('import').scrollIntoView({ block: 'nearest' })
  if (asking) $('import-password').focus()
}

$('pick-import').onclick = () => send('pickImport')
$('import-cancel').onclick = () => send('cancelImport')
$('import').onsubmit = (e) => {
  e.preventDefault()
  const password = $('import-password').value
  $('import-password').value = ''
  if (password) send('import', { password })
}

// ---------- Geral ----------

function setDrawer(open) {
  drawerOpen = open
  if (!open) toggleAdd(false)
  update()
}

/** Mostra e esconde as camadas e avisa o app se a página deve cobrir o jogo. */
function update() {
  const covering = drawerOpen || sheetOpen || !!dialogDone || !gameShown()
  // Antes de abrir algo, a página cresce; ao fechar, encolhe depois.
  if (covering) send('cover', { full: true })
  $('drawer').hidden = !drawerOpen
  $('sheet').hidden = !sheetOpen
  $('dialog').hidden = !dialogDone
  $('scrim').hidden = !(drawerOpen || sheetOpen || dialogDone)
  document.body.classList.toggle('raised', sheetOpen || !!dialogDone)
  if (!covering) send('cover', { full: false })
}

function render() {
  renderBar()
  if (state) renderDrawer()
  renderStage()
  update()
  if (state) renderImport()
}

$('open-menu').onclick = () => setDrawer(true)
$('close-menu').onclick = () => setDrawer(false)
$('bar-more').onclick = () => accountSheet(state.selected)
$('bar-reload').onclick = () => send('reload', { id: state.selected })
$('scrim').onclick = () => {
  if (dialogDone) closeDialog()
  else if (sheetOpen) closeSheet()
  else setDrawer(false)
}
$('battery').onclick = () => send('battery')
$('report').onclick = () => send('report')

if (native) {
  native.onmessage = (event) => {
    const data = JSON.parse(event.data)
    if (data.type === 'state') {
      const first = !state
      state = data
      if (first && !state.games.length) drawerOpen = false
      render()
    } else if (data.type === 'added') {
      if (data.error) $('add-error').textContent = data.error
      else setDrawer(false)
    } else if (data.type === 'back') {
      if (dialogDone) closeDialog()
      else if (sheetOpen) closeSheet()
      else if (drawerOpen) setDrawer(false)
      else send('exit')
    }
  }
  send('ready')
}
render()
