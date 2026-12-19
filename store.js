// Jogos, contas e preferências, em um JSON na pasta de dados do app.
// (O progresso dos jogos não fica aqui: fica no armazenamento do Chromium.)
const fs = require('node:fs')
const path = require('node:path')

const DEFAULTS = {
  version: 2,
  games: [], // { id, name, url | dir + entry, icon, collapsed, accounts: [{ id, name, partition, open, muted, log, usage }] }
  activeId: null, // conta selecionada
  slots: [], // contas visíveis no centro, em ordem
  layout: 'cols2',
  leftCollapsed: false,
  rightCollapsed: false,
  keepAwake: false,
  eco: false,
  trayHintShown: false,
}

// Versão 1: cada jogo era uma conta só, todos na mesma sessão. Manter a partição
// antiga preserva logins e progresso.
function migrateV1(old) {
  return {
    ...DEFAULTS,
    keepAwake: !!old.keepAwake,
    trayHintShown: !!old.trayHintShown,
    activeId: old.activeId ? `${old.activeId}-1` : null,
    games: (old.games ?? []).map(({ open, muted, ...game }) => ({
      ...game,
      accounts: [{ id: `${game.id}-1`, name: 'Conta 1', partition: 'persist:games', open: !!open, muted: !!muted, log: [] }],
    })),
  }
}

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'idlefox.json')
    this.data = structuredClone(DEFAULTS)
    let text
    try {
      text = fs.readFileSync(this.file, 'utf8')
    } catch (err) {
      if (err.code === 'ENOENT') return
      throw err
    }
    let saved
    try {
      saved = JSON.parse(text)
    } catch {
      // Arquivo corrompido: guarda uma cópia em vez de sobrescrever.
      fs.renameSync(this.file, `${this.file}.corrompido-${Date.now()}`)
      return
    }
    if (saved.version === 2) {
      Object.assign(this.data, saved)
    } else {
      fs.copyFileSync(this.file, `${this.file}.v1`)
      this.data = migrateV1(saved)
      this.save()
    }
  }

  save() {
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    fs.renameSync(tmp, this.file)
  }
}

module.exports = { Store }
