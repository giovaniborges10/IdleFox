---
name: idlefox-melhorar-jogo
description: >
  Melhora um jogo idle que roda no IdleFox a partir dos arquivos dele no PC: corrigir erros,
  ajustar equilíbrio, deixar mais leve, mudar visual ou textos, criar recursos novos. Use quando
  a pessoa colar o pedido do botão "Melhorar com o Claude" do IdleFox ou pedir para mudar,
  corrigir ou melhorar um jogo do IdleFox. Não serve para jogos da internet, que ficam no
  servidor de quem os fez.
---

# Melhorar um jogo do IdleFox

O IdleFox (app para Windows) roda jogos idle. Os jogos adicionados com **"Tenho os arquivos do
jogo no PC"** são servidos da pasta deles pelo endereço `game://<id>/<arquivo>`. Quando a pessoa
usa **Melhorar com o Claude**, o IdleFox copia um pedido com o nome do jogo, a pasta e o arquivo
que abre o jogo, e passa a **recarregar o jogo sozinho** sempre que um arquivo da pasta muda.

Fale com a pessoa em português, com frases curtas e sem termos técnicos.

## 1. Entender o pedido

- Pegue a **pasta** e o **arquivo de entrada** do pedido colado. Se a pasta não estiver entre as
  pastas desta sessão, peça acesso a ela.
- Se o pedido não diz o que mudar ("O que eu quero:" vazio), pergunte antes de mexer.
- Pedido de jogo da internet (só um link, sem pasta): explique que só dá para mudar jogos com os
  arquivos no PC e pare.
- Não leia nada em `%APPDATA%\IdleFox`: lá ficam os logins e sessões das contas.

## 2. Guardar um ponto de volta

Antes da primeira mudança, garanta que dá para desfazer:

- Se a pasta já é um repositório git, confira que não há mudanças pendentes da pessoa; se houver,
  pergunte antes de continuar.
- Se não é, rode `git init` e faça um commit com tudo, com a mensagem "Antes do Claude". Diga à
  pessoa, em uma frase, que isso permite voltar ao jogo original.
- Ao terminar, faça um commit com as mudanças, com uma mensagem curta em português.

## 3. Mudar sem quebrar o progresso

- **O save é sagrado.** Os jogos guardam o progresso no navegador (`localStorage`, IndexedDB ou
  cookies), separado por conta. Não renomeie chaves de save nem mude o formato sem converter o
  save antigo no carregamento. Se uma mudança obrigar a zerar o progresso, pergunte antes.
- **Caminhos relativos.** O jogo abre em `game://`, não em um site: use caminhos relativos à
  pasta (`img/x.png`, `./js/main.js`). Nada fora da pasta é servido.
- **Sem internet nova.** Não acrescente anúncios, rastreadores, CDNs nem chamadas a servidores.
  Bibliotecas novas vão como arquivos dentro da pasta.
- **Leve para rodar o dia todo.** O IdleFox deixa os jogos abertos por horas e controla o ritmo
  deles: use `requestAnimationFrame` e timers normais, sem laços apertados nem `setInterval`
  abaixo de 50 ms. Animações CSS contínuas são seguradas no modo Econômico; não dependa delas
  para a lógica do jogo.
- **Ganhos com o tempo real.** Jogos idle calculam o que rendeu pelo tempo que passou
  (`Date.now()`), não pela contagem de quadros: o Econômico e os jogos fora da tela rodam com
  menos quadros por segundo.
- **Caixas do navegador funcionam.** `alert`, `confirm` e `prompt` aparecem no IdleFox.
- Mudanças pequenas e focadas no que foi pedido. Mantenha o estilo do código que já existe.

## 4. Testar

1. Procure erros de sintaxe nos arquivos alterados (por exemplo `node --check arquivo.js` em
   scripts que não são módulos).
2. Se houver navegador nesta sessão, sirva a pasta localmente (por exemplo
   `npx --yes http-server <pasta> -p 8765 -c-1`) e abra o arquivo de entrada para conferir o
   console e a tela. Pare o servidor no fim.
3. O IdleFox recarrega o jogo sozinho a cada arquivo salvo. Se a pessoa não usou o botão do
   IdleFox, peça que clique em **Recarregar** no jogo.

## 5. Contar o que mudou

Diga em poucas linhas o que mudou no jogo e como ver a mudança. Lembre que dá para voltar ao
original pelo ponto de volta. Não cole o código na resposta.
