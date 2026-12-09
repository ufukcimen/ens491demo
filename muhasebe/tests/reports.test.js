import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (id, type, amount, category, date) => ({ id, type, amount, category, date, note: '' });

const seed = [
  tx('1', 'income', 1000, 'salary', '2024-03-01'),
  tx('2', 'expense', 10.1, 'food', '2024-03-05'),
  tx('3', 'expense', 20.2, 'food', '2024-03-31'),
  tx('4', 'expense', 50, 'rent', '2024-03-10'),
  tx('5', 'expense', 999, 'food', '2024-02-29'),
  tx('6', 'income', 999, 'bonus', '2024-04-01'),
];

async function setup(transactions = seed) {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions }));
  const t = await startTestServer({ dataFile });
  const get = (q) => fetch(`${t.baseUrl}/api/reports/monthly${q}`);
  return { t, get };
}

test('mixed month returns totals and categories, excluding neighbours and income-only categories', async () => {
  const { t, get } = await setup();
  try {
    const res = await get('?month=2024-03');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2024-03',
      income: 1000,
      expense: 80.3,
      balance: 919.7,
      categories: { food: 30.3, rent: 50 },
    });
  } finally {
    await t.close();
  }
});

test('month with no transactions returns zeros', async () => {
  const { t, get } = await setup();
  try {
    const res = await get('?month=2023-01');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2023-01', income: 0, expense: 0, balance: 0, categories: {},
    });
  } finally {
    await t.close();
  }
});

test('missing or malformed month returns 400', async () => {
  const { t, get } = await setup();
  try {
    for (const q of ['', '?month=2025-13', '?month=2025-1', '?month=abc']) {
      const res = await get(q);
      assert.equal(res.status, 400, q);
      const body = await res.json();
      assert.equal(body.error, 'month must be given in YYYY-MM format');
    }
  } finally {
    await t.close();
  }
});
