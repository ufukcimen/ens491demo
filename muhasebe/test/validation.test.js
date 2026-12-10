import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateTransaction } from '../src/validate.js';
import { startServer, makeTempDir } from './helpers.js';

const base = { type: 'expense', amount: 12.5, category: 'Market', date: '2025-03-04' };
const M = {
  body: 'Request body must be a JSON object',
  type: 'Type must be income or expense',
  num: 'Amount must be a number',
  pos: 'Amount must be greater than 0',
  dec: 'Amount must have at most 2 decimals',
  cat: 'Category must not be empty',
  date: 'Date must be a valid date in YYYY-MM-DD format',
  note: 'Note must be text',
};
const without = (k) => {
  const o = { ...base };
  delete o[k];
  return o;
};

const invalid = [
  [null, M.body], [[], M.body], ['x', M.body], [5, M.body],
  [{ ...base, type: 'other' }, M.type], [without('type'), M.type], [{ ...base, type: 'Income' }, M.type],
  [{ ...base, amount: '12.50' }, M.num], [{ ...base, amount: null }, M.num], [without('amount'), M.num],
  [{ ...base, amount: 0 }, M.pos], [{ ...base, amount: -5 }, M.pos],
  [{ ...base, amount: 1.005 }, M.dec],
  [{ ...base, category: '' }, M.cat], [{ ...base, category: '   ' }, M.cat],
  [{ ...base, category: 5 }, M.cat], [without('category'), M.cat],
  [{ ...base, date: '2025-02-30' }, M.date], [{ ...base, date: '2025-13-01' }, M.date],
  [{ ...base, date: '25-01-01' }, M.date], [without('date'), M.date], [{ ...base, date: 20250101 }, M.date],
  [{ ...base, note: 5 }, M.note],
];

test('validateTransaction accepts valid bodies', () => {
  assert.equal(validateTransaction(base), null);
  assert.equal(validateTransaction({ ...base, amount: 0.1 }), null);
  assert.equal(validateTransaction({ ...base, note: 'hi' }), null);
  assert.equal(validateTransaction({ ...base, note: null }), null);
  assert.equal(validateTransaction({ ...base, date: '2024-02-29' }), null);
});

test('validateTransaction returns the right message per rule', () => {
  for (const [body, msg] of invalid) assert.equal(validateTransaction(body), msg, JSON.stringify(body));
});

test('invalid requests get 400 and leave data untouched', async () => {
  const file = path.join(makeTempDir(), 'l.json');
  const s = await startServer({ dataFile: file });
  const url = s.baseUrl + '/api/transactions';
  const send = (raw) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
  try {
    assert.equal((await send(JSON.stringify(base))).status, 201);
    const listBefore = await (await fetch(url)).json();
    const fileBefore = fs.readFileSync(file, 'utf8');
    for (const [body, msg] of invalid) {
      const r = await send(JSON.stringify(body));
      assert.equal(r.status, 400, JSON.stringify(body));
      const j = await r.json();
      assert.equal(typeof j.error, 'string');
      assert.equal(j.error, msg);
    }
    const bad = await send('{not json');
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'Request body must be valid JSON' });
    assert.deepEqual(await (await fetch(url)).json(), listBefore);
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
  } finally { await s.close(); }
});
