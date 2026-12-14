# Manual Completo de Instalacao e Uso (Windows, macOS e Linux)

Este guia mostra tudo o que voce precisa para instalar, configurar e rodar o **Interview Copilot** em qualquer maquina em menos de 5 minutos, sem precisar de chave de API paga.

---

## 1. Pre-requisitos

Antes de comecar, garanta que sua maquina possui:

1. **Node.js 20+** (recomendado **Node.js 22+ ou 26+** para suporte completo a todos os scripts de teste TypeScript nativos).
2. **Git** instalado.
3. **Navegador Chromium moderno:** **Google Chrome** ou **Microsoft Edge** (necessario para captura de audio de aba/sistema via `getDisplayMedia` e Web Speech API).
4. **Pelo menos uma CLI local instalada e autenticada** (e ela que fornece a IA usando sua cota local):
   - **Antigravity CLI (`agy`)**, ou
   - **Claude Code (`claude`)**.

### Comandos para verificar o ambiente

No **Windows (PowerShell)**:

```powershell
node -v
npm -v
git --version
agy --version
claude --version
```

No **macOS / Linux (Bash ou Zsh)**:

```bash
node -v
npm -v
git --version
agy --version
claude --version
```

> Voce nao precisa ter `agy` **e** `claude` ao mesmo tempo. Basta que **pelo menos um dos dois** responda a versao e esteja autenticado na sua conta.

---

## 2. Clonagem, Instalacao e Build

### Opcao A: Windows (PowerShell)

```powershell
git clone https://github.com/seu-usuario/interview-copilot.git
cd interview-copilot
npm install
Copy-Item .env.example .env
npm run build
npm start
```

### Opcao B: macOS e Linux (Bash / Zsh)

```bash
git clone https://github.com/seu-usuario/interview-copilot.git
cd interview-copilot
npm install
cp .env.example .env
npm run build
npm start
```

Quando o servidor iniciar, voce vera no terminal a confirmacao de que ele esta escutando em `http://127.0.0.1:8787`. Abra esse endereco no **Google Chrome** ou **Microsoft Edge**.

> **Modo desenvolvimento (opcional):** Se quiser editar codigo com hot-reload (backend + Vite), rode `npm run dev` em vez de `npm run build` e `npm start`.

---

## 3. Configuracao do `.env` (Opcional: Conectar Obsidian / Vault)

O Interview Copilot funciona mesmo **sem configurar nenhum vault** (basta preencher a vaga ou colar seu curriculo/notas no campo extra da sessao). Se voce usa **Obsidian** ou uma pasta local com projetos e notas em Markdown, pode conecta-la no arquivo `.env`:

```env
# Porta do servidor local (padrao: 8787)
PORT=8787

# Caminho opcional do seu Vault do Obsidian ou pasta de notas Markdown
# Windows: C:\Users\seu-usuario\Documents\MeuVault
# macOS/Linux: /Users/seu-usuario/Documents/MeuVault
VAULT_DIR=

# Lista separada por virgula de pastas/slugs privados que NAO devem ser expostos por padrao
PRIVATE_FOLDERS=clientes,financas,pessoal,diario

# Modelo Whisper ONNX para transcricao local offline
# Opcoes recomendadas:
#   onnx-community/whisper-tiny  -> mais rapido, ideal para CPUs comuns (padrao)
#   onnx-community/whisper-base  -> mais preciso para sotaques ou termos tecnicos, um pouco mais pesado
WHISPER_MODEL=onnx-community/whisper-tiny
```

### Resumo das variaveis
- **`PORT`**: Porta HTTP local em `127.0.0.1`. Padrao: `8787`.
- **`VAULT_DIR`**: Pasta raiz do seu Obsidian/Segundo Cerebro (se seu ambiente usar versao anterior do backend, verifique tambem `VAULT_ROOT`). Deixe vazio se nao quiser ler arquivos locais.
- **`PRIVATE_FOLDERS`**: Nomes de subpastas ou slugs tratados como privados por padrao para evitar exposicao acidental de material confidencial. Alem disso, o sistema aplica redacao automatica de tokens, senhas e chaves privadas antes de enviar qualquer trecho ao contexto.
- **`WHISPER_MODEL`**:
  - `onnx-community/whisper-tiny`: download menor e transcricao mais rapida em tempo real.
  - `onnx-community/whisper-base`: maior precisao em termos tecnicos e frases longas em ingles/portugues, exigindo um pouco mais de CPU/RAM.

*(Reinicie `npm start` sempre que alterar o `.env`.)*

---

## 4. Como Capturar EXCLUSIVAMENTE a Voz do Entrevistador (Guia por Sistema)

Na barra de escuta da interface existem **3 modos**. O modo padrao e **Ouvir Entrevistador (Reuniao / Sistema)**, feito para capturar **somente o audio que sai da chamada**, sem captar seu microfone nem gravar video.

### 4.1. Google Meet / Teams Web / Zoom Web / YouTube (Windows, macOS e Linux)
1. Abra a reuniao (ou video de treino) em uma aba do **Chrome** ou **Edge**.
2. No Interview Copilot, selecione a aba **Ouvir Entrevistador (Reuniao / Sistema)**.
3. Clique em **Capturar Entrevistador**.
4. Na janela de compartilhamento do navegador, clique em **Guia do Chrome** (ou **Guia do Edge**) e escolha a aba da chamada.
5. **Passo obrigatorio:** marque a caixa **"Tambem compartilhar audio da guia"** (ou *"Share tab audio"*).
6. Clique em **Compartilhar**.

