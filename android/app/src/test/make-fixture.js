// Gera src/test/resources/exemplo.idlefox com o backup.js da versão Windows e contas inventadas.
// Uso: node android/app/src/test/make-fixture.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const load = Module._load
const electron = { safeStorage: { encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() } }
Module._load = (name, ...rest) => (name === 'electron' ? electron : load(name, ...rest))
const { prepareExport, runPendingJob } = require('../../../../backup.js')

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlefox-exemplo-'))
const file = path.join(__dirname, 'resources', 'exemplo.idlefox')
const account = (id, name) => ({ id, name, partition: `persist:conta-${id}`, open: true })
const data = {
  games: [
    { id: 'jogo-1', name: 'Jogo Um', url: 'https://um.example/', icon: 'data:image/png;base64,AA==', accounts: [account('a1', 'Principal'), account('a2', 'Reserva')] },
    { id: 'jogo-pasta', name: 'Pasta', dir: 'C:\\jogos\\x', entry: 'index.html', accounts: [account('b1', 'Local')] },
  ],
}
const write = (id, name, content) => {
  const target = path.join(userData, 'Partitions', `conta-${id}`, name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
}
write('a1', 'Local Storage/leveldb/000003.log', 'progresso da principal')
write('a1', 'Network/Cookies', 'cookies da principal')
write('a1', 'Cache/nao-exportar', 'x')
write('a2', 'IndexedDB/https_um.example_0.indexeddb.leveldb/grande.ldb', Buffer.alloc(300_001, 'idlefox'))
write('a2', 'Local Storage/leveldb/vazio.log', '')

prepareExport(userData, file, 'senha ção ①')
  .then(() => runPendingJob(userData, { data }))
  .then((result) => console.log(result.message))
  .finally(() => fs.rmSync(userData, { recursive: true, force: true }))
