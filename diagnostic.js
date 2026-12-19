// Mede quanto os jogos na tela custam em cada ritmo e onde o tempo é gasto.
// O relatório só tem contagens e tempos: nada de textos da página, contas ou endereços.
const { app, screen } = require('electron')
const os = require('node:os')

const TIMES = { settle: 1500, cpu: 5000, trace: 2000 }

const MODES = [
  ['normal', { interval: 0, hidden: false, hold: 'none' }],
  ['econômico, animações soltas', { interval: 33, hidden: false, hold: 'none' }],
  ['econômico atual', { interval: 33, hidden: false, hold: 'step' }],
  ['econômico, animações paradas', { interval: 33, hidden: false, hold: 'pause' }],
  ['11 fps, animações paradas', { interval: 90, hidden: false, hold: 'pause' }],
]

const CATEGORIES = ['devtools.timeline', 'blink', 'cc', 'viz', 'gpu', 'ui', 'views', 'toplevel', 'base', 'mojom']

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// Roda dentro da página. Só conta elementos e animações.
function scanPage() {
  const result = { elementos: 0, shadow: 0, backdrop: 0, filtro: 0, mistura: 0, videos: 0, canvas: [], animacoes: {} }
  const visible = (el) => el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true
  const visit = (root) => {
    for (const el of root.querySelectorAll('*')) {
      result.elementos++
      if (el.shadowRoot) {
        result.shadow++
        visit(el.shadowRoot)
      }
      if (!visible(el)) continue
      const style = getComputedStyle(el)
      if (style.backdropFilter !== 'none') result.backdrop++
      if (style.filter !== 'none') result.filtro++
      if (style.mixBlendMode !== 'normal') result.mistura++
      if (el.localName === 'video' && !el.paused) result.videos++
      if (el.localName === 'canvas') result.canvas.push(`${el.width}x${el.height}`)
    }
    for (const animation of root.getAnimations()) {
      if (!['running', 'paused'].includes(animation.playState) || !animation.effect) continue
      const target = animation.effect.target
      const properties = new Set(animation.effect.getKeyframes().flatMap((frame) => Object.keys(frame)
        .filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key))))
      const key = [
        animation.effect.getComputedTiming().endTime > 60_000 ? 'contínua' : 'curta',
        target && visible(target) ? 'visível' : 'invisível',
        [...properties].sort().join('+') || '?',
      ].join(' ')
      result.animacoes[key] = (result.animacoes[key] ?? 0) + 1
    }
  }
  visit(document)
  return result
}

function roleOf(metric, gamePids) {
  if (gamePids.has(metric.pid)) return 'jogos na tela'
  return { Browser: 'principal', GPU: 'vídeo' }[metric.type] ?? 'outros'
}

async function measureCpu(gamePids) {
  const read = () => new Map(app.getAppMetrics().map((m) => [m.pid, { role: roleOf(m, gamePids), cpu: m.cpu.cumulativeCPUUsage ?? 0 }]))
  const before = read()
  const start = performance.now()
  await wait(TIMES.cpu)
  const seconds = (performance.now() - start) / 1000
  const use = {}
  for (const [pid, { role, cpu }] of read()) {
    if (before.has(pid)) use[role] = (use[role] ?? 0) + ((cpu - before.get(pid).cpu) / seconds) * 100
  }
  return use
}

// Tempo próprio de cada evento, sem contar o que está dentro dele.
function summarizeTrace(events, roles, seconds) {
  const threadNames = new Map()
  const threads = new Map()
  for (const e of events) {
    const thread = `${e.pid}:${e.tid}`
    if (e.ph === 'M' && e.name === 'thread_name') threadNames.set(thread, e.args?.name ?? '?')
    if (e.ph !== 'X' || !roles.has(e.pid)) continue
    if (!threads.has(thread)) threads.set(thread, [])
    threads.get(thread).push(e)
  }
  const totals = new Map()
  for (const [thread, list] of threads) {
    const role = roles.get(list[0].pid)
    const threadName = (threadNames.get(thread) ?? '?').replace(/\/?\d+$/, '')
    if (threadName === 'GpuVSyncThread') continue // só espera o monitor
    list.sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0))
    const stack = []
    for (const e of list) {
      const duration = e.dur ?? 0
      while (stack.length && stack.at(-1).end <= e.ts) stack.pop()
      if (stack.length) stack.at(-1).item.self -= duration
      const key = `${role}|${threadName} > ${e.name}`
      if (!totals.has(key)) totals.set(key, { self: 0, count: 0 })
      const item = totals.get(key)
      item.self += duration
      item.count++
      stack.push({ end: e.ts + duration, item })
    }
  }
  const byRole = {}
  for (const [key, { self, count }] of totals) {
    const [role, name] = key.split('|')
    ;(byRole[role] ??= []).push({ name, percent: self / 1e4 / seconds, rate: count / seconds })
  }
  for (const role of Object.keys(byRole)) {
    byRole[role] = byRole[role].sort((a, b) => b.percent - a.percent).slice(0, 12).filter((i) => i.percent >= 0.3)
  }
  return byRole
}

