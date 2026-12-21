# uniterm — protocolo e API do componente

Versão atual: **v0.4.0** (`/v0.4.0/uniterm.js` + `/v0.4.0/uniterm.css`,
imutáveis; os hospedeiros fixam a versão exata).

## Tela: grade de caracteres (v0.3.0; colunas responsivas na v0.4.0)

O terminal renderiza uma **grade fixa** (padrão 80×25) com cursor na
posição real — não um fluxo de texto. O fluxo da máquina é interpretado:
`CR` volta à coluna 0, `LF` desce a linha e volta à coluna 0 (ONLCR, como
nos terminais seriais), `BS` recua o cursor sem apagar, `ESC[2J` limpa a
grade e `ESC[H` leva o cursor ao início. Linhas que rolam para fora da
grade vão para o scrollback (padrão 300 linhas). A fonte é calculada para
a grade caber na área disponível (largura e altura), sem ajuste manual.

**Colunas responsivas (v0.4.0):** abaixo do `breakpoint` (padrão 640px
de largura), a grade usa `columnsNarrow` (padrão **40 colunas**) — a
fonte cresce (≈16px num celular de 390px) e a tela ocupa o retrato. Ao
cruzar o breakpoint (girar o aparelho, redimensionar), o conteúdo
(scrollback + grade) é re-envelopado na nova largura. A v0.4.0 também
corrige os **cursores fantasmas**: uma linha que ainda contém o bloco
do cursor de uma posição antiga é sempre redesenhada (antes, ela só
era redesenhada quando o texto mudava, e o bloco ficava para sempre).

No modo `line`, a edição da linha acontece dentro da grade (eco local,
setas, Home/End, Backspace/Delete, histórico com ↑/↓, Ctrl+C) e a linha é
enviada inteira no Enter. No modo `key`, a máquina faz o eco.

## Sessão gerada pelo terminal (v0.3.0)

Se a URL não trouxer uma sessão nomeada (`?session=` ou `/slug`), o
terminal **gera** a chave da sessão (12 caracteres aleatórios), guarda em
`localStorage` (`uniterm:session:v1`) e atualiza a URL para refleti-la —
cada visitante tem a própria sessão (e o próprio disco, nos emuladores).
`term.newSession()` gera uma chave nova; `term.switchSession(id)` abre
uma sessão nomeada e a torna a corrente.

## Protocolo WebSocket (JSON nos dois sentidos)

Cliente → servidor:

| Frame | Campos | Uso |
|---|---|---|
| `input` | `data: string` | Texto (linha inteira no modo line; trechos no modo key: chips, histórico, paste) |
| `key` | `ascii: number, scancode: number` | Tecla individual com scancode set-1 (modo key) |
| `control` | `name: string, ...params` | Ações da máquina: `reset`, `flush`, `reset-drive`, etc. |
| `ping` | — | Sonda; o servidor responde `pong` |

Servidor → cliente:

| Frame | Campos | Tratamento |
|---|---|---|
| `init` / `reset` | `output, ...meta` | Limpa a tela, aplica `output`, repassa a meta |
| `output` | `output, ...meta` | Acrescenta à tela (interpreta `ESC[2J`, `BS`, ignora `CR`) |
| `ready` | `...meta` | Repassa a meta; `readyText(msg)` pode gerar texto de boas-vindas |
| `status` / `pong` | `...meta` | Só meta (telemetria) |
| `error` | `error: string` | Mostra `[error: ...]` na tela |

A "meta" é livre por máquina: o componente a entrega inteira ao `onMeta`
do hospedeiro, que devolve o que mostrar na faixa mobile, na folha e no
cabeçalho. O componente não conhece registradores, Flash nem drives.

## Configuração (`createUniterm({...})`)

- `mount`: seletor ou elemento onde o terminal é montado.
- `mode`: `"key"` (tecla a tecla) ou `"line"` (linha editada + Send).
- `wsUrl(sessionId)`: monta a URL do WebSocket. Alternativa:
  `transportFactory(sessionId, handlers)` para testes/demo.
- `title`: nome exibido no cabeçalho.
- `sessionParam`: `"query"` (`?session=`), `"path"` (`/slug`) ou `null`.
- `theme`: sobrescreve variáveis `--ut-fg/--ut-dim/--ut-accent/--ut-bg/
  --ut-panel/--ut-border/--ut-warn/--ut-err`.
- `columns`: com `80`, ativa o fit de fonte mobile (A−/A+ e toque no
  indicador para voltar ao automático).
- `chips`: `[{label, text}]` — comandos rápidos (mobile).
- `quickKeys` (modo line): `[{label, exec|insert|ctrl|hist}]`.
- `actions`: `[{id, label, icon?, danger?, href?, panel?, onAction(term)}]`
  — aparecem no cabeçalho (desktop), na folha (mobile) e no trilho.
- `panels`: `[{id, title, render(bodyEl, term)}]` — conteúdo hospedado
  (ex.: Flash do 6502, telemetria do 8086); no desktop abre como gaveta
  lateral, no mobile dentro da folha.
- `rail`: `true` coloca as ações num trilho de ícones à direita (desktop).
- `upperCase` (modo line): envia a linha em maiúsculas.
- `scanlines`: overlay de scanlines CRT.
- `readyText(msg, term)`: texto opcional ao receber `ready`.
- `onFrame(msg, term)`: intercepta frames antes do tratamento padrão
  (retornar `true` consome o frame).
- `onMeta(msg, term)`: devolve `{strip: [[rótulo, valor]...], state:
  {text, level}, sheet: [[rótulo, valor]...], header: string}`.
- `onSession(id, term)`: chamado ao trocar de sessão.

## Métodos úteis

`sendText(text)`, `sendKey(ascii, scancode)`, `control(name, params)`,
`reconnect()`, `switchSession(id)`, `togglePanel(id)`, `refreshPanel()`,
`clearScreen()`, `focus()`.
