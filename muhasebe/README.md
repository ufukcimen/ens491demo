# Muhasebe

A small ledger app. Node.js 22+ and the Node standard library only; no dependencies, no build step.

## Start

    npm start

The app listens on `http://localhost:3000` by default.

## Run the checks

    npm run verify

This runs `node --test` and exits non-zero if any test fails. Tests live in `tests/*.test.js`.

## Environment variables

- `PORT` - port to listen on (default `3000`; `0` picks a free port).
- `DATA_FILE` - path of the ledger JSON file (default `./data/ledger.json`, relative to the current directory).

## Adding routes

Add a file to `src/routes/` exporting `routes = [{ method, path, handler }]`. It is picked up automatically.
