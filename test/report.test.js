import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyReport } from '../src/report.js';
import { startServer } from './helpers.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date });
const data = [
  tx('income', 100.1, 'Salary', '2025-01-31'),
  tx('expense', 5, 'Food', '2025-01-31'),
  tx('income', 200.2, 'Salary', '2025-02-01'),
  tx('expense', 0.1, 'Food', '2025-02-01'),
  tx('expense', 0.2, 'Food', '2025-02-28'),
  tx('expense', 7, 'food', '2025-02-15'),
  tx('income', 50, 'Food', '2025-02-10'),
  tx('expense', 9, 'Rent', '2025-03-01'),
];

test('monthlyReport totals one month only', () => {
  assert.deepEqual(monthlyReport(data, '2025-02'), {
    month: '2025-02',
    income: 250.2,
    expense: 7.3,
    balance: 242.9,
    categories: { Food: 0.3, food: 7 },
  });
});

test('monthlyReport excludes adjacent months', () => {
  assert.deepEqual(monthlyReport(data, '2025-01'), {
    month: '2025-01',
    income: 100.1,
    expense: 5,
    balance: 95.1,
    categories: { Food: 5 },
  });
});

test('monthlyReport of empty month', () => {
  assert.deepEqual(monthlyReport(data, '2024-12'), {
    month: '2024-12',
    income: 0,
    expense: 0,
    balance: 0,
    categories: {},
  });
});

const post = (s, body) =>
  fetch(s.baseUrl + '/api/transactions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

test('GET /api/reports/monthly returns report', async () => {
  const s = await startServer();
  try {
    for (const t of data) assert.equal((await post(s, t)).status, 201);
    const res = await fetch(s.baseUrl + '/api/reports/monthly?month=2025-02');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), monthlyReport(data, '2025-02'));
  } finally {
    await s.stop();
  }
});

test('GET /api/reports/monthly rejects bad month', async () => {
  const s = await startServer();
  try {
    for (const q of ['', '?month=2025-13', '?month=2025-1']) {
      const res = await fetch(s.baseUrl + '/api/reports/monthly' + q);
      assert.equal(res.status, 400);
      assert.equal(typeof (await res.json()).error, 'string');
    }
  } finally {
    await s.stop();
  }
});
