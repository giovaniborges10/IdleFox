<div align="center">
  <img src="assets/icon.png" alt="" width="96">
  <h1>IdleFox</h1>
  <p>Seus jogos idle de navegador em um só app para Windows, rodando mesmo fora da tela.</p>
</div>

![IdleFox com dois jogos lado a lado](docs/tela.png)

## O que ele faz

- **Vários jogos e contas ao mesmo tempo.** Cada conta tem login e progresso separados.
- **Jogos rodando em segundo plano**, mesmo ocultos, minimizados ou com a janela fechada.
- **Até 4 jogos na tela**, lado a lado ou em grade, ou cada um em sua própria janela.
- **Economia automática** nos jogos fora da tela, e modo **Econômico** para os que estão na tela.
- **Memória e CPU de cada conta**, com histórico da última hora.
- **Votação e links externos** abrem no navegador padrão.
- **Login automático** nos jogos em que você já entrou, se você autorizar.
- **Exportar e importar** contas logadas e configurações, em um arquivo com senha.

## Instalar

Requer Windows 10 ou 11 de 64 bits.

1. Abra a página de [versões](https://github.com/giovaniborges10/IdleFox/releases/latest) e baixe o arquivo `IdleFox-Setup-….exe`.
2. Abra o arquivo. Não precisa de senha de administrador.
3. Se aparecer "O Windows protegeu o computador", clique em **Mais informações > Executar assim mesmo**. O aviso pode aparecer porque o instalador não tem assinatura digital paga.

O IdleFox cria atalhos na área de trabalho e no menu Iniciar.

**Atualizar:** saia do app pela bandeja e instale a versão nova por cima. Jogos e logins são mantidos.

## Usar

| Para | Faça |
|---|---|
| Adicionar um jogo | Clique em **Adicionar jogo** e cole o link |
| Abrir outra conta do mesmo jogo | Clique em **Nova conta**, dentro do grupo do jogo |
| Tirar um jogo da tela sem parar | Clique em **–** no topo do jogo |
| Trazer o jogo de volta | Clique na conta, na lista da esquerda |
| Abrir em janela própria | Clique em **Destacar** |
| Parar um jogo | Clique em **Desligar** |
| Gastar menos do PC | Ligue o **Econômico** e minimize o que não estiver olhando |
| Entrar sozinho em um jogo | Entre uma vez e aceite salvar o login |
| Desligar ou esquecer o login salvo | Clique em `⋮` ao lado do jogo, na tela |
| Fechar o app de vez | Botão direito na raposa, perto do relógio, e **Sair** |

Fechar a janela no **X** não para os jogos: o app continua na bandeja do Windows.

> Alguns jogos limitam ou proíbem várias contas por pessoa. Confira as regras de cada um.

## Levar as contas para outro PC

1. No PC atual, clique em **Exportar**, no rodapé da lista, crie uma senha e escolha onde salvar.
2. Leve o arquivo `.idlefox` para o outro PC e instale o IdleFox nele.
3. Clique em **Importar**, escolha o arquivo e digite a senha.

As contas importadas são somadas às que já existem e chegam desligadas. Contas repetidas são substituídas pelas do arquivo.

> **O arquivo dá acesso às suas contas.** Não o envie a ninguém. Sem a senha, não há como abri-lo.

Alguns jogos podem pedir login de novo no outro PC. Jogos adicionados a partir de uma pasta só abrem se a pasta existir no mesmo lugar.

## Perguntas comuns

**Onde ficam meus dados?**
Em `%APPDATA%\IdleFox`, só no seu computador. Desinstalar o app não apaga essa pasta.

**Por que o login com Google abre dentro do app, e não no navegador?**
Porque o login vale para o navegador onde foi feito. Se fosse no Chrome, o jogo no IdleFox continuaria deslogado.

**Meu controle de videogame não funciona no jogo.**
O Econômico desliga a procura por controles, que gasta processador o tempo todo. Desligue o Econômico para usar o controle.

**Onde ficam as senhas do login automático?**
No seu PC, cifradas pelo Windows para o seu usuário. O IdleFox só as usa no site onde foram salvas, e elas não vão no arquivo exportado. Login com Google ou Discord não é guardado.

**O progresso que tenho no navegador vem junto?**
Se o jogo tem conta, basta entrar nela. Se não tem, use a opção de exportar e importar save do próprio jogo.

## Desenvolver

Requer [Node.js](https://nodejs.org) e [Git](https://git-scm.com).

```bash
git clone https://github.com/giovaniborges10/IdleFox.git
cd IdleFox
npm install
npm start
```

| Comando | O que faz |
|---|---|
| `npm start` | Abre o app em modo de desenvolvimento, com os mesmos dados do app instalado |
| `npm test` | Abre o app com dados temporários e testa tudo; leva alguns minutos |
| `npm run dist` | Gera o instalador em `dist/` |
| `npm run icon` | Redesenha o ícone |

Saia do IdleFox instalado antes de usar `npm start`: só um dos dois abre por vez.

### Arquivos

| Arquivo | Responsabilidade |
|---|---|
| `main.js` | Janelas, contas, sessões, modo econômico e consumo |
| `game-preload.js` | Ritmo dos jogos e das animações |
| `links.js` | O que abre no app e o que abre no navegador |
| `store.js` | Lista de jogos e preferências |
| `update.js` | Busca de versão nova |
| `backup.js` | Exportação e importação de contas |
| `login.js`, `login-preload.js` | Login automático |
| `diagnostic.js` | Medição de consumo do botão **Copiar diagnóstico** |
| `ui/` | Interface |
| `test/` | Teste do app completo |

### Branches

A `main` é a principal e deve estar sempre funcionando. Toda mudança entra por uma branch e um pull request.

| Prefixo | Uso | Exemplo |
|---|---|---|
| `feat/` | Recurso novo | `feat/app-celular` |
| `fix/` | Correção | `fix/login-google` |
| `docs/` | Documentação | `docs/instalacao` |

```bash
git switch main && git pull
git switch -c feat/nome-da-mudanca
# faça as mudanças e rode npm test
git add . && git commit -m "Descreve a mudança"
git push -u origin feat/nome-da-mudanca
```

Depois, abra o pull request para a `main` no GitHub.

### Android (em teste)

A pasta `android/` tem a versão para celular, ainda em teste. Ela tem a aparência da versão Windows: lista de jogos com contas num menu lateral e o jogo da conta escolhida na tela. Dá para adicionar qualquer jogo pelo link, criar, renomear, desligar e remover contas, cada uma com seu próprio login. Em **Importar contas do PC**, no menu lateral, o arquivo `.idlefox` exportado no Windows soma as contas dele às do celular; elas chegam desligadas. Jogos que são pastas do PC ficam de fora. Os jogos continuam rodando com a tela apagada e usam o mesmo `game-preload.js` da versão Windows.

A interface fica em `android/app/src/main/assets/ui` (HTML, CSS e JavaScript, como a do PC); os jogos são camadas nativas embaixo dela. Para gerar o APK, com o JDK e o SDK do Android instalados:

```
cd android
./gradlew assembleDebug
./gradlew testDebugUnitTest   # leitura do arquivo .idlefox
```

### Lançar uma versão

1. Na branch da mudança, aumente `version` com `npm version patch --no-git-tag-version`.
2. Depois de integrar na `main`, rode `npm run dist`.
3. Crie uma versão no GitHub com a tag `vX.Y.Z` e anexe o instalador.

No computador onde as versões são geradas, o app instalado encontra o novo instalador em `C:\IdleFox\dist` e mostra o botão **Atualizar**. Para usar outra pasta, mude `updateDir` no `package.json`.
