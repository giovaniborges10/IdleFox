// Controla o ritmo do requestAnimationFrame dos jogos, onde muitos calculam os ganhos:
// - normal: ritmo do monitor; se o Chromium parar de desenhar (minimizado ou oculto),
//   um timer assume depois de 40 ms;
// - econômico ou fora da tela: o main envia um intervalo mínimo entre quadros.
// Nesse caso também segura as animações CSS contínuas (brilhos, flutuações): elas não passam
// pelo requestAnimationFrame e sozinhas fariam a tela ser redesenhada no ritmo do monitor.
// O jogo não recebe acesso a nada do app.
const { contextBridge, ipcRenderer } = require('electron')

const NATIVE_TIMEOUT = 40
const SCAN_MS = 500 // busca de animações novas

contextBridge.executeInMainWorld({
  args: [
    NATIVE_TIMEOUT,
    SCAN_MS,
    (apply) => {
      ipcRenderer.on('pace', (_e, pace) => apply(pace))
      ipcRenderer.invoke('pace').then(apply, () => {})
    },
  ],
  func: (nativeTimeout, scanMs, subscribe) => {
    const request = window.requestAnimationFrame.bind(window)
    const cancel = window.cancelAnimationFrame.bind(window)
    // hold: o que fazer com as animações contínuas ('none', 'step' ou 'pause')
    let pace = { interval: 0, hidden: false, hold: 'none' }
    let queue = new Map()
    let batch = new Map()
    let nextId = 1
    let frame = 0
    let timer = 0
    let scheduled = false
    let lastRun = 0
    let lastTime = 0

    function unschedule() {
      cancel(frame)
      clearTimeout(timer)
      scheduled = false
    }

    function run(time) {
      unschedule()
      lastRun = performance.now()
      // O tempo nunca anda para trás entre as duas fontes.
      lastTime = Math.max(lastTime, time ?? lastRun)
      batch = queue
      queue = new Map()
      for (const callback of batch.values()) {
        try {
          callback(lastTime)
        } catch (err) {
          reportError(err)
        }
      }
    }

    function waitNative() {
      frame = request(run)
      timer = setTimeout(run, nativeTimeout)
    }

    function schedule() {
      if (scheduled || !queue.size) return
      scheduled = true
      const wait = pace.interval ? lastRun + pace.interval - performance.now() : 0
      if (pace.hidden) timer = setTimeout(run, Math.max(0, wait))
      else if (wait > 4) timer = setTimeout(waitNative, wait - 4) // folga para o próximo quadro do monitor
      else waitNative()
    }

    function enqueue(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback is not a function')
      const id = nextId++
      queue.set(id, callback)
      schedule()
      return id
    }

    // ---------- Animações CSS contínuas ----------

    const held = new Set() // pausadas por nós e avançadas à mão
    const shadowRoots = new Set() // document.getAnimations() não enxerga dentro delas
    let stepTimer = 0
    let stepId = 0
    let lastStep = 0
    let lastScan = -Infinity

    const attachShadow = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (...args) {
      const root = attachShadow.apply(this, args)
      shadowRoots.add(new WeakRef(root))
      return root
    }

    function* allAnimations() {
      yield* document.getAnimations()
      for (const ref of shadowRoots) {
        const root = ref.deref()
        if (!root) shadowRoots.delete(ref)
        else if (root.isConnected) yield* root.getAnimations()
      }
    }

    function holdNewAnimations() {
      for (const animation of allAnimations()) {
        if (animation.playState !== 'running' || animation.timeline !== document.timeline) continue
        // As curtas seguem normais: o jogo pode esperar pelo fim delas.
        if (!(animation.effect?.getComputedTiming().endTime > 60_000)) continue
        animation.pause()
        held.add(animation)
      }
    }

    function stepAnimations() {
      if (pace.hold === 'none') return
      const now = performance.now()
      const elapsed = now - lastStep
      lastStep = now
      for (const animation of held) {
        // O próprio jogo cancelou ou retomou: deixa de ser nossa.
        if (animation.playState !== 'paused') held.delete(animation)
        else if (pace.hold === 'step') animation.currentTime = (animation.currentTime ?? 0) + elapsed * animation.playbackRate
      }
      if (now - lastScan >= scanMs) {
        lastScan = now
        holdNewAnimations()
      }
      // Fora da tela ninguém vê: basta manter o tempo certo de vez em quando.
      if (held.size && !pace.hidden && pace.hold === 'step') stepId = enqueue(stepAnimations)
      else stepTimer = setTimeout(stepAnimations, scanMs)
    }

    function updateAnimations(previousHold) {
      clearTimeout(stepTimer)
      window.cancelAnimationFrame(stepId)
      if (pace.hold !== 'none') {
        if (previousHold !== 'step') lastStep = performance.now()
        lastScan = -Infinity
        stepAnimations()
        return
      }
      for (const animation of held) if (animation.playState === 'paused') animation.play()
      held.clear()
    }

    window.requestAnimationFrame = enqueue
    window.cancelAnimationFrame = (id) => {
      queue.delete(id)
      batch.delete(id)
    }
    subscribe((next) => {
      const previousHold = pace.hold
      pace = next
      unschedule()
      updateAnimations(previousHold)
      schedule()
    })
  },
})