// O Chromium só grava o processo da página conectada, além dos de vídeo e principal. Por isso
// conecta ao primeiro jogo da tela, só para a gravação de tempos, e desconecta no fim.
async function trace(recorder, gamePids) {
  const events = []
  let finish
  const complete = new Promise((resolve) => { finish = resolve })
  const onMessage = (_e, method, params) => {
    if (method === 'Tracing.dataCollected') for (const event of params.value) events.push(event)
    if (method === 'Tracing.tracingComplete') finish()
  }
  recorder.on('message', onMessage)
  try {
    await recorder.sendCommand('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: CATEGORIES, excludedCategories: ['*'] },
    })
    const start = performance.now()
    await wait(TIMES.trace)
    const seconds = (performance.now() - start) / 1000
    await recorder.sendCommand('Tracing.end')
    await Promise.race([complete, wait(20_000).then(() => { throw new Error('a gravação demorou demais') })])
    const roles = new Map(app.getAppMetrics().map((m) => [m.pid, roleOf(m, gamePids)]).filter(([, role]) => role !== 'outros'))
    return summarizeTrace(events, roles, seconds)
  } finally {
    recorder.off('message', onMessage)
  }
}

const round = (n) => (n ?? 0).toFixed(1)

// targets: [{ name, webContents, size }] dos jogos na tela. setPace(null) volta ao ritmo certo.
async function runDiagnostic({ version, targets, setPace }) {
  const recorder = targets[0].webContents.debugger
  const frames = targets.flatMap((t) => t.webContents.mainFrame.framesInSubtree)
  const gamePids = new Set(frames.map((f) => f.osProcessId))
  const display = screen.getPrimaryDisplay()
  const gpu = app.getGPUFeatureStatus()
  const lines = [
    `Diagnóstico do IdleFox ${version}`,
    `${os.cpus()[0].model.trim()} (${os.cpus().length} núcleos lógicos) | tela ${display.size.width}x${display.size.height} a ${display.displayFrequency} Hz, escala ${display.scaleFactor}`,
    `aceleração: ${['gpu_compositing', 'rasterization', 'webgl', '2d_canvas'].map((k) => `${k}=${gpu[k]}`).join(', ')}`,
    '',
  ]
  for (const target of targets) {
    lines.push(`[${target.name}] área ${target.size}`)
    for (const frame of target.webContents.mainFrame.framesInSubtree) {
      const scan = await frame.executeJavaScript(`(${scanPage})()`).catch(() => null)
      if (!scan || scan.elementos < 5) continue
      const { animacoes, canvas, ...counts } = scan
      lines.push(`  ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')} canvas=${canvas.slice(0, 8).join(',') || 0}${canvas.length > 8 ? ` (+${canvas.length - 8})` : ''}`)
      for (const [key, count] of Object.entries(animacoes).sort((a, b) => b[1] - a[1]).slice(0, 15)) lines.push(`    ${count}x ${key}`)
    }
  }
  recorder.attach()
  try {
    for (const [label, pace] of MODES) {
      setPace(pace)
      await wait(TIMES.settle)
      const cpu = await measureCpu(gamePids)
      const detail = await trace(recorder, gamePids)
      lines.push('', `== ${label}: ${['jogos na tela', 'vídeo', 'principal', 'outros'].map((r) => `${r} ${round(cpu[r])}%`).join(' | ')}`)
      for (const [role, items] of Object.entries(detail)) {
        lines.push(`  ${role}:`)
        for (const item of items) lines.push(`    ${round(item.percent)}% ${Math.round(item.rate)}/s ${item.name}`)
      }
    }
  } finally {
    recorder.detach()
    setPace(null)
  }
  return lines.join('\n')
}

module.exports = { runDiagnostic, TIMES }
