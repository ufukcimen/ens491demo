# Muhasebe

Small ledger app. Node.js 22+, standard library only, no build step.

## Start

    npm start

Then open http://localhost:3000 (or the port printed on startup).

## Checks

    npm run verify

Runs every `tests/*.test.js` with `node --test`; exits non-zero when a test fails.
Tests use temporary data files under `TMPDIR` and port 0.

## Environment variables

- `PORT` - port to listen on (default 3000; 0 picks a free port).
- `DATA_FILE` - ledger data file (default `./data/ledger.json`, relative to the current directory).

## Routes

Every `*.js` file in `src/routes/` that exports `routes = [{ method, path, handler }]` is loaded automatically.
