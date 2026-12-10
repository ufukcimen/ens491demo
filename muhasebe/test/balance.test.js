import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { computeBalance } from '../src/balance.js';
import { startServer, makeTempDir } from './helpers.js';

const tx = (type, amount) => ({ type, amount });
const post = (s, body) => fetch(s.baseUrl + '/api/transactions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ category: 'X', date: '2025-01-01', ...body }),
});
const getBalance = async (s) => {
  const r = await fetch(s.baseUrl + '/api/balance');
  assert.equal(r.status, 200);
  return (await r.json()).balance;
};

test('empty ledger gives 0', () => assert.equal(computeBalance([]), 0));
test('mixed incomes and expenses', () => {
  assert.equal(computeBalance([tx('income', 100), tx('expense', 30.25), tx('income', 5)]), 74.75);
});
test('0.1 + 0.2 gives 0.3', () => {
  assert.equal(computeBalance([tx('income', 0.1), tx('income', 0.2)]), 0.3);
});
test('negative balance', () => {
  assert.equal(computeBalance([tx('income', 10), tx('expense', 25.5)]), -15.5);
});

test('GET /api/balance reflects posted transactions and survives restart', async () => {
  const file = path.join(makeTempDir(), 'l.json');
  let s = await startServer({ dataFile: file });
  try {
    assert.equal(await getBalance(s), 0);
    await post(s, { type: 'income', amount: 0.1 });
    await post(s, { type: 'income', amount: 0.2 });
    await post(s, { type: 'expense', amount: 0.05 });
    assert.equal(await getBalance(s), 0.25);
  } finally { await s.close(); }
  s = await startServer({ dataFile: file });
  try {
    assert.equal(await getBalance(s), 0.25);
  } finally { await s.close(); }
});
