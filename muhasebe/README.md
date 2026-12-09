# Muhasebe

A small accounting app built on Node.js 22+ using only the standard library (no dependencies, no build step).

## Commands

- `npm start` — start the server (`PORT`, default 3000; `DATA_FILE`, default `./data/ledger.json`).
- `npm run verify` — run all tests with `node --test`.

New routes go in `src/routes/*.js`, each default-exporting an array of `{ method, path, handler }`.
