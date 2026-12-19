// Guarda logins dos jogos para entrar sozinho. A senha é cifrada pelo Windows e só pode ser
// aberta neste PC, pelo mesmo usuário. Cada login vale para uma conta e um endereço.
const { dialog, ipcMain, safeStorage } = require('electron')
const { siteOf } = require('./links')

const MAX_FAILURES = 2
const PENDING_MS = 60_000

// findByWebContents(wc) -> { game, account } | null
function setupLogins({ getWindow, findByWebContents, save, log }) {
  const pending = new WeakMap() // webContents -> { type, origin, at, user, password }
  const declined = new Set() // "Agora não" vale até fechar o app

  // Só o próprio site do jogo, na tela do jogo. Janelas de Google e Discord ficam de fora.
  function contextOf(event) {
    const found = findByWebContents(event.sender)
    const origin = event.senderFrame?.origin
    const site = siteOf(origin)
    if (!found || !site || site !== siteOf(found.game.url)) return null
    return { ...found, origin, saved: found.account.logins?.[origin] }
  }

  function open(saved) {
    try {
      return JSON.parse(safeStorage.decryptString(Buffer.from(saved.secret, 'base64')))
    } catch {
      return null // veio de outro PC ou usuário
    }
  }

  function takePending(event, origin) {
    const item = pending.get(event.sender)
    pending.delete(event.sender)
    return item && item.origin === origin && Date.now() - item.at < PENDING_MS ? item : null
  }

  async function offerToSave({ game, account, origin, saved }, { user, password }) {
    const current = saved && open(saved)
    if (current?.user === user && current.password === password) {
      Object.assign(saved, { auto: saved.auto || saved.failures > 0, failures: 0 })
      return save()
    }
    const key = `${account.id}|${origin}`
    if (declined.has(key) || !safeStorage.isEncryptionAvailable()) return
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'question',
      message: current ? `Atualizar o login salvo de ${game.name}?` : `Entrar sozinho em ${game.name}?`,
      detail: `O IdleFox guarda o login de "${account.name}" e entra por você quando a tela de login aparecer.\n\nA senha fica cifrada neste PC e só é usada em ${new URL(origin).host}.`,
      buttons: ['Salvar', 'Agora não'],
      defaultId: 0,
      cancelId: 1,
    })
    if (response !== 0) return declined.add(key)
    const secret = safeStorage.encryptString(JSON.stringify({ user, password })).toString('base64')
    account.logins = { ...account.logins, [origin]: { secret, auto: true, failures: 0 } }
    log(account, 'login salvo')
    save()
  }

  ipcMain.handle('login:has', (event) => !!contextOf(event)?.saved?.auto)
  ipcMain.handle('login:get', (event) => {
    const saved = contextOf(event)?.saved
    return saved?.auto ? open(saved) : null
  })
  ipcMain.on('login:attempt', (event, { user, password }) => {
    const context = contextOf(event)
    if (!context) return
    pending.set(event.sender, { type: 'user', origin: context.origin, at: Date.now(), user: String(user), password: String(password) })
  })
  ipcMain.on('login:auto', (event) => {
    const context = contextOf(event)
    if (context) pending.set(event.sender, { type: 'auto', origin: context.origin, at: Date.now() })
  })
  ipcMain.on('login:done', (event) => {
    const context = contextOf(event)
    const item = context && takePending(event, context.origin)
    if (!item) return
    if (item.type === 'user') return offerToSave(context, item)
    if (context.saved) context.saved.failures = 0
    log(context.account, 'entrou sozinho')
    save()
  })
  ipcMain.on('login:failed', (event) => {
    const context = contextOf(event)
    const item = context && takePending(event, context.origin)
    if (item?.type !== 'auto' || !context.saved) return
    context.saved.failures++
    // Senha trocada ou verificação extra: insistir poderia bloquear a conta.
    if (context.saved.failures >= MAX_FAILURES) context.saved.auto = false
    log(context.account, context.saved.auto ? 'não conseguiu entrar sozinho' : 'login automático desligado após falhas')
    save()
  })
}

const loginsOf = (account) => Object.values(account.logins ?? {})

// Itens para o menu da conta.
function loginMenu(account, save) {
  const logins = loginsOf(account)
  const auto = logins.some((l) => l.auto)
  return [
    {
      label: 'Entrar sozinho',
      type: 'checkbox',
      enabled: logins.length > 0,
      checked: auto,
      click: () => {
        for (const login of logins) Object.assign(login, { auto: !auto, failures: 0 })
        save()
      },
    },
    {
      label: 'Esquecer login salvo',
      enabled: logins.length > 0,
      click: () => {
        delete account.logins
        save()
      },
    },
  ]
}

module.exports = { setupLogins, loginMenu }
