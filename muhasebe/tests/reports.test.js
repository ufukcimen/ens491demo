import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (id, type, amount, category, date) => ({ id, type, amount, category, date, note: '' });

async function withServer(transactions, fn) {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions }));
  const t = await startTestServer({ dataFile });
  try {
    await fn(t);
  } finally {
    await t.close();
  }
}

const seed = [
  tx('1', 'income', 1000, 'salary', '2024-03-01'),
  tx('2', 'expense', 10.1, 'food', '2024-03-05'),
  tx('3', 'expense', 20.2, 'food', '2024-03-31'),
  tx('4', 'expense', 50, 'rent', '2024-03-10'),
  tx('5', 'expense', 999, 'food', '2024-02-29'),
  tx('6', 'income', 999, 'salary', '2024-04-01'),
];

test('mixed month returns correct totals and categories, excluding neighbours', async () => {
  await withServer(seed, async (t) => {
    const res = await fetch(`${t.baseUrl}/api/reports/monthly?month=2024-03`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2024-03',
      income: 1000,
      expense: 80.3,
      balance: 919.7,
      categories: { food: 30.3, rent: 50 },
    });
  });
});

test('income-only category is absent from categories', async () => {
  await withServer(seed, async (t) => {
    const body = await (await fetch(`${t.baseUrl}/api/reports/monthly?month=2024-03`)).json();
    assert.equal('salary' in body.categories, false);
  });
});

test('empty month returns zeros', async () => {
  await withServer(seed, async (t) => {
    const res = await fetch(`${t.baseUrl}/api/reports/monthly?month=2023-01`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2023-01',
      income: 0,
      expense: 0,
      balance: 0,
      categories: {},
    });
  });
});

test('missing or malformed month returns 400', async () => {
  await withServer([], async (t) => {
    for (const q of ['', '?month=2025-13', '?month=2025-1', '?month=abc']) {
      const res = await fetch(`${t.baseUrl}/api/reports/monthly${q}`);
      assert.equal(res.status, 400, q);
      const body = await res.json();
      assert.equal(typeof body.error, 'string');
    }
  });
});
