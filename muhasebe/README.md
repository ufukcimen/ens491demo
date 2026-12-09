# Muhasebe

Small ledger app. Node.js 22+, standard library only, no build step.

## Start

    npm start

Environment variables:

- `PORT` - port to listen on (default `3000`; `0` picks a free port).
- `DATA_FILE` - path of the ledger JSON file (default `./data/ledger.json`, relative to the current directory).

## Checks

    npm run verify

Runs all `tests/*.test.js` with `node --test`; exits non-zero if any test fails.
Tests use temporary files under `TMPDIR` and port 0.

## Adding routes

Add a file to `src/routes/` exporting `routes = [{ method, path, handler }]`.
Handlers are `async (ctx) => ({ status, json })` with `ctx = { req, url, dataFile, readJsonBody }`.
