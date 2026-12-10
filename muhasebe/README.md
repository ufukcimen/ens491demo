# Muhasebe

Small accounting app using only the Node.js standard library. Requires Node.js 22+.

## Run

    npm start

- `PORT`: port to listen on (default 3000).
- `DATA_FILE`: ledger data file (default `data/ledger.json` under the current directory).

## Test

    npm run verify

Runs every `*.test.js` file with `node --test`; exits non-zero if any test fails.

## Adding features

Add a file in `src/routes/` whose default export is an array of `{ method, path, handler }`.
