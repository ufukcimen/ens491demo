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
    await fn(baseUrl);
  } finally {
    await close();
  }
}

const seed = [
  tx('1', 'income', 1000, 'salary', '2026-03-01'),
  tx('2', 'expense', 10.1, 'food', '2026-03-05'),
  tx('3', 'expense', 20.2, 'food', '2026-03-31'),
  tx('4', 'expense', 50, 'rent', '2026-03-10'),
  tx('5', 'income', 999, 'bonus', '2026-02-28'),
  tx('6', 'expense', 77, 'misc', '2026-04-01'),
];

test('mixed month returns totals and categories; neighbours excluded; income-only category absent', async () => {
  await withServer(seed, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/reports/monthly?month=2026-03`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2026-03',
      income: 1000,
      expense: 80.3,
      balance: 919.7,
      categories: { food: 30.3, rent: 50 },
    });
  });
});

test('month without transactions returns zeros', async () => {
  await withServer(seed, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/reports/monthly?month=2025-01`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2025-01',
      income: 0,
      expense: 0,
      balance: 0,
      categories: {},
    });
  });
});

for (const [name, query] of [
  ['missing', ''],
  ['2025-13', '?month=2025-13'],
  ['2025-1', '?month=2025-1'],
  ['abc', '?month=abc'],
]) {
  test(`invalid month (${name}) returns 400`, async () => {
    await withServer([], async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reports/monthly${query}`);
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(typeof body.error, 'string');
      assert.equal(body.error, 'month must be given in YYYY-MM format');
    });
  });
}
