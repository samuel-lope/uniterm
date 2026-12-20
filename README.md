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

Esqueleto inicial (v0.1.0): Worker no ar servindo a página placeholder.
A extração do terminal dos dois emuladores é o próximo passo.

## Desenvolvimento

```sh
npm install
npm run dev     # wrangler dev
npm run deploy  # wrangler deploy
```
