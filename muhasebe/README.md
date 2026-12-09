# Muhasebe

Small ledger app. Node.js 22+ and the standard library only; no dependencies, no build.

## Start

    npm start

Environment variables:

- `PORT` - port to listen on (default 3000; 0 picks a free port).
- `DATA_FILE` - ledger data file (default `./data/ledger.json`, relative to the current directory).

## Checks

    npm run verify

Runs all `tests/*.test.js` with `node --test`; exits non-zero if a test fails.
Tests use temporary files under `TMPDIR` and port 0.
