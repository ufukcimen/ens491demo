import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (id, type, amount, category, date) => ({ id, type, amount, category, date, note: '' });

async function withServer(transactions, fn) {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions }));
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    await fn((q) => fetch(baseUrl + '/api/reports/monthly' + q));
  } finally {
    await close();
  }
}

const seed = [
  tx('1', 'income', 1000, 'Salary', '2026-03-01'),
  tx('2', 'expense', 200.25, 'Food', '2026-03-10'),
  tx('3', 'expense', 100.1, 'Food', '2026-03-31'),
  tx('4', 'expense', 50, 'Transport', '2026-03-15'),
  tx('5', 'expense', 999, 'Food', '2026-02-28'),
  tx('6', 'income', 999, 'Salary', '2026-04-01'),
];

test('mixed month returns totals and categories; neighbours excluded; income-only category absent', async () => {
  await withServer(seed, async (get) => {
    const res = await get('?month=2026-03');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2026-03',
      income: 1000,
      expense: 350.35,
      balance: 649.65,
      categories: { Food: 300.35, Transport: 50 },
    });
  });
});

test('month without transactions returns zeros', async () => {
  await withServer(seed, async (get) => {
    const res = await get('?month=2025-01');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2025-01', income: 0, expense: 0, balance: 0, categories: {},
    });
  });
});

test('missing or malformed month returns 400', async () => {
  await withServer([], async (get) => {
    for (const q of ['', '?month=2025-13', '?month=2025-1', '?month=abc']) {
      const res = await get(q);
      assert.equal(res.status, 400, q);
      const body = await res.json();
      assert.equal(body.error, 'month must be given in YYYY-MM format');
    }
  });
});