### 4.2. Teams Desktop / Zoom Desktop (Windows)
Quando a reuniao roda no aplicativo desktop (fora do navegador):
1. Clique em **Capturar Entrevistador**.
2. Na janela do navegador, selecione a aba **Tela inteira**.
3. **Passo obrigatorio:** marque **"Tambem compartilhar o audio do sistema"**.
4. Clique em **Compartilhar**.
*(Dica: use fone de ouvido para que a sua propria voz nao retorne pelo alto-falante, evitando captar voce mesmo.)*

### 4.3. Teams Desktop / Zoom Desktop (macOS)
No macOS, o compartilhamento de audio de tela exige permissao do sistema operacional:
1. Na primeira tentativa, autorize o **Google Chrome** (ou Edge) em **Ajustes do Sistema -> Privacidade e Seguranca -> Gravacao de Tela e Audio do Sistema** e reabra o navegador se solicitado.
2. Em versoes recentes do macOS (13+) e Chrome/Edge, a opcao de compartilhar audio do sistema aparece na escolha de **Tela inteira**.
3. **Alternativa mais estavel no macOS:** sempre que possivel, abra o link do **Google Meet**, **Teams Web** ou **Zoom Web** em uma **Guia do Chrome/Edge** e use o passo **4.1**, pois o compartilhamento de audio da guia funciona nativamente sem depender de driver virtual.

### 4.4. Modo Microfone (Treino)
1. Selecione a aba **Microfone (Sua Voz / Treino)**.
2. Clique em **Iniciar Escuta (Mic)** e permita o acesso ao microfone no navegador.
3. Ideal para treinar respostas em voz alta sozinho, sem estar em chamada com fone.

### 4.5. Modo Ditado / Wispr Flow / Chat
1. Selecione a aba **Ditado / Wispr Flow / Chat**.
2. Digite a pergunta manualmente ou use ferramentas de ditado do seu sistema (**Wispr Flow**, **`Win+H`** no Windows ou **Ditado** do macOS).
3. Se a opcao **Auto-enviar ao pausar digitacao/ditado (1.4s)** estiver marcada, a pergunta e enviada automaticamente logo apos voce parar de ditar.

---

## 5. Pre-aquecimento do Whisper Local (Antes da Entrevista)

Na primeira vez em que o Whisper e utilizado, o servidor baixa os pesos ONNX do modelo configurado (`whisper-tiny` ou `whisper-base`) para o cache local da maquina.

Para nao perder segundos preciosos quando a entrevista comecar:
1. Abra `http://127.0.0.1:8787` alguns minutos antes da chamada.
2. Na aba **Ouvir Entrevistador (Reuniao / Sistema)**, clique no botao **Pre-aquecer Whisper**.
3. Aguarde o indicador mudar para **Whisper local pronto**.
4. Depois desse primeiro download, o modelo fica salvo em cache local e inicia quase instantaneamente nas proximas sessoes, mesmo offline.

---

## 6. Solucao de Problemas Comuns (Troubleshooting)

### Erro: "Nenhuma trilha de audio encontrada" (ou falha ao iniciar captura)
- **Causa:** A janela de compartilhamento foi confirmada sem marcar a caixa de audio.
- **Solucao:** Clique em **Capturar Entrevistador** novamente e confira se marcou **"Tambem compartilhar audio da guia"** (ao escolher Guia) ou **"Tambem compartilhar o audio do sistema"** (ao escolher Tela inteira). No macOS, prefira abrir a reuniao em uma guia do Chrome/Edge ou verifique a permissao de Gravacao de Tela e Audio do Sistema.

### Erro: "CLI nao encontrado no PATH" (`agy` ou `claude`)
- **Causa:** O binario do `agy` ou `claude` nao esta acessivel no `PATH` do terminal que iniciou o Node, ou a CLI ainda nao foi autenticada.
- **Solucao:**
  1. Teste `agy --version` ou `claude --version` no mesmo terminal.
  2. Se instalou a CLI recentemente, feche e reabra o terminal (ou adicione a pasta do binario ao `PATH` do sistema).
  3. Faca login na CLI escolhida antes de iniciar a sessao no Interview Copilot.

### Erro: "Porta 8787 em uso" (`EADDRINUSE`)
- **Causa:** Ja existe outra instancia do Interview Copilot (ou outro servico local) rodando na porta `8787`.
- **Solucao:** Encerre a instancia antiga ou altere `PORT=8788` (ou outra porta livre) no arquivo `.env`, reinicie `npm start` e acesse `http://127.0.0.1:8788`.

### O entrevistador fala baixo e o sistema nao dispara a transcricao
- **Causa:** O limiar do detector de voz (VAD) no modo **Media** ou **Baixa** pode ignorar microfones com volume baixo na chamada.
- **Solucao:**
  1. Aumente o volume da aba/chamada onde o entrevistador esta falando.
  2. Na barra do modo **Ouvir Entrevistador**, mude o seletor **Sensibilidade** para **Alta**.
  3. Observe o medidor visual (VU Meter) ao lado do status para confirmar que a barra se move quando o entrevistador fala.

---

## 7. Rodando Testes Automatizados

Para validar backend (`server`) e utilitarios de audio/SSE do frontend (`web`):

```bash
npm test
```

Para validar apenas checagem de tipos TypeScript nos dois workspaces:

```bash
npm run typecheck
```
