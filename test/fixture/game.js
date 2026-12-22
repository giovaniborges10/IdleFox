window.ticks = 0
window.frames = 0
setInterval(() => {
  window.ticks++
  document.getElementById('t').textContent = `Moedas: ${window.ticks}`
}, 50)
const frame = () => {
  window.frames++
  requestAnimationFrame(frame)
}
frame()
// Muitos jogos montam a interface em shadow DOM.
document.getElementById('sombra').attachShadow({ mode: 'open' }).innerHTML = `
  <style>@keyframes girar { to { transform: rotate(360deg) } } i { display: block; width: 20px; height: 20px; background: #fff; animation: girar 2s linear infinite }</style><i></i>`
window.decor = () => [document.getElementById('decor'), document.getElementById('sombra').shadowRoot.querySelector('i'), document.getElementById('barra')]
  .map((el) => el.getAnimations()[0]).map((a) => ({ state: a.playState, time: a.currentTime }))
addEventListener('beforeunload', (e) => {
  localStorage.setItem('save', 'ok')
  e.preventDefault()
})
