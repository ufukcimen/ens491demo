import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

const tx = (id, type, amount, category, date) => ({ id, type, amount, category, date });

async function withData(transactions, fn) {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions }));
  const s = await startTestServer({ dataFile });
  try {
    await fn(s.baseUrl);
  } finally {
    await s.close();
  }
}

async function report(baseUrl, query) {
  const res = await fetch(`${baseUrl}/api/reports/monthly${query}`);
  return { status: res.status, body: await res.json() };
}

const seed = [
  tx('1', 'income', 1000, 'salary', '2025-03-01'),
  tx('2', 'expense', 10.1, 'food', '2025-03-05'),
  tx('3', 'expense', 20.2, 'food', '2025-03-31'),
  tx('4', 'expense', 50, 'rent', '2025-03-10'),
  tx('5', 'expense', 999, 'food', '2025-02-28'),
  tx('6', 'income', 999, 'salary', '2025-04-01'),
];

test('mixed month returns correct totals and categories, excluding neighbouring months', async () => {
  await withData(seed, async (baseUrl) => {
    const r = await report(baseUrl, '?month=2025-03');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, {
      month: '2025-03',
      income: 1000,
      expense: 80.3,
      balance: 919.7,
      categories: { food: 30.3, rent: 50 },
    });
  });
});

test('income-only category is absent from categories', async () => {
  await withData(seed, async (baseUrl) => {
    const r = await report(baseUrl, '?month=2025-03');
    assert.ok(!('salary' in r.body.categories));
  });
});

test('empty month returns zeros', async () => {
  await withData(seed, async (baseUrl) => {
    const r = await report(baseUrl, '?month=2025-05');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { month: '2025-05', income: 0, expense: 0, balance: 0, categories: {} });
  });
});

test('missing or malformed month returns 400', async () => {
  await withData([], async (baseUrl) => {
    for (const q of ['', '?month=2025-13', '?month=2025-1', '?month=abc']) {
      const r = await report(baseUrl, q);
      assert.equal(r.status, 400, q);
      assert.equal(typeof r.body.error, 'string');
    }
  });
});
