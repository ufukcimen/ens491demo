# Muhasebe

A small bookkeeping app. Node.js 22 or newer, standard library only, no build step.

## Start

    npm start

Open the printed URL (`Muhasebe listening on http://localhost:<port>`).

## Run the checks

    npm run verify

This runs every `tests/*.test.js` file with `node --test` and exits non-zero if a test fails.

## Environment variables

- `PORT` - port to listen on (default `3000`; `0` picks a free port).
- `DATA_FILE` - path of the ledger JSON file (default `./data/ledger.json`, relative to the current directory).

Tests use temporary files under `TMPDIR` and port 0.
