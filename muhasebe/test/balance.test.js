import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance } from '../src/money.js';
import { startTestServer, tempDataFile } from './helpers.js';

const tx = (type, amount) => ({ type, amount, category: 'c', date: '2026-01-01', note: '' });
const post = (baseUrl, body) =>
  fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const getBalance = async (baseUrl) => {
  const res = await fetch(`${baseUrl}/api/balance`);
  assert.equal(res.status, 200);
  return (await res.json()).balance;
};

test('empty list gives 0', () => assert.equal(computeBalance([]), 0));
test('mixed incomes and expenses', () =>
  assert.equal(computeBalance([tx('income', 100), tx('expense', 30.5), tx('income', 5.25)]), 74.75));
test('negative result', () => assert.equal(computeBalance([tx('income', 10), tx('expense', 25.5)]), -15.5));
test('0.1 + 0.2 gives 0.3', () => assert.equal(computeBalance([tx('income', 0.1), tx('income', 0.2)]), 0.3));

test('API balance after several POSTs', async () => {
  const s = await startTestServer();
  try {
    assert.equal(await getBalance(s.baseUrl), 0);
    await post(s.baseUrl, tx('income', 0.1));
    await post(s.baseUrl, tx('income', 0.2));
    await post(s.baseUrl, tx('expense', 0.05));
    assert.equal(await getBalance(s.baseUrl), 0.25);
  } finally {
    await s.close();
  }
});

test('balance unchanged after restart with same data file', async () => {
  const dataFile = tempDataFile();
  const a = await startTestServer({ dataFile });
  let before;
  try {
    await post(a.baseUrl, tx('income', 100));
    await post(a.baseUrl, tx('expense', 33.33));
    before = await getBalance(a.baseUrl);
  } finally {
    await a.close();
  }
  assert.equal(before, 66.67);
  const b = await startTestServer({ dataFile });
  try {
    assert.equal(await getBalance(b.baseUrl), before);
  } finally {
    await b.close();
  }
});
