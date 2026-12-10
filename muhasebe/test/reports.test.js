import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { monthlyReport, isValidMonth } from '../src/report.js';
import { startServer, makeTempDir } from './helpers.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date });

test('totals, balance and categories', () => {
  const r = monthlyReport([
    tx('income', 100.1, 'Salary', '2025-04-01'),
    tx('expense', 0.1, 'Food', '2025-04-02'),
    tx('expense', 0.2, 'Food', '2025-04-03'),
    tx('expense', 10, 'Rent', '2025-04-30'),
    tx('income', 5, 'Food', '2025-04-05'),
  ], '2025-04');
  assert.deepEqual(r, {
    month: '2025-04', income: 105.1, expense: 10.3, balance: 94.8,
    categories: { Food: 0.3, Rent: 10 },
  });
});

test('other months are excluded', () => {
  const r = monthlyReport([
    tx('expense', 5, 'A', '2025-03-31'),
    tx('expense', 7, 'A', '2025-04-01'),
    tx('income', 9, 'B', '2025-05-01'),
  ], '2025-04');
  assert.equal(r.expense, 7);
  assert.equal(r.income, 0);
  assert.deepEqual(r.categories, { A: 7 });
});

test('categories are case-sensitive', () => {
  const r = monthlyReport([
    tx('expense', 1, 'Food', '2025-04-01'),
    tx('expense', 2, 'food', '2025-04-02'),
  ], '2025-04');
  assert.deepEqual(r.categories, { Food: 1, food: 2 });
});

test('empty month', () => {
  assert.deepEqual(monthlyReport([], '2025-04'),
    { month: '2025-04', income: 0, expense: 0, balance: 0, categories: {} });
});

test('isValidMonth', () => {
  assert.equal(isValidMonth('2025-04'), true);
  for (const m of ['2025-13', '2025-00', '2025-3', 'abc', '', null, undefined, 202504, '2025-04-01']) {
    assert.equal(isValidMonth(m), false);
  }
});

test('HTTP report and validation', async () => {
  const s = await startServer({ dataFile: path.join(makeTempDir(), 'data.json') });
  try {
    for (const body of [
      { type: 'income', amount: 50, category: 'Salary', date: '2025-04-10' },
      { type: 'expense', amount: 20.5, category: 'Food', date: '2025-04-11' },
      { type: 'expense', amount: 3, category: 'Food', date: '2025-03-31' },
    ]) {
      const p = await fetch(s.baseUrl + '/api/transactions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(p.status, 201);
    }
    const ok = await fetch(s.baseUrl + '/api/reports/monthly?month=2025-04');
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), {
      month: '2025-04', income: 50, expense: 20.5, balance: 29.5, categories: { Food: 20.5 },
    });
    for (const q of ['', '?month=2025-13', '?month=2025-3', '?month=abc']) {
      const r = await fetch(s.baseUrl + '/api/reports/monthly' + q);
      assert.equal(r.status, 400, q);
      assert.deepEqual(await r.json(), { error: 'Month must be given in YYYY-MM format' });
    }
  } finally {
    await s.close();
  }
});
