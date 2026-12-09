import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

let n = 0;
const tx = (type, amount, category, date) => ({
  id: `id-${++n}`, type, amount, category, date, note: '',
});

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

const get = async (baseUrl, qs) => {
  const res = await fetch(`${baseUrl}/api/reports/monthly${qs}`);
  return { status: res.status, body: await res.json() };
};

const seed = [
  tx('income', 1000, 'salary', '2026-03-01'),
  tx('expense', 10.1, 'food', '2026-03-05'),
  tx('expense', 20.2, 'food', '2026-03-31'),
  tx('expense', 5, 'transport', '2026-03-10'),
  tx('expense', 99, 'food', '2026-02-28'),
  tx('income', 500, 'bonus', '2026-04-01'),
  tx('expense', 77, 'rent', '2026-04-01'),
];

test('mixed month returns totals and categories; neighbours excluded; income-only category absent', async () => {
  await withServer(seed, async (baseUrl) => {
    const r = await get(baseUrl, '?month=2026-03');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, {
      month: '2026-03',
      income: 1000,
      expense: 35.3,
      balance: 964.7,
      categories: { food: 30.3, transport: 5 },
    });
    assert.equal('salary' in r.body.categories, false);
  });
});

test('month without transactions returns zeros', async () => {
  await withServer(seed, async (baseUrl) => {
    const r = await get(baseUrl, '?month=2025-01');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { month: '2025-01', income: 0, expense: 0, balance: 0, categories: {} });
  });
});

test('missing or malformed month returns 400', async () => {
  await withServer([], async (baseUrl) => {
    for (const qs of ['', '?month=2025-13', '?month=2025-1', '?month=abc']) {
      const r = await get(baseUrl, qs);
      assert.equal(r.status, 400, qs);
      assert.equal(r.body.error, 'month must be given in YYYY-MM format');
    }
  });
});
