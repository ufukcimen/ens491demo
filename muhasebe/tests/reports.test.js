import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (id, type, amount, category, date) => ({ id, type, amount, category, date, note: '' });

async function withData(transactions, fn) {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions }));
  const t = await startTestServer({ dataFile });
  try {
    await fn(t);
  } finally {
    await t.close();
  }
}
const get = (t, q) => fetch(`${t.baseUrl}/api/reports/monthly${q}`);

const seed = [
  tx('1', 'income', 1000, 'salary', '2024-03-01'),
  tx('2', 'expense', 10.1, 'food', '2024-03-05'),
  tx('3', 'expense', 20.2, 'food', '2024-03-31'),
  tx('4', 'expense', 50, 'rent', '2024-03-10'),
  tx('5', 'income', 999, 'salary', '2024-02-29'),
  tx('6', 'expense', 999, 'food', '2024-04-01'),
];

test('mixed month returns totals and categories; other months excluded', () =>
  withData(seed, async (t) => {
    const res = await get(t, '?month=2024-03');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2024-03',
      income: 1000,
      expense: 80.3,
      balance: 919.7,
      categories: { food: 30.3, rent: 50 },
    });
  }));

test('income-only category is absent from categories', () =>
  withData(seed, async (t) => {
    const body = await (await get(t, '?month=2024-03')).json();
    assert.ok(!('salary' in body.categories));
  }));

test('empty month returns zeros', () =>
  withData(seed, async (t) => {
    const res = await get(t, '?month=2023-01');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2023-01',
      income: 0,
      expense: 0,
      balance: 0,
      categories: {},
    });
  }));

for (const q of ['', '?month=2025-13', '?month=2025-1', '?month=abc']) {
  test(`invalid month "${q}" returns 400`, () =>
    withData([], async (t) => {
      const res = await get(t, q);
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(typeof body.error, 'string');
    }));
}
