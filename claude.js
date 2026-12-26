// "Melhorar com o Claude": prepara o pedido para o app do Claude e, enquanto ele trabalha,
// recarrega o jogo sozinho para a pessoa ver o resultado.
// - Jogos com arquivos no PC: o Claude pode mudar os próprios arquivos.
// - Todos os jogos, inclusive os da internet: o Claude escreve melhoria.css e melhoria.js numa
//   pasta de melhorias do jogo, e o IdleFox os coloca na página a cada abertura. Só muda o que
//   aparece neste app; o jogo no servidor continua igual.
const fs = require('node:fs')
const path = require('node:path')
const { app, clipboard, dialog, shell } = require('electron')

const SKILL = 'idlefox-melhorar-jogo'
const RELOAD_DELAY = 1500 // espera o Claude terminar de salvar vários arquivos
const IGNORED = /(^|[\\/])(\.git|node_modules)([\\/]|$)/
const CSS_FILE = 'melhoria.css'
const JS_FILE = 'melhoria.js'

const watchers = new Map() // pasta -> watcher

/** Pasta de melhorias do jogo, em Documentos (longe dos logins). Criada na primeira vez. */
function modsFolder(game) {
  if (!game.modsDir) {
    const name = game.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim().slice(0, 40) || 'Jogo'
    game.modsDir = path.join(app.getPath('documents'), 'IdleFox', 'Melhorias', `${name} ${game.id.slice(0, 6)}`)
  }
  fs.mkdirSync(game.modsDir, { recursive: true })
  return game.modsDir
}

const readIfExists = (file) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

// O site de um endereço: play.jogo.com.br e www.jogo.com.br são o mesmo site (jogo.com.br).
// Os jogos costumam pular entre subdomínios; as melhorias seguem o jogo, não outros sites.
function siteOf(url) {
  const { protocol, hostname } = new URL(url)
  const labels = hostname.split('.')
  const short = labels.length > 2 && labels.at(-2).length <= 3 // com.br, co.uk
  return `${protocol === 'game:' ? 'game' : 'web'}://${labels.slice(short ? -3 : -2).join('.')}`
}

/** Coloca as melhorias na página, só enquanto ela está no site do próprio jogo. */
function applyMods(game, webContents, gameUrl) {
  if (!game.modsDir || game.modsOff) return
  try {
    if (siteOf(webContents.getURL()) !== siteOf(gameUrl)) return
  } catch {
    return
  }
  const css = readIfExists(path.join(game.modsDir, CSS_FILE))
  const js = readIfExists(path.join(game.modsDir, JS_FILE))
  if (css.trim()) webContents.insertCSS(css).catch(() => {})
  if (js.trim()) {
    // Um erro na melhoria aparece no console e não derruba o jogo.
    webContents.executeJavaScript(`;(() => { try {\n${js}\n} catch (e) { console.error('Melhoria do Claude:', e) } })()`)
      .catch((err) => console.error(`Melhoria de ${game.name} com erro:`, err.message))
  }
}

function requestText(game) {
  const lines = [`Melhore o jogo "${game.name}" do IdleFox, usando a skill ${SKILL}.`]
  if (game.dir) {
    lines.push(`Pasta do jogo: ${game.dir}`, `Arquivo que abre o jogo: ${game.entry}`)
  } else {
    lines.push(`Link do jogo: ${game.url}`)
  }
  lines.push(`Pasta de melhorias: ${game.modsDir} (${CSS_FILE} e ${JS_FILE} entram na página do jogo a cada abertura)`)
  lines.push('O que eu quero: ')
  return lines.join('\n')
}

/** Recarrega o jogo quando um arquivo da pasta muda. */
function watchFolder(dir, reload) {
  if (!dir || watchers.has(dir)) return
  let timer = null
  try {
    const watcher = fs.watch(dir, { recursive: true }, (_event, file) => {
      if (file && IGNORED.test(file)) return
      clearTimeout(timer)
      timer = setTimeout(reload, RELOAD_DELAY)
    })
    watcher.on('error', () => stopWatching(dir))
    watchers.set(dir, watcher)
  } catch { /* pasta sumiu: sem recarga automática */ }
}

function stopWatching(dir) {
  watchers.get(dir)?.close()
  watchers.delete(dir)
}

function stopWatchingGame(game) {
  stopWatching(game.dir)
  stopWatching(game.modsDir)
}

async function improveWithClaude({ parent, game, reloadGame, save }) {
  modsFolder(game)
  game.modsOff = false
  save()
  clipboard.writeText(requestText(game))
  const reload = () => reloadGame(game.id)
  watchFolder(game.modsDir, reload)
  watchFolder(game.dir, reload)
  const opened = await shell.openExternal('claude://').then(() => true, () => false)
  await dialog.showMessageBox(parent, {
    type: 'info',
    title: 'Melhorar com o Claude',
    message: 'O pedido foi copiado.',
    detail: [
      opened ? 'O app do Claude foi aberto.' : 'Abra o app do Claude.',
      'Na aba Code, comece uma conversa, cole com Ctrl+V e escreva no fim o que você quer mudar no jogo.',
      '',
      'Enquanto o Claude trabalha, o jogo recarrega sozinho aqui no IdleFox.',
      'As melhorias só mudam o jogo neste app. Para desligá-las, use "Usar melhorias do Claude" no menu do jogo.',
    ].join('\n'),
    buttons: ['OK'],
  })
}

/** Itens do menu do jogo. */
function claudeMenu({ parent, game, reloadGame, save }) {
  const items = [{ label: 'Melhorar com o Claude…', click: () => improveWithClaude({ parent, game, reloadGame, save }) }]
  if (game.modsDir) {
    items.push(
      {
        label: 'Usar melhorias do Claude',
        type: 'checkbox',
        checked: !game.modsOff,
        click: () => { game.modsOff = !game.modsOff; save(); reloadGame(game.id) },
      },
      { label: 'Abrir pasta de melhorias', click: () => shell.openPath(modsFolder(game)) },
    )
  }
  return items
}

module.exports = { claudeMenu, applyMods, improveWithClaude, watchFolder, stopWatchingGame, requestText, modsFolder, SKILL }
