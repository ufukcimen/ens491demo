# Muhasebe

Small ledger app. Node.js 22+ and the Node standard library only; no dependencies, no build step.

## Start

    npm start

## Check

    npm run verify

Runs every `tests/*.test.js` file with `node --test`; exits non-zero if a test fails.

## Environment variables

- `PORT` – port to listen on (default `3000`; `0` picks a free port).
- `DATA_FILE` – path of the ledger JSON file (default `./data/ledger.json`, relative to the current directory).

Routes are discovered automatically: each `src/routes/*.js` file exports `routes`, an array of `{ method, path, handler }`.
