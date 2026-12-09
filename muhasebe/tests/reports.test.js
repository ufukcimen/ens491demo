import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

let n = 0;
const tx = (type, amount, category, date) => ({ id: 't' + ++n, type, amount, category, date, note: '' });

async function report(transactions, query) {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions }));
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const res = await fetch(baseUrl + '/api/reports/monthly' + query);
    return { status: res.status, body: await res.json() };
  } finally {
    await close();
  }
}

const seed = [
  tx('income', 1000, 'salary', '2025-03-01'),
  tx('expense', 10.1, 'food', '2025-03-05'),
  tx('expense', 20.2, 'food', '2025-03-31'),
  tx('expense', 50, 'rent', '2025-03-10'),
  tx('expense', 999, 'food', '2025-02-28'),
  tx('income', 999, 'salary', '2025-04-01'),
];

test('mixed month returns correct totals and categories', async () => {
  const r = await report(seed, '?month=2025-03');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    month: '2025-03',
    income: 1000,
    expense: 80.3,
    balance: 919.7,
    categories: { food: 30.3, rent: 50 },
  });
});

test('neighbouring months are excluded', async () => {
  const r = await report(seed, '?month=2025-02');
  assert.equal(r.body.expense, 999);
  assert.equal(r.body.income, 0);
  assert.deepEqual(r.body.categories, { food: 999 });
});

test('income-only category is absent from categories', async () => {
  const r = await report(seed, '?month=2025-03');
  assert.ok(!('salary' in r.body.categories));
});

test('empty month returns zeros', async () => {
  const r = await report(seed, '?month=2024-01');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { month: '2024-01', income: 0, expense: 0, balance: 0, categories: {} });
});

for (const [label, q] of [
  ['missing', ''],
  ['2025-13', '?month=2025-13'],
  ['2025-1', '?month=2025-1'],
  ['abc', '?month=abc'],
]) {
  test(`invalid month (${label}) returns 400`, async () => {
    const r = await report(seed, q);
    assert.equal(r.status, 400);
    assert.equal(typeof r.body.error, 'string');
  });
}
