# Muhasebe

A small ledger application. Node.js 22 or newer, standard library only, no build step.

## Start

    npm start

Environment variables:

- `PORT` - port to listen on (default `3000`; `0` picks a free port).
- `DATA_FILE` - path of the ledger JSON file (default `./data/ledger.json`, relative to the current directory).

## Checks

    npm run verify

Runs every `tests/*.test.js` file with `node --test` and exits non-zero if a test fails.
Tests use temporary files under `TMPDIR` and port 0.

## Adding routes

Add a file to `src/routes/` exporting `routes = [{ method, path, handler }]`.
It is discovered automatically at startup.
