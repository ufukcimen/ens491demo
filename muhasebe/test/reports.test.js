import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDataFile, startServer } from './helpers.js';

const seed = [
  { type: 'income', amount: 1000.1, category: 'Maas', date: '2025-03-01' },
  { type: 'income', amount: 200.2, category: 'Ek', date: '2025-03-31' },
  { type: 'expense', amount: 0.1, category: 'Market', date: '2025-03-05' },
  { type: 'expense', amount: 0.2, category: 'Market', date: '2025-03-06' },
  { type: 'expense', amount: 50, category: 'market', date: '2025-03-07' },
  { type: 'expense', amount: 99, category: 'Kira', date: '2025-02-28' },
  { type: 'income', amount: 500, category: 'Maas', date: '2025-02-28' },
  { type: 'expense', amount: 77, category: 'Kira', date: '2025-04-01' },
  { type: 'income', amount: 300, category: 'Maas', date: '2025-04-01' },
];

async function setup() {
  const s = await startServer({ dataFile: tempDataFile() });
  for (const tx of seed) {
    const r = await fetch(`${s.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(tx),
    });
    assert.equal(r.status, 201);
  }
  return s;
}

test('monthly report totals, categories and month boundaries', async () => {
  const s = await setup();
  try {
    const res = await fetch(`${s.baseUrl}/api/reports/monthly?month=2025-03`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2025-03',
      income: 1200.3,
      expense: 50.3,
      balance: 1150,
      categories: { Market: 0.3, market: 50 },
    });
  } finally {
    await s.close();
  }
});

test('empty month returns zeros', async () => {
  const s = await setup();
  try {
    const res = await fetch(`${s.baseUrl}/api/reports/monthly?month=2024-01`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2024-01', income: 0, expense: 0, balance: 0, categories: {},
    });
  } finally {
    await s.close();
  }
});

test('missing or malformed month gives 400', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    for (const q of ['', '?month=2025-3', '?month=2025-13', '?month=abc', '?month=']) {
      const res = await fetch(`${s.baseUrl}/api/reports/monthly${q}`);
      assert.equal(res.status, 400, q);
      assert.deepEqual(await res.json(), { error: 'month must be in YYYY-MM format' });
    }
  } finally {
    await s.close();
  }
});
