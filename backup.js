// Exporta e importa contas (com as sessões abertas) e configurações em um arquivo protegido
// por senha. O Chromium mantém os arquivos das contas travados enquanto o app usa as sessões,
// então a cópia acontece ao iniciar, antes de qualquer conta abrir: o app deixa uma tarefa
// pendente, reinicia e a executa.
//
// Arquivo: "IDLEFOX1" | sal (16) | iv (12) | AES-256-GCM(gzip(itens)) | autenticação (16)
// Item: tamanho do cabeçalho (u32) | cabeçalho JSON { path, size } | conteúdo
const { safeStorage } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { promisify } = require('node:util')

const MAGIC = Buffer.from('IDLEFOX1')
const SALT = 16
const IV = 12
const TAG = 16
const HEADER = MAGIC.length + SALT + IV
const DATA_ENTRY = 'dados.json'
const ID = /^[a-z0-9-]{1,80}$/
const LAYOUTS = ['single', 'cols2', 'cols3', 'grid']

// Só o que guarda login e progresso; caches ficam de fora.
const KEEP = /^(Local Storage|IndexedDB|File System|databases|WebStorage|Network\/Cookies(-journal)?$)/
const SKIP = /(^|\/)(LOCK|CacheStorage)(\/|$)/

const isAccountFile = (relative) => KEEP.test(relative) && !SKIP.test(relative)
const partitionDir = (userData, partition) => path.join(userData, 'Partitions', partition.replace('persist:', ''))
const deriveKey = (password, salt) =>
  promisify(crypto.scrypt)(password.normalize('NFKC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 })

// O processo anterior pode demorar um instante para soltar os arquivos.
async function retry(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      if (attempt >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err
      await new Promise((r) => setTimeout(r, 250))
    }
  }
}

// ---------- Escrita ----------

function entryHeader(name, size) {
  const json = Buffer.from(JSON.stringify({ path: name, size }))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(json.length)
  return Buffer.concat([length, json])
}

async function* listEntries(userData, data) {
  // Logins salvos são cifrados para este PC: em outro, não abririam.
  const json = Buffer.from(JSON.stringify(data, (key, value) => (key === 'logins' ? undefined : value)))
  yield entryHeader(DATA_ENTRY, json.length)
  yield json
  for (const account of data.games.flatMap((g) => g.accounts)) {
    const dir = partitionDir(userData, account.partition)
    if (!fs.existsSync(dir)) continue
    for (const item of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!item.isFile()) continue
      const full = path.join(item.parentPath, item.name)
      const relative = path.relative(dir, full).replaceAll('\\', '/')
      if (!isAccountFile(relative)) continue
      const handle = await retry(() => fs.promises.open(full, 'r'))
      try {
        const { size } = await handle.stat()
        yield entryHeader(`contas/${account.id}/${relative}`, size)
        if (size) yield* handle.createReadStream({ end: size - 1, autoClose: false })
      } finally {
        await handle.close()
      }
    }
  }
}

