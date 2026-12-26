---
name: idlefox-melhorar-jogo
description: >
  Melhora qualquer jogo que roda no IdleFox, da internet ou com arquivos no PC: corrigir
  problemas, deixar mais leve, mudar visual, textos ou layout, acrescentar atalhos e
  informações. Use quando a pessoa colar o pedido do botão "Melhorar com o Claude" do IdleFox
  ou pedir para mudar, corrigir ou melhorar um jogo do IdleFox.
---

# Melhorar um jogo do IdleFox

O IdleFox (app para Windows) roda jogos idle, cada conta com seu próprio login. O botão
**Melhorar com o Claude** copia um pedido com:

- **Link do jogo** (jogos da internet) ou **Pasta do jogo** e **Arquivo que abre o jogo** (jogos
  com arquivos no PC, servidos pelo endereço `game://<id>/<arquivo>`);
- **Pasta de melhorias**, em `Documentos\IdleFox\Melhorias\<jogo>`. O IdleFox coloca
  `melhoria.css` e `melhoria.js` dessa pasta na página do jogo **a cada abertura**, em todas as
  contas, quando a página termina de carregar;
- **O que eu quero**: o pedido da pessoa.

Enquanto o Claude trabalha, o IdleFox **recarrega o jogo sozinho** quando um arquivo dessas pastas
muda. A pessoa pode desligar as melhorias em "Usar melhorias do Claude", no menu do jogo.

Fale com a pessoa em português, com frases curtas e sem termos técnicos.

## 1. Entender o pedido

- Pegue as pastas e o link do pedido colado. Se a pasta de melhorias não estiver entre as pastas
  desta sessão, peça acesso a ela.
- Se "O que eu quero:" estiver vazio, pergunte antes de mexer.
- Não leia nada em `%APPDATA%\IdleFox`: lá ficam os logins e sessões das contas.

## 2. Escolher onde mexer

- **Jogo da internet:** só a pasta de melhorias. Os arquivos do jogo ficam no servidor de quem o
  fez; a melhoria muda só o que aparece neste app.
- **Jogo com arquivos no PC:** prefira mudar os próprios arquivos do jogo. Use a pasta de melhorias
  só se a pessoa quiser deixar os arquivos originais intactos.

## 3. Regras para jogos da internet

As melhorias rodam dentro das contas logadas da pessoa. Por isso:

- **Nada sai do computador.** Sem `fetch`, `XMLHttpRequest`, `WebSocket`, imagens ou scripts de
  outros endereços. Nunca leia cookies, tokens, senhas nem o `localStorage` do login.
- **Jogo com servidor, ranking ou outros jogadores:** só mudanças de visual, layout, textos,
  leveza e informações na tela (por exemplo, um contador de tempo até o próximo nível). Não
  automatize ações, não clique sozinho, não altere o que o jogo manda ao servidor e não contorne
  limites ou proteções. Isso pode quebrar as regras do jogo e levar ao banimento da conta.
  Explique isso se a pessoa pedir.
- **Nunca** clique em compras nem em nada que gaste dinheiro de verdade.
- `melhoria.css` muda o visual. Prefira seletores estáveis (ids, classes com nome) e evite
  `!important` em tudo.
- `melhoria.js` roda uma vez por abertura, no topo da página, depois que o HTML carregou. O jogo
  pode montar a tela depois: espere os elementos com `MutationObserver` ou um `setInterval` de
  500 ms que para quando encontra. Se o jogo roda num iframe do mesmo site, alcance-o com
  `iframe.contentDocument` e aplique de novo quando o iframe recarregar (evento `load`).
- Escreva o JS sem depender de variáveis globais da melhoria; ele já roda dentro de uma função
  com `try/catch`. Erros aparecem no console como "Melhoria do Claude".

## 4. Regras para jogos com arquivos no PC

- **Ponto de volta:** antes da primeira mudança, se a pasta não é um repositório git, rode
  `git init` e faça um commit "Antes do Claude". Se já é, confira que não há mudanças pendentes da
  pessoa. Ao terminar, faça um commit curto em português.
- **O save é sagrado.** Não renomeie chaves de save nem mude o formato sem converter o save antigo
  no carregamento. Se for preciso zerar o progresso, pergunte antes.
- **Caminhos relativos** à pasta (`img/x.png`, `./js/main.js`): nada fora dela é servido.
- **Sem internet nova:** nada de anúncios, rastreadores ou CDNs; bibliotecas vão como arquivos.

## 5. Para qualquer jogo

- **Leve para rodar o dia todo.** O IdleFox deixa os jogos abertos por horas e controla o ritmo
  deles: use `requestAnimationFrame` e timers normais, sem laços apertados nem `setInterval`
  abaixo de 50 ms. Animações CSS contínuas são seguradas no modo Econômico; não dependa delas
  para a lógica.
- **Tempo real.** Cálculos de ganhos usam `Date.now()`, não a contagem de quadros: o Econômico e
  os jogos fora da tela rodam com menos quadros por segundo.
- `alert`, `confirm` e `prompt` aparecem no IdleFox.
- Mudanças pequenas e focadas no que foi pedido.

## 6. Testar

1. Procure erros de sintaxe: `node --check melhoria.js` (ou nos arquivos alterados do jogo).
2. Se houver navegador nesta sessão, abra o link do jogo (ou sirva a pasta do jogo com
   `npx --yes http-server <pasta> -p 8765 -c-1`) e rode a melhoria pelo console para conferir. O
   navegador da sessão não tem o login das contas: telas que exigem login só dá para conferir no
   IdleFox.
3. O IdleFox recarrega o jogo sozinho. Peça à pessoa para olhar o jogo e dizer se ficou como queria.

## 7. Contar o que mudou

Diga em poucas linhas o que mudou e onde ver. Lembre que dá para desligar as melhorias pelo menu
do jogo (jogos da internet) ou voltar ao original pelo ponto de volta (jogos com arquivos no PC).
Não cole o código na resposta.
