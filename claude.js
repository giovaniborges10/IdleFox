// "Melhorar com o Claude": prepara o pedido para o app do Claude e, enquanto ele mexe nos
// arquivos do jogo, recarrega o jogo sozinho para a pessoa ver o resultado.
// Só vale para jogos em pasta no PC: os da internet ficam no servidor de quem os fez.
const fs = require('node:fs')
const { clipboard, dialog, shell } = require('electron')

const SKILL = 'idlefox-melhorar-jogo'
const RELOAD_DELAY = 1500 // espera o Claude terminar de salvar vários arquivos
const IGNORED = /(^|[\\/])(\.git|node_modules)([\\/]|$)/

const watchers = new Map() // id do jogo -> watcher

function requestText(game) {
  return [
    `Melhore o jogo "${game.name}" do IdleFox, usando a skill ${SKILL}.`,
    `Pasta do jogo: ${game.dir}`,
    `Arquivo que abre o jogo: ${game.entry}`,
    'O que eu quero: ',
  ].join('\n')
}

/** Recarrega as contas ligadas do jogo quando um arquivo da pasta muda. */
function watchGame(game, reloadGame) {
  if (watchers.has(game.id)) return
  let timer = null
  try {
    const watcher = fs.watch(game.dir, { recursive: true }, (_event, file) => {
      if (file && IGNORED.test(file)) return
      clearTimeout(timer)
      timer = setTimeout(() => reloadGame(game.id), RELOAD_DELAY)
    })
    watcher.on('error', () => stopWatching(game.id))
    watchers.set(game.id, watcher)
  } catch { /* pasta sumiu: sem recarga automática */ }
}

function stopWatching(id) {
  watchers.get(id)?.close()
  watchers.delete(id)
}

async function improveWithClaude({ parent, game, reloadGame }) {
  clipboard.writeText(requestText(game))
  watchGame(game, reloadGame)
  const opened = await shell.openExternal('claude://').then(() => true, () => false)
  await dialog.showMessageBox(parent, {
    type: 'info',
    title: 'Melhorar com o Claude',
    message: 'O pedido foi copiado.',
    detail: [
      opened ? 'O app do Claude foi aberto.' : 'Abra o app do Claude.',
      'Na aba Code, comece uma conversa, cole com Ctrl+V e escreva no fim o que você quer mudar no jogo.',
      '',
      'Enquanto o Claude mexe nos arquivos, o jogo recarrega sozinho aqui no IdleFox.',
    ].join('\n'),
    buttons: ['OK'],
  })
}

module.exports = { improveWithClaude, watchGame, stopWatching, requestText, SKILL }
