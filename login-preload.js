// Percebe quando a pessoa entra em um jogo e, se ela autorizou, entra sozinho nas próximas vezes.
// Roda isolado: o código do jogo não alcança nada daqui. A senha só é pedida ao app no momento
// de preencher, e o app só a entrega ao mesmo site onde foi salva.
const { ipcRenderer } = require('electron')

const FAST_MS = 1000
const SLOW_MS = 5000
const FAST_PERIOD_MS = 3 * 60_000
const RESULT_MS = 20_000
const AFTER_USER_MS = 3000

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const visible = (el) => el.checkVisibility({ visibilityProperty: true })
const USER_TYPES = ['text', 'email', 'tel']
const SUBMIT = 'button[type=submit], input[type=submit], button:not([type])'

let lastUserAction = -Infinity
let watching = false

// Documento de um iframe do mesmo site, ou null.
const innerDocument = (frame) => {
  try {
    return frame.contentDocument
  } catch {
    return null
  }
}

function* roots(root = document) {
  yield root
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) yield* roots(el.shadowRoot)
    else if (el.localName === 'iframe' && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      const inner = innerDocument(el)
      if (inner) yield* roots(inner)
    }
  }
}

// Tela de login: uma senha visível, com o usuário antes. Cadastro e troca de senha não contam.
function formIn(root) {
  const inputs = [...root.querySelectorAll('input')].filter((el) => visible(el) && !el.disabled)
  for (const password of inputs) {
    if (password.type !== 'password' || password.autocomplete === 'new-password') continue
    const form = password.form
    const group = inputs.filter((el) => el.form === form)
    if (group.filter((el) => el.type === 'password').length > 1) continue
    const user = group.slice(0, group.indexOf(password)).filter((el) => USER_TYPES.includes(el.type)).at(-1)
    const submit = [...(form ?? root).querySelectorAll(SUBMIT)].find((el) => el.form === form && visible(el)
      && password.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    if (user && submit) return { user, password, submit }
  }
  return null
}

function findForm() {
  for (const root of roots()) {
    const form = formIn(root)
    if (form) return form
  }
  return null
}

// Entrou quando a tela de login some e continua sumida.
async function watchResult() {
  if (watching) return
  watching = true
  const end = performance.now() + RESULT_MS
  let gone = 0
  while (performance.now() < end && gone < 3) {
    await wait(700)
    gone = findForm() ? 0 : gone + 1
  }
  watching = false
  ipcRenderer.send(gone >= 3 ? 'login:done' : 'login:failed')
}

// ---------- Entrada feita pela pessoa ----------

function onUserSubmit(event) {
  if (!event.isTrusted) return
  lastUserAction = performance.now()
  const target = event.composedPath()[0]
  if (target?.nodeType !== Node.ELEMENT_NODE) return // instanceof falharia em páginas internas
  const form = formIn(target.getRootNode())
  if (!form?.password.value || !form.user.value) return
  const submits = event.type === 'click'
    ? form.submit.contains(target)
    : event.key === 'Enter' && (target === form.password || target === form.user)
  if (!submits) return
  ipcRenderer.send('login:attempt', { user: form.user.value, password: form.password.value })
  watchResult()
}

// No documento, e não na janela: a de um iframe pode ser reaproveitada, e aí o aviso não chega.
function listen(doc) {
  doc.addEventListener('click', onUserSubmit, true)
  doc.addEventListener('keydown', onUserSubmit, true)
  for (const frame of doc.querySelectorAll('iframe')) {
    const inner = innerDocument(frame)
    if (inner) listen(inner)
  }
}

// ---------- Entrada automática ----------

function fill(input, value) {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  input.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
}

async function autoLogin() {
  if (!(await ipcRenderer.invoke('login:has'))) return
  const start = performance.now()
  for (;;) {
    const form = findForm()
    if (form) {
      // Quem acabou de clicar em "sair" não quer entrar de novo. E nunca mexe no que já foi digitado.
      if (performance.now() - lastUserAction < AFTER_USER_MS || form.password.value) return
      const saved = await ipcRenderer.invoke('login:get')
      if (!saved) return
      fill(form.user, saved.user)
      fill(form.password, saved.password)
      // O botão pode depender de uma verificação do site. Se ela pedir algo, fica para a pessoa.
      for (let i = 0; i < 40 && (i < 2 || form.submit.disabled); i++) await wait(500)
      if (form.submit.disabled || !visible(form.submit) || form.password.value !== saved.password) return
      ipcRenderer.send('login:auto')
      form.submit.click()
      watchResult()
      return // uma tentativa por carregamento, para nunca travar a conta
    }
    await wait(performance.now() - start < FAST_PERIOD_MS ? FAST_MS : SLOW_MS)
  }
}

// O Chromium nem sempre roda este arquivo em iframes do mesmo site: quem cuida deles é a página
// de fora, e a de dentro não faz nada, para não haver duas tentativas.
let inner = false
try {
  inner = window !== window.parent && !!window.parent.document
} catch {}

if (!inner) window.addEventListener('DOMContentLoaded', () => {
  listen(document)
  // Ao carregar uma página interna, e de tempos em tempos para as que surgem dentro dela.
  document.addEventListener('load', () => listen(document), true)
  setInterval(() => listen(document), FAST_MS) // repetir não duplica
  autoLogin().catch(() => {})
  // Alguns sites trocam de página ao entrar: quem confere o resultado é a página nova.
  setTimeout(() => {
    if (!watching) ipcRenderer.send(findForm() ? 'login:failed' : 'login:done')
  }, 4000)
})
