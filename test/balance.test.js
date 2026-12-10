import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { computeBalance } from '../src/balance.js';
import { startServer, tempDataFile } from './helpers.js';

const tx = (type, amount) => ({ type, amount });
const post = (s, body) =>
  fetch(s.baseUrl + '/api/transactions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category: 'X', date: '2024-01-02', ...body }),
  });
const balance = async (s) => {
  const res = await fetch(s.baseUrl + '/api/balance');
  assert.equal(res.status, 200);
  return (await res.json()).balance;
};

test('computeBalance of empty list is 0', () => {
  assert.equal(computeBalance([]), 0);
});

test('computeBalance subtracts expenses from incomes', () => {
  assert.equal(computeBalance([tx('income', 100), tx('expense', 30), tx('expense', 20.5)]), 49.5);
  assert.equal(computeBalance([tx('expense', 10)]), -10);
});

test('computeBalance rounds floating point results', () => {
  assert.equal(computeBalance([tx('income', 0.1), tx('income', 0.2)]), 0.3);
});

test('GET /api/balance is 0 initially', async () => {
  const s = await startServer();
  try {
    assert.equal(await balance(s), 0);
  } finally {
    await s.stop();
  }
});

test('GET /api/balance reflects added transactions and survives restart', async () => {
  const dataFile = tempDataFile();
  try {
    const s1 = await startServer({ dataFile });
    try {
      assert.equal((await post(s1, { type: 'income', amount: 0.1 })).status, 201);
      assert.equal((await post(s1, { type: 'income', amount: 0.2 })).status, 201);
      assert.equal((await post(s1, { type: 'expense', amount: 0.05 })).status, 201);
      assert.equal(await balance(s1), 0.25);
    } finally {
      await s1.stop();
    }
    const s2 = await startServer({ dataFile });
    try {
      assert.equal(await balance(s2), 0.25);
    } finally {
      await s2.stop();
    }
  } finally {
    await fs.rm(dataFile, { force: true });
  }
});
