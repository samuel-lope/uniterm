# uniterm

Terminal compartilhado dos emuladores [basic-m6502](https://github.com/samuel-lope/basic-m6502)
e [msdos-8086](https://github.com/samuel-lope/msdos-8086).

Projeto standalone (Cloudflare Worker) que concentra a implementação única de
terminal dos dois projetos: renderização da tela texto, cursor, teclado físico
e virtual (mobile), temas e acessórios de sessão — para que uma melhoria feita
aqui valha para os dois emuladores.

Desde a centralização do acesso, o uniterm também é **o único terminal** dos
dois emuladores: as aplicações deles guardam só a documentação (Swagger) e as
APIs, e as páginas de máquina vivem aqui — `/` escolhe a máquina, `/msdos/` e
`/basic/` abrem o terminal de cada uma, conectando direto no backend do
emulador correspondente.

- Produção: https://uniterm.samuellopes.com.br
- Saúde: https://uniterm.samuellopes.com.br/health

## Estado

**v0.4.0** — terminal de verdade:

- **correção dos cursores fantasmas** (a linha onde o cursor pousou
  guardava o bloco para sempre) e **colunas responsivas**: abaixo de
  640px a grade usa 40 colunas, a fonte cresce e a tela ocupa o
  retrato do celular; o conteúdo é re-envelopado ao cruzar o
  breakpoint. No desktop, 80×25 como sempre;
- **grade fixa 80×25** com cursor na posição real e interpretação do
  fluxo (CR, LF/ONLCR, BS, ESC[2J, ESC[H, scrollback); a fonte se ajusta
  à grade na área disponível, igual em qualquer tela;
- **sessão gerada pelo terminal**: sem sessão nomeada na URL, o
  componente gera a chave, guarda no navegador e a usa nas conexões —
  cada visitante com sua máquina e seu disco;
- moldura única (tema e layout do componente, sem variação por
  hospedeiro); no modo `line` a edição da linha é dentro da grade;
- `public/v0.3.0/uniterm.js` + `uniterm.css` (URLs imutáveis, cache de
  1 ano; a v0.2.0 continua publicada para as páginas que a fixaram);
- `/` é a página de escolha da máquina; `/msdos/` e `/basic/` são os
  terminais reais (telemetria do 8086, painéis Flash/Settings do 6502
  hospedados aqui, chamando as APIs dos emuladores); `/demo/` guarda a
  página demo com uma máquina falsa, alternável entre os modos `key`
  (DOS) e `line` (BASIC), sem precisar de nenhum emulador;
- **sessão nova é cunhada pelo backend**: sem sessão na URL nem no
  navegador, a página da máquina pede o id ao emulador
  (`POST /api/session` no msdos, `POST /session` no basic — slug de
  16 caracteres) antes de abrir o terminal; a geração local do
  componente fica como reserva se o backend não responder. A ação
  New Session do basic cunha pelo backend também;
- protocolo e API do componente em [PROTOCOL.md](PROTOCOL.md).

## Desenvolvimento

```sh
npm install
npm run dev     # wrangler dev
npm run deploy  # wrangler deploy
```
