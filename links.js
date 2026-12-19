// Decide se um endereço aberto por um jogo fica no app ou vai para o navegador padrão.

// Logins ficam no app: o site devolve a sessão para o navegador onde o login começou,
// então fazê-lo fora deixaria o jogo aqui deslogado.
const LOGIN_HOST = /^(accounts?|auth|login|signin|sso|id|appleid)\./i
const LOGIN_PATH = /(^|[/_.-])(oauth2?|openid|authorize|sign-?in|login|entrar|sso|auth)([/_.-]|$)/i
const VOTE = /(^|[^a-z])(vote|votes|votar|voto|votos|voting|votacao|top\d{2,}|topg|xtremetop)/i

function parse(url) {
  try {
    const parsed = new URL(url)
    return /^https?:$/.test(parsed.protocol) ? parsed : null
  } catch {
    return null
  }
}

// "play.jogo.com.br" e "jogo.com.br" são o mesmo site.
function siteOf(url) {
  const host = parse(url)?.hostname
  if (!host) return null
  if (/^[\d.]+$|:/.test(host)) return host
  const labels = host.split('.')
  const twoPartSuffix = labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3
  return labels.slice(twoPartSuffix ? -3 : -2).join('.')
}

function isLogin(url) {
  const parsed = parse(url)
  return !!parsed && (LOGIN_HOST.test(parsed.hostname) || LOGIN_PATH.test(parsed.pathname))
}

// gameUrls: endereços que contam como "o próprio jogo".
// popup: em janela nova, todo site de fora sai. Na tela do jogo só votação sai, para não
// quebrar pagamentos e outras idas e voltas.
function opensOutside(url, gameUrls, popup) {
  const site = siteOf(url)
  if (!site || gameUrls.some((g) => siteOf(g) === site) || isLogin(url)) return false
  const { hostname, pathname } = parse(url)
  return popup || VOTE.test(hostname + pathname)
}

module.exports = { isLogin, opensOutside, siteOf }
