import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date, note: '' });

test('empty ledger', () => {
  assert.equal(computeBalance([]), 0);
  assert.ok(!Object.is(computeBalance([]), -0));
  assert.deepEqual(computeMonthlyReport([], '2026-03'), {
    month: '2026-03',
    income: 0,
    expense: 0,
    balance: 0,
    categories: {},
  });
});

test('mixed incomes and expenses', () => {
  const t = [
    tx('income', 1000, 'salary', '2026-03-01'),
    tx('expense', 250.5, 'food', '2026-03-02'),
    tx('expense', 49.5, 'rent', '2026-03-03'),
  ];
  assert.equal(computeBalance(t), 700);
  assert.deepEqual(computeMonthlyReport(t, '2026-03'), {
    month: '2026-03',
    income: 1000,
    expense: 300,
    balance: 700,
    categories: { food: 250.5, rent: 49.5 },
  });
});

test('rounding is exact', () => {
  assert.equal(
    computeBalance([tx('income', 0.1, 'a', '2026-01-01'), tx('income', 0.2, 'a', '2026-01-01')]),
    0.3,
  );
  const r = computeMonthlyReport(
    [
      tx('income', 0.1, 'a', '2026-01-01'),
      tx('income', 0.2, 'a', '2026-01-02'),
      tx('expense', 0.1, 'x', '2026-01-03'),
      tx('expense', 0.2, 'x', '2026-01-04'),
    ],
    '2026-01',
  );
  assert.equal(r.income, 0.3);
  assert.equal(r.expense, 0.3);
  assert.equal(r.balance, 0);
  assert.ok(!Object.is(r.balance, -0));
  assert.equal(r.categories.x, 0.3);
});

test('negative balance', () => {
  const t = [tx('income', 10, 's', '2026-02-01'), tx('expense', 25.25, 'f', '2026-02-02')];
  assert.equal(computeBalance(t), -15.25);
  assert.equal(computeMonthlyReport(t, '2026-02').balance, -15.25);
});

test('month isolation', () => {
  const t = [
    tx('income', 100, 's', '2026-03-15'),
    tx('expense', 10, 'f', '2026-03-31'),
    tx('income', 1, 's', '2026-02-28'),
    tx('expense', 2, 'f', '2026-04-01'),
    tx('income', 4, 's', '2025-03-15'),
    tx('expense', 8, 'f', '2025-03-15'),
  ];
  assert.deepEqual(computeMonthlyReport(t, '2026-03'), {
    month: '2026-03',
    income: 100,
    expense: 10,
    balance: 90,
    categories: { f: 10 },
  });
});

test('categories are case-sensitive, expense-only, in first-occurrence order', () => {
  const t = [
    tx('expense', 5, 'Food', '2026-03-01'),
    tx('expense', 3, 'food', '2026-03-02'),
    tx('income', 50, 'bonus', '2026-03-03'),
    tx('expense', 2, 'Food', '2026-03-04'),
  ];
  const r = computeMonthlyReport(t, '2026-03');
  assert.deepEqual(r.categories, { Food: 7, food: 3 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
  assert.ok(!('bonus' in r.categories));
});
