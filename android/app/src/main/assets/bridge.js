// Roda no início de cada página do jogo. O app põe o game-preload.js da versão Windows no lugar
// marcado abaixo; aqui só se imita o pouco do Electron que ele usa.
(() => {
  const app = window.idlefoxApp
  try { delete window.idlefoxApp } catch {}
  // Já controlada pela página de fora (iframe do mesmo site).
  if (!app || !/native code/.test(Function.prototype.toString.call(window.requestAnimationFrame))) return

  let apply = () => {}
  app.onmessage = (event) => apply(JSON.parse(event.data))
  const require = () => ({
    contextBridge: { executeInMainWorld: ({ func, args }) => func(...args) },
    ipcRenderer: {
      on: (_channel, callback) => { apply = (pace) => callback(null, pace) },
      invoke: () => new Promise(() => {}), // a resposta chega por onmessage
      sendSync: () => undefined, // caixa de digitar: sem resposta, usa o prompt do WebView
    },
  });
  (() => {
    /* GAME_PRELOAD */
  })()
  app.postMessage('pace')
  // Sinal de vida: é assim que o relatório sabe se o jogo continua rodando.
  if (window === window.top) setInterval(() => app.postMessage('tick'), 5000)
})()
