// Controla o ritmo do requestAnimationFrame dos jogos, onde muitos calculam os ganhos:
// - normal: ritmo do monitor; se o Chromium parar de desenhar (minimizado ou oculto),
//   um timer assume depois de 40 ms;
// - econômico: o main envia um intervalo mínimo entre quadros.
// O jogo não recebe acesso a nada do app.
const { contextBridge, ipcRenderer } = require('electron')

const NATIVE_TIMEOUT = 40

contextBridge.executeInMainWorld({
  args: [
    NATIVE_TIMEOUT,
    (apply) => {
      ipcRenderer.on('pace', (_e, pace) => apply(pace))
      ipcRenderer.invoke('pace').then(apply, () => {})
    },
  ],
  func: (nativeTimeout, subscribe) => {
    const request = window.requestAnimationFrame.bind(window)
    const cancel = window.cancelAnimationFrame.bind(window)
    let pace = { interval: 0, hidden: false }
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

    window.requestAnimationFrame = (callback) => {
      if (typeof callback !== 'function') throw new TypeError('callback is not a function')
      const id = nextId++
      queue.set(id, callback)
      schedule()
      return id
    }
    window.cancelAnimationFrame = (id) => {
      queue.delete(id)
      batch.delete(id)
    }
    subscribe((next) => {
      pace = next
      unschedule()
      schedule()
    })
  },
})
