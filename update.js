// Procura, na pasta onde os instaladores são gerados, uma versão mais nova que a atual.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const parts = (version) => version.split('.').map(Number)

function isNewer(a, b) {
  const [x, y] = [parts(a), parts(b)]
  const i = x.findIndex((n, k) => n !== y[k])
  return i !== -1 && x[i] > y[i]
}

function findUpdate(dir, current) {
  let files
  try {
    files = fs.readdirSync(dir)
  } catch {
    return null // pasta ausente: este PC não gera versões
  }
  let best = null
  for (const file of files) {
    const version = /^IdleFox-Setup-(\d+\.\d+\.\d+)\.exe$/.exec(file)?.[1]
    // O .blockmap é gravado por último: sem ele, o instalador ainda está sendo gerado.
    if (!version || !files.includes(`${file}.blockmap`)) continue
    if (isNewer(version, best?.version ?? current)) best = { version, file: path.join(dir, file) }
  }
  return best
}

// Instala em silêncio e reabre o app. Chamar só quando o app já está pronto para sair.
function runInstaller(file) {
  const child = spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' })
  child.on('error', (err) => console.error('Não foi possível atualizar:', err.message))
  child.unref()
}

module.exports = { findUpdate, runInstaller }
