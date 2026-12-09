import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (id, type, amount, category, date) => ({ id, type, amount, category, date, note: '' });

const seed = [
  tx('1', 'income', 1000, 'salary', '2025-03-01'),
  tx('2', 'expense', 10.1, 'food', '2025-03-05'),
  tx('3', 'expense', 20.2, 'food', '2025-03-31'),
  tx('4', 'expense', 50, 'rent', '2025-03-10'),
  tx('5', 'income', 999, 'bonus', '2025-02-28'),
  tx('6', 'expense', 999, 'food', '2025-04-01'),
];

async function withApp(fn) {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions: seed }));
  const app = await startTestServer({ dataFile });
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

const get = (app, q) => fetch(app.baseUrl + '/api/reports/monthly' + q);

test('mixed month: totals, categories, neighbours excluded, income-only category absent', async () => {
  await withApp(async (app) => {
    const res = await get(app, '?month=2025-03');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2025-03',
      income: 1000,
      expense: 80.3,
      balance: 919.7,
      categories: { food: 30.3, rent: 50 },
    });
  });
});

test('month with no transactions returns zeros', async () => {
  await withApp(async (app) => {
    const res = await get(app, '?month=2030-01');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2030-01',
      income: 0,
      expense: 0,
      balance: 0,
      categories: {},
    });
  });
});

test('missing or malformed month returns 400', async () => {
  await withApp(async (app) => {
    for (const q of ['', '?month=2025-13', '?month=2025-1', '?month=abc']) {
      const res = await get(app, q);
      assert.equal(res.status, 400, q);
      const body = await res.json();
      assert.equal(body.error, 'month must be given in YYYY-MM format');
    }
  });
});
