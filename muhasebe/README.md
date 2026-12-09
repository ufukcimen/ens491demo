# Muhasebe

A small ledger app. Node.js 22 or newer, standard library only, no build step.

## Start

    npm start

Listens on `PORT` (default 3000; `0` picks a free port) and prints
`Muhasebe listening on http://localhost:<port>`.

## Checks

    npm run verify

Runs every `tests/*.test.js` with `node --test`; exits non-zero if a test fails.

## Environment variables

- `PORT` - HTTP port, default `3000`. `0` means a free port.
- `DATA_FILE` - path of the ledger JSON file, default `./data/ledger.json`
  (relative to the current working directory).

## Adding routes

Add a file in `src/routes/` exporting `routes = [{ method, path, handler }]`.
Handlers are `async (ctx) => ({ status, json })` or `({ status, contentType, body })`.
