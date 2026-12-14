# Interview Copilot

Copiloto de entrevistas tecnicas e comportamentais ao vivo, **100% local e gratuito**: usa exclusivamente a cota das suas CLIs locais (**Antigravity `agy`** ou **Claude Code `claude`**) via processo persistente `stream-json` (sem precisar de API key paga) e transcreve a voz do entrevistador offline com **Whisper ONNX** (`@huggingface/transformers`).

> **Guia completo passo a passo:** Quer rodar em menos de 5 minutos no Windows, macOS ou Linux? Veja o manual detalhado em **[INSTALL.md](./INSTALL.md)**.

---

## Por que usar o Interview Copilot?

- **Zero custo extra de API:** Conecta direto na sua sessao autenticada do `agy` ou `claude` usando um processo persistente aquecido (`stream-json`), eliminando o overhead de abrir um processo novo a cada pergunta.
- **Escuta exclusiva do entrevistador (sem eco do seu microfone):** Captura o audio da aba do navegador (Google Meet, Teams Web, Zoom Web, YouTube) ou do sistema (Teams/Zoom Desktop), detecta pausas de fala com **VAD (Voice Activity Detection)** e transcreve localmente via Whisper ONNX.
- **Privacidade local por padrao:** O servidor roda exclusivamente em `127.0.0.1:8787`, o video nunca e gravado ou enviado, e o audio nao sai da sua maquina.
- **Cards prontos para falar na hora:** Cada pergunta identificada gera resposta em streaming SSE com **3 topicos-chave**, **case de portfolio em formato STAR**, **resposta detalhada em primeira pessoa** e **pergunta de retorno estrategica**.
- **Integracao opcional com Obsidian / Segundo Cerebro:** Carrega projetos e notas tecnicas do seu vault com filtro de privacidade e redacao automatica de segredos, alem de exportar a sessao inteira em Markdown.

---

## Arquitetura do Sistema

```text
  [ Chamada: Meet / Teams / Zoom / YouTube ]
                     |
      (Captura apenas Audio da Aba / Sistema)
                     |
                     v
  +-----------------------------------------+
  | Frontend React 19 (Browser)             |
  | - Detector de Voz (VAD) + VU Meter      |
  | - Empacotamento WAV (16 kHz)            |
  +-----------------------------------------+
                     |
             POST /api/transcribe (WAV)
                     v
  +-----------------------------------------+
  | Backend Node.js (127.0.0.1:8787)        |
  | - Whisper ONNX local (offline/gratuito) |
  | - Loader de Vault + Redacao de Segredos |
  +-----------------------------------------+
                     |
          stdin (stream-json persistente)
                     v
  +-----------------------------------------+
  | CLI Local Autenticada (`agy` / `claude`)|
  +-----------------------------------------+
                     |
           stdout -> Streaming SSE
                     v
  +-----------------------------------------+
  | Cards Estruturados na Interface React   |
  | (Topicos + Case STAR + Pergunta Retorno)|
  +-----------------------------------------+
```

---

## Principais Funcionalidades

### 1. Tres Modos de Escuta ao Vivo
- **Ouvir Entrevistador (Reuniao / Sistema):** Captura apenas o audio da guia ou do sistema com VAD automatico (envia o trecho apos ~1,3s de pausa, com sensibilidade ajustavel entre Baixa, Media e Alta) e transcricao local via Whisper ONNX.
- **Microfone (Sua Voz / Treino):** Usa o microfone com Web Speech API do navegador para simular entrevistas e treinar respostas em voz alta.
- **Ditado / Wispr Flow / Chat:** Caixa de texto para enviar perguntas manualmente ou usando ditado nativo do sistema (`Win+H`, Ditado do macOS ou Wispr Flow), com envio automatico configuravel apos pausa na digitacao.

### 2. Engines e Modelos Suportados
- **Antigravity (`agy`):**
  - `Gemini 4 Hydrogen (Low)`, `Gemini 4 Hydrogen (Medium)`, `Gemini 4 Hydrogen (High)`
  - `Gemini 4 Carbon (Low)`, `Gemini 4 Carbon (Medium)`, `Gemini 4 Carbon (High)`
  - `Gemini 4 Neon (Low)`, `Gemini 4 Neon (High)`
  - `Claude Sonnet 5.5 (Low)`, `Claude Sonnet 5.5 (Medium)`
- **Claude Code (`claude`):**
  - `haiku`, `sonnet`

### 3. Sugestoes Estruturadas em Tempo Real
Cada resposta e entregue via streaming SSE e organizada em:
- **Pergunta detectada:** resumo claro do que o entrevistador perguntou.
- **Topicos-chave (3 bullets):** cola rapida para voce bater o olho e estruturar a fala em 2 segundos.
- **Case de portfolio (STAR):** conecta um projeto real do seu contexto selecionado em formato Situacao, Tarefa, Acao e Resultado.
- **Resposta completa:** sugestao natural em primeira pessoa adaptada a vaga e ao idioma da sessao (`pt-BR` ou `en-US`).
- **Pergunta de retorno:** sugestao inteligente para devolver ao entrevistador e demonstrar senioridade.

### 4. Seguranca Local e Filtro de Privacidade (Vault)
- **Bind estrito em `127.0.0.1`:** sem exposicao na rede local nem na internet.
- **Protecao contra Prompt Injection:** vaga, notas e arquivos de contexto sao isolados em tags delimitadoras tratadas como dados nao confiaveis.
- **Redacao automatica e pastas privadas:** diretorios sensiveis (`PRIVATE_FOLDERS` e listas internas bloqueadas) nunca sao expostos, e linhas ou tokens com padroes de `API_KEY`, `SECRET`, `TOKEN`, `PASSWORD` ou chaves privadas PEM sao mascarados antes de entrar no contexto.
- **Exportacao segura para Obsidian:** gera arquivo `.md` organizado em `reunioes/entrevistas/` com validacao contra path traversal.

---

## Quick Start (4 Comandos)

> Confira os pre-requisitos completos (Node.js, Git e CLI `agy` ou `claude` autenticada) em **[INSTALL.md](./INSTALL.md)**.

```bash
git clone https://github.com/seu-usuario/interview-copilot.git && cd interview-copilot
npm install
cp .env.example .env
npm run build && npm start
```

Depois, abra no Chrome ou Edge:

```text
http://127.0.0.1:8787
```

Para desenvolvimento com hot-reload simultaneo de backend e frontend:

```bash
npm run dev
```

Para rodar testes unitarios e de integracao (server + web):

```bash
npm test
```

---

## Uso Responsavel e Privacidade

- **Apoio a preparacao e clareza:** O Interview Copilot foi projetado como ferramenta de estudo, organizacao de raciocinio e apoio para relembrar seus proprios cases reais durante entrevistas ou simulacoes.
- **Respeite as politicas da entrevista:** Antes de usar qualquer assistente em processos seletivos reais, verifique e respeite as regras da empresa avaliadora.
- **Privacidade dos participantes:** O audio capturado permanece na sua memoria local apenas pelo tempo necessario para transcrever o trecho no Whisper offline, sem gravacao de video nem envio de midia para servidores de terceiros.
