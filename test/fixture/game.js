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
addEventListener('beforeunload', (e) => {
  localStorage.setItem('save', 'ok')
  e.preventDefault()
})
