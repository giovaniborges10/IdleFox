const $ = (id) => document.getElementById(id)

promptBox.data().then((data) => {
  if (!data) return
  $('message').textContent = data.message // texto do jogo: nunca como HTML
  $('value').value = data.value
  $('value').select()
})
$('form').onsubmit = (event) => {
  event.preventDefault()
  promptBox.answer($('value').value)
}
$('cancel').onclick = () => promptBox.answer(null)
addEventListener('keydown', (event) => {
  if (event.key === 'Escape') promptBox.answer(null)
})