async function writeBackup({ userData, data, file, key, salt }) {
  const tmp = `${file}.tmp`
  const iv = crypto.randomBytes(IV)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  try {
    fs.writeFileSync(tmp, Buffer.concat([MAGIC, salt, iv]))
    await pipeline(Readable.from(listEntries(userData, data)), zlib.createGzip(), cipher, fs.createWriteStream(tmp, { flags: 'a' }))
    fs.appendFileSync(tmp, cipher.getAuthTag())
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

// ---------- Leitura ----------

async function readHeader(file) {
  const handle = await fs.promises.open(file, 'r')
  try {
    const { size } = await handle.stat()
    const header = Buffer.alloc(HEADER)
    const tag = Buffer.alloc(TAG)
    if (size <= HEADER + TAG) return null
    await handle.read(header, 0, HEADER, 0)
    await handle.read(tag, 0, TAG, size - TAG)
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) return null
    return { size, tag, salt: header.subarray(MAGIC.length, MAGIC.length + SALT), iv: header.subarray(MAGIC.length + SALT) }
  } finally {
    await handle.close()
  }
}

// Sem `staging`, só confere a senha e a integridade. Com ele, extrai. O conteúdo só é
// confiável depois que esta função termina: a autenticação é verificada no fim.
async function readBackup(file, key, staging) {
  const header = await readHeader(file)
  if (!header) throw new Error('Esse arquivo não é um backup do IdleFox.')
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.iv)
  decipher.setAuthTag(header.tag)
  let data = null

  await pipeline(
    fs.createReadStream(file, { start: HEADER, end: header.size - TAG - 1 }), decipher, zlib.createGunzip(),
    async (source) => {
      const chunks = source[Symbol.asyncIterator]()
      let buffer = Buffer.alloc(0)
      const more = async () => {
        const { value, done } = await chunks.next()
        if (!done) buffer = buffer.length ? Buffer.concat([buffer, value]) : value
        return !done
      }
      const take = async (size) => {
        while (buffer.length < size) if (!(await more())) throw new Error('arquivo incompleto')
        const part = buffer.subarray(0, size)
        buffer = buffer.subarray(size)
        return part
      }
      while (buffer.length || await more()) {
        const length = (await take(4)).readUInt32BE()
        if (length > 65_536) throw new Error('cabeçalho inválido')
        const entry = JSON.parse((await take(length)).toString())
        if (entry.path === DATA_ENTRY) {
          data = JSON.parse((await take(entry.size)).toString())
          continue
        }
        const target = staging && path.join(staging, safeEntryPath(entry.path))
        if (target) fs.mkdirSync(path.dirname(target), { recursive: true })
        const out = target && fs.openSync(target, 'w')
        try {
          for (let left = entry.size; left > 0;) {
            if (!buffer.length && !(await more())) throw new Error('arquivo incompleto')
            const part = buffer.subarray(0, left)
            buffer = buffer.subarray(part.length)
            left -= part.length
            if (out) fs.writeSync(out, part)
          }
        } finally {
          if (out) fs.closeSync(out)
        }
      }
    },
  )
  return data
}

// Nada do arquivo pode ser gravado fora da pasta da própria conta.
function safeEntryPath(name) {
  const [root, id, ...rest] = String(name).split('/')
  const valid = root === 'contas' && ID.test(id) && isAccountFile(rest.join('/'))
    && rest.every((part) => part && part !== '.' && part !== '..' && !/[\\:]/.test(part))
  if (!valid) throw new Error('caminho inválido no arquivo')
  return path.join(id, ...rest)
}

// ---------- Importação ----------

const text = (value, fallback) => (typeof value === 'string' && value.trim() ? value.slice(0, 60) : fallback)

// Copia só os campos conhecidos: o arquivo pode ter vindo de outra pessoa.
function cleanGame(game) {
  if (!game || !ID.test(game.id) || !Array.isArray(game.accounts)) return null
  const clean = {
    id: game.id,
    name: text(game.name, 'Jogo'),
    icon: /^data:image\//.test(game.icon) ? game.icon : null,
    collapsed: !!game.collapsed,
    accounts: game.accounts.filter((a) => ID.test(a?.id)).map((a) => ({
      id: a.id,
      name: text(a.name, 'Conta'),
      partition: `persist:conta-${a.id}`,
      open: false, // a mesma conta ligada em dois PCs pode derrubar uma das sessões
      muted: !!a.muted,
      onTop: !!a.onTop,
      log: [{ at: Date.now(), text: 'importada' }],
    })),
  }
  if (typeof game.dir === 'string' && typeof game.entry === 'string') {
    if (!/^[a-z]:\\/i.test(game.dir)) return null
    return { ...clean, dir: game.dir, entry: game.entry }
  }
  return /^https?:\/\//.test(game.url) ? { ...clean, url: game.url } : null
}

