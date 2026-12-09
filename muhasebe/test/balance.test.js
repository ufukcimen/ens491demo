import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDataFile, startServer } from './helpers.js';
import { sumBalance } from '../src/money.js';

const post = (baseUrl, type, amount) =>
  fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type, amount, category: 'x', date: '2025-01-01' }),
  });

const balance = async (baseUrl) => {
  const res = await fetch(`${baseUrl}/api/balance`);
  assert.equal(res.status, 200);
  return res.json();
};

test('empty ledger has balance 0', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    assert.deepEqual(await balance(s.baseUrl), { balance: 0 });
  } finally {
    await s.close();
  }
});

test('mixed incomes and expenses with decimals', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    await post(s.baseUrl, 'income', 1000);
    await post(s.baseUrl, 'income', 0.1);
    await post(s.baseUrl, 'expense', 250.5);
    await post(s.baseUrl, 'expense', 0.2);
    assert.deepEqual(await balance(s.baseUrl), { balance: 749.4 });
  } finally {
    await s.close();
  }
});

test('sumBalance avoids floating-point drift', () => {
  assert.equal(sumBalance([
    { type: 'income', amount: 0.1 },
    { type: 'income', amount: 0.2 },
  ]), 0.3);
  assert.equal(sumBalance([]), 0);
});

test('balance is unchanged after restart with same data file', async () => {
  const dataFile = tempDataFile();
  let s = await startServer({ dataFile });
  let before;
  try {
    await post(s.baseUrl, 'income', 100.1);
    await post(s.baseUrl, 'expense', 0.2);
    before = await balance(s.baseUrl);
  } finally {
    await s.close();
  }
  s = await startServer({ dataFile });
  try {
    assert.deepEqual(await balance(s.baseUrl), before);
    assert.equal(before.balance, 99.9);
  } finally {
    await s.close();
  }
});
