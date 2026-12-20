# uniterm

Terminal compartilhado dos emuladores [basic-m6502](https://github.com/samuel-lope/basic-m6502)
e [msdos-8086](https://github.com/samuel-lope/msdos-8086).

Projeto standalone (Cloudflare Worker) que concentra a implementação única de
terminal dos dois projetos: renderização da tela texto, cursor, teclado físico
e virtual (mobile), temas e acessórios de sessão — para que uma melhoria feita
aqui valha para os dois emuladores.

- Produção: https://uniterm.samuellopes.com.br
- Saúde: https://uniterm.samuellopes.com.br/health

## Estado

**v0.2.0** — componente pronto e demonstrável:

- `public/v0.2.0/uniterm.js` + `uniterm.css`: o terminal (URLs imutáveis,
  cache de 1 ano; os emuladores fixam a versão exata);
- `/` é a página demo com uma máquina falsa, alternável entre os modos
  `key` (DOS) e `line` (BASIC), sem precisar de nenhum emulador;
- protocolo e API do componente em [PROTOCOL.md](PROTOCOL.md).

Migrações dos emuladores (PRs separados, nesta ordem):
msdos-8086 primeiro (terminal mais rico), basic-m6502 depois.

## Desenvolvimento

```sh
npm install
npm run dev     # wrangler dev
npm run deploy  # wrangler deploy
```
