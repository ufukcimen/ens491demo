import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyReport } from '../src/report.js';
import { startTestServer } from './helpers.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date, note: '' });

test('totals, balance and categories for a month', () => {
  const r = monthlyReport(
    [
      tx('income', 100.1, 'Salary', '2025-03-01'),
      tx('expense', 0.1, 'Food', '2025-03-02'),
      tx('expense', 0.2, 'Food', '2025-03-03'),
      tx('expense', 10, 'Rent', '2025-03-31'),
    ],
    '2025-03',
  );
  assert.deepEqual(r, {
    month: '2025-03',
    income: 100.1,
    expense: 10.3,
    balance: 89.8,
    categories: { Food: 0.3, Rent: 10 },
  });
});

test('neighbouring months are ignored', () => {
  const r = monthlyReport(
    [
      tx('expense', 5, 'Food', '2025-02-28'),
      tx('expense', 7, 'Food', '2025-04-01'),
      tx('income', 9, 'Pay', '2024-03-10'),
      tx('expense', 2, 'Food', '2025-03-15'),
    ],
    '2025-03',
  );
  assert.equal(r.expense, 2);
  assert.equal(r.income, 0);
  assert.deepEqual(r.categories, { Food: 2 });
});

test('income-only categories are excluded', () => {
  const r = monthlyReport([tx('income', 50, 'Gift', '2025-03-01')], '2025-03');
  assert.deepEqual(r.categories, {});
  assert.equal(r.income, 50);
});

test('categories are case-sensitive', () => {
  const r = monthlyReport(
    [tx('expense', 1, 'food', '2025-03-01'), tx('expense', 2, 'Food', '2025-03-01')],
    '2025-03',
  );
  assert.deepEqual(r.categories, { food: 1, Food: 2 });
});

test('empty month gives zeros', () => {
  assert.deepEqual(monthlyReport([tx('expense', 1, 'a', '2025-01-01')], '2025-03'), {
    month: '2025-03',
    income: 0,
    expense: 0,
    balance: 0,
    categories: {},
  });
});

test('API monthly report 200 shape', async () => {
  const s = await startTestServer();
  try {
    for (const t of [
      tx('income', 100, 'Salary', '2025-03-01'),
      tx('expense', 30.25, 'Food', '2025-03-05'),
      tx('expense', 99, 'Food', '2025-04-05'),
    ]) {
      const p = await fetch(`${s.baseUrl}/api/transactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(t),
      });
      assert.equal(p.status, 201);
    }
    const res = await fetch(`${s.baseUrl}/api/reports/monthly?month=2025-03`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      month: '2025-03',
      income: 100,
      expense: 30.25,
      balance: 69.75,
      categories: { Food: 30.25 },
    });
  } finally {
    await s.close();
  }
});

test('API rejects missing or malformed month', async () => {
  const s = await startTestServer();
  try {
    for (const q of ['', '?month=', '?month=2025-13', '?month=2025-1', '?month=2025-00', '?month=abc']) {
      const res = await fetch(`${s.baseUrl}/api/reports/monthly${q}`);
      assert.equal(res.status, 400, q);
      assert.deepEqual(await res.json(), { error: 'Month must be given in YYYY-MM format' });
    }
  } finally {
    await s.close();
  }
});
