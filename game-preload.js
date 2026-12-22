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
// Avanço das animações seguradas na tela. A cada quadro, o Chromium as redesenharia 30 vezes por
// segundo; uns 8 a 10 bastam para enfeites, e elas mantêm a velocidade.
const STEP_MS = 100
// As que mudam tamanho ou posição no layout (altura de barras, por exemplo) fazem a página
// recalcular tudo a cada avanço: essas avançam a cada dois passos, umas 4 vezes por segundo.
const LAYOUT_STEP_MS = 230

contextBridge.executeInMainWorld({
  args: [
    NATIVE_TIMEOUT,
    SCAN_MS,
    (apply) => {
      ipcRenderer.on('pace', (_e, pace) => apply(pace))
      ipcRenderer.invoke('pace').then(apply, () => {})
    },
    (message, value) => ipcRenderer.sendSync('prompt', { message, value }),
    STEP_MS,
    LAYOUT_STEP_MS,
  ],
  func: (nativeTimeout, scanMs, subscribe, askText, stepMs, layoutStepMs) => {
    'use strict' // sem isto, chamadas soltas do jogo em um iframe valeriam para a página de fora
    function control(win, initialPace) {
      const { setTimeout, clearTimeout } = win
      const request = win.requestAnimationFrame.bind(win)
      const cancel = win.cancelAnimationFrame.bind(win)
      const children = new Map() // janela interna -> função que muda o ritmo dela
      let doc = win.document
      // hold: o que fazer com as animações contínuas ('none', 'step' ou 'pause')
      let pace = initialPace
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
        lastRun = win.performance.now()
        // O tempo nunca anda para trás entre as duas fontes.
        lastTime = Math.max(lastTime, time ?? lastRun)
        batch = queue
        queue = new Map()
        for (const callback of batch.values()) {
          try {
            callback(lastTime)
          } catch (err) {
            win.reportError(err)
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
        const wait = pace.interval ? lastRun + pace.interval - win.performance.now() : 0
        if (pace.hidden) timer = setTimeout(run, Math.max(0, wait))
        else if (wait > 4) timer = setTimeout(waitNative, wait - 4) // folga para o próximo quadro do monitor
        else waitNative()
      }

      function enqueue(callback) {
        if (typeof callback !== 'function') throw new TypeError('callback is not a function')
        if (win.document !== doc) restart()
        const id = nextId++
        queue.set(id, callback)
        schedule()
        return id
      }

      // ---------- Animações CSS contínuas ----------

      const held = new Set() // pausadas por nós e avançadas à mão
      const layoutHeld = new Set() // das seguradas, as que mexem no layout
      const shadowRoots = new Set() // document.getAnimations() não enxerga dentro delas
      let stepTimer = 0
      let stepId = 0
      let lastStep = 0
      let lastLayoutStep = 0
      let lastScan = -Infinity

      const { attachShadow } = win.Element.prototype
      win.Element.prototype.attachShadow = function (...args) {
        const root = attachShadow.apply(this, args)
        shadowRoots.add(new WeakRef(root))
        watchFrames(root)
        return root
      }

      function* allAnimations() {
        yield* win.document.getAnimations()
        for (const ref of shadowRoots) {
          const root = ref.deref()
          if (!root) shadowRoots.delete(ref)
          else if (root.isConnected) yield* root.getAnimations()
        }
      }

      function holdNewAnimations() {
        for (const animation of allAnimations()) {
          if (animation.playState !== 'running' || animation.timeline !== win.document.timeline) continue
          // As curtas seguem normais: o jogo pode esperar pelo fim delas.
          if (!(animation.effect?.getComputedTiming().endTime > 60_000)) continue
          animation.pause()
          held.add(animation)
          if (changesLayout(animation)) layoutHeld.add(animation)
        }
      }

      // Transform, opacity, cores e sombras não mudam o tamanho de nada na página.
      const LAYOUT_PROPERTY = /^(width|height|min|max|top|left|right|bottom|inset|margin|padding|font|line|letter|word|border.*Width|flex|grid|gap|rowGap|columnGap)/
      function changesLayout(animation) {
        try {
          return animation.effect.getKeyframes().some((frame) => Object.keys(frame).some((key) => LAYOUT_PROPERTY.test(key)))
        } catch {
          return false
        }
      }

      function stepAnimations() {
        if (pace.hold === 'none') return
        const now = win.performance.now()
        const elapsed = now - lastStep
        lastStep = now
        const layoutElapsed = now - lastLayoutStep
        const layoutTurn = layoutElapsed >= layoutStepMs
        if (layoutTurn) lastLayoutStep = now
        for (const animation of held) {
          // O próprio jogo cancelou ou retomou: deixa de ser nossa.
          if (animation.playState !== 'paused') {
            held.delete(animation)
            layoutHeld.delete(animation)
          } else if (pace.hold !== 'step') continue
          else if (!layoutHeld.has(animation)) animation.currentTime = (animation.currentTime ?? 0) + elapsed * animation.playbackRate
          else if (layoutTurn) animation.currentTime = (animation.currentTime ?? 0) + layoutElapsed * animation.playbackRate
        }
        if (now - lastScan >= scanMs) {
          lastScan = now
          holdNewAnimations()
        }
        // Fora da tela ninguém vê: basta manter o tempo certo de vez em quando.
        // O avanço espera o próximo quadro do jogo, para não desenhar a tela uma vez a mais.
        if (held.size && !pace.hidden && pace.hold === 'step') stepTimer = setTimeout(() => { stepId = enqueue(stepAnimations) }, stepMs)
        else stepTimer = setTimeout(stepAnimations, scanMs)
      }

      function updateAnimations(previousHold) {
        clearTimeout(stepTimer)
        win.cancelAnimationFrame(stepId)
        if (pace.hold !== 'none') {
          if (previousHold !== 'step') lastStep = lastLayoutStep = win.performance.now()
          lastScan = -Infinity
          stepAnimations()
          return
        }
        for (const animation of held) if (animation.playState === 'paused') animation.play()
        held.clear()
        layoutHeld.clear()
      }

      // ---------- Páginas internas ----------

      // Quando o jogo cria um iframe do próprio site, o Chromium pode reaproveitar a janela vazia
      // inicial, e nela o preload nunca roda. Por isso a página de fora controla a de dentro.
      function adopt(frame) {
        let child
        try {
          child = frame.contentWindow
          if (!child?.document) return
        } catch {
          return // outro site: lá o preload roda normalmente
        }
        if (children.has(child) || !/native code/.test(win.Function.prototype.toString.call(child.requestAnimationFrame))) return
        children.set(child, control(child, pace))
        // A janela é a mesma, mas os timers do documento vazio se perdem quando a página chega.
        frame.addEventListener('load', () => children.get(child)?.(pace))
      }

      function watchFrames(root) {
        const scan = () => { for (const frame of root.querySelectorAll('iframe')) adopt(frame) }
        new win.MutationObserver((changes) => {
          if (changes.some((c) => c.addedNodes.length)) scan()
        }).observe(root, { childList: true, subtree: true })
        scan()
      }

      function restart() {
        doc = win.document
        unschedule()
        queue.clear()
        held.clear()
        padListeners = []
        lastRun = 0
        lastTime = 0
        watchFrames(doc)
        updateAnimations('none')
      }

      function setPace(next) {
        if (win.document !== doc) restart()
        const previousHold = pace.hold
        pace = next
        unschedule()
        updateAnimations(previousHold)
        updatePads()
        schedule()
        for (const [child, setChildPace] of children) {
          if (child.closed) children.delete(child)
          else setChildPace(next)
        }
      }

      // ---------- Controles de videogame ----------

      // Uma consulta do jogo, ou só o pedido de aviso, já faz o Chromium procurar controles 250
      // vezes por segundo. Sem ritmo definido ainda, espera: o econômico pode estar ligado.
      const padsBlocked = () => pace.interval > 0 || !!pace.unknown
      const isPadEvent = (type) => type === 'gamepadconnected' || type === 'gamepaddisconnected'
      let padListeners = []
      const { addEventListener, removeEventListener } = win
      win.addEventListener = function (...args) {
        if ((this ?? win) === win && isPadEvent(args[0])) {
          if (win.document !== doc) restart()
          padListeners.push(args)
          if (padsBlocked()) return
        }
        return addEventListener.apply(this ?? win, args)
      }
      win.removeEventListener = function (...args) {
        if ((this ?? win) === win) padListeners = padListeners.filter((l) => l[0] !== args[0] || l[1] !== args[1])
        return removeEventListener.apply(this ?? win, args)
      }
      function updatePads() {
        const change = padsBlocked() ? removeEventListener : addEventListener
        for (const args of padListeners) change.apply(win, args)
      }
      const { getGamepads } = win.Navigator.prototype
      if (getGamepads) {
        win.Navigator.prototype.getGamepads = function () {
          return padsBlocked() ? [null, null, null, null] : getGamepads.call(this)
        }
      }

      // ---------- Caixa de digitar ----------

      // O Electron não tem window.prompt: quem mostra a caixa é o app. Onde não houver resposta
      // do app (versão Android), fica a do próprio navegador.
      const nativePrompt = win.prompt
      win.prompt = function (message, value) {
        const answer = askText(message === undefined ? '' : String(message), value === undefined ? '' : String(value))
        return answer === undefined ? nativePrompt.call(win, message, value) : answer
      }

      win.requestAnimationFrame = enqueue
      win.cancelAnimationFrame = (id) => {
        queue.delete(id)
        batch.delete(id)
      }
      watchFrames(doc)
      updateAnimations('none')
      return setPace
    }

    subscribe(control(window, { interval: 0, hidden: false, hold: 'none', unknown: true }))
  },
})