// Soma ao que já existe. A mesma conta é substituída pela do arquivo.
function mergeData(current, incoming) {
  const merged = structuredClone(current)
  for (const game of (incoming.games ?? []).map(cleanGame).filter(Boolean)) {
    for (const existing of merged.games) {
      existing.accounts = existing.accounts.filter((a) => !game.accounts.some((b) => b.id === a.id))
    }
    const same = merged.games.find((g) => g.id === game.id || (game.url && g.url === game.url))
    if (same) same.accounts.push(...game.accounts)
    else merged.games.push(game)
  }
  if (LAYOUTS.includes(incoming.layout)) merged.layout = incoming.layout
  for (const key of ['eco', 'keepAwake', 'leftCollapsed', 'rightCollapsed']) {
    if (typeof incoming[key] === 'boolean') merged[key] = incoming[key]
  }
  return merged
}

async function importBackup({ userData, data, file, key }) {
  const staging = path.join(userData, 'importacao')
  fs.rmSync(staging, { recursive: true, force: true })
  try {
    const incoming = await readBackup(file, key, staging)
    const merged = mergeData(data, incoming)
    const imported = (incoming.games ?? []).map(cleanGame).filter(Boolean).flatMap((g) => g.accounts)
    for (const account of imported) {
      const target = partitionDir(userData, account.partition)
      const old = `${target}.antiga`
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.rmSync(old, { recursive: true, force: true })
      if (fs.existsSync(target)) await retry(() => fs.promises.rename(target, old))
      const source = path.join(staging, account.id)
      if (fs.existsSync(source)) await retry(() => fs.promises.rename(source, target))
      fs.rmSync(old, { recursive: true, force: true })
    }
    return { merged, count: imported.length }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

// ---------- Tarefa pendente entre um reinício e outro ----------

const jobFile = (userData) => path.join(userData, 'tarefa-pendente.json')

// A chave vai cifrada pelo Windows para este usuário, e some assim que é lida.
function saveJob(userData, { type, file, key, salt }) {
  fs.writeFileSync(jobFile(userData), JSON.stringify({
    type, file, salt: salt.toString('base64'),
    key: safeStorage.encryptString(key.toString('base64')).toString('base64'),
  }))
}

function takeJob(userData) {
  let job
  try {
    job = JSON.parse(fs.readFileSync(jobFile(userData), 'utf8'))
  } catch {
    return null
  } finally {
    fs.rmSync(jobFile(userData), { force: true })
  }
  return {
    ...job,
    salt: Buffer.from(job.salt, 'base64'),
    key: Buffer.from(safeStorage.decryptString(Buffer.from(job.key, 'base64')), 'base64'),
  }
}

async function prepareExport(userData, file, password) {
  const salt = crypto.randomBytes(SALT)
  saveJob(userData, { type: 'export', file, salt, key: await deriveKey(password, salt) })
}

// Devolve uma mensagem de erro, ou null se a tarefa ficou pronta para o reinício.
async function prepareImport(userData, file, password) {
  const header = await readHeader(file).catch(() => null)
  if (!header) return 'Esse arquivo não é um backup do IdleFox.'
  const key = await deriveKey(password, header.salt)
  try {
    await readBackup(file, key)
  } catch {
    return 'Senha incorreta ou arquivo danificado.'
  }
  saveJob(userData, { type: 'import', file, salt: header.salt, key })
  return null
}

// Executa a tarefa pendente. Chamar antes de abrir qualquer sessão de jogo.
async function runPendingJob(userData, store) {
  let job = null
  try {
    job = takeJob(userData)
    if (!job) return null
    if (job.type === 'export') {
      await writeBackup({ userData, data: store.data, ...job })
      return {
        type: 'info',
        message: 'Contas exportadas',
        detail: `Arquivo: ${job.file}\n\nEle dá acesso às suas contas. Não envie a ninguém e não perca a senha: sem ela, não há como abrir o arquivo.`,
      }
    }
    const { merged, count } = await importBackup({ userData, data: store.data, ...job })
    store.data = merged
    store.save()
    return {
      type: 'info',
      message: count === 1 ? '1 conta importada' : `${count} contas importadas`,
      detail: 'Elas chegam desligadas. Clique em cada uma para ligar.',
    }
  } catch (err) {
    return {
      type: 'error',
      message: job?.type === 'import' ? 'Não foi possível importar' : 'Não foi possível exportar',
      detail: err.message,
    }
  }
}

module.exports = { prepareExport, prepareImport, runPendingJob }
