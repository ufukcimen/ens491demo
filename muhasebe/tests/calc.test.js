import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date });

test('empty ledger', () => {
  assert.equal(computeBalance([]), 0);
  assert.ok(!Object.is(computeBalance([]), -0));
  assert.deepEqual(computeMonthlyReport([], '2026-01'), {
    month: '2026-01', income: 0, expense: 0, balance: 0, categories: {},
  });
});

test('mixed incomes and expenses', () => {
  const l = [tx('income', 100, 'salary', '2026-01-01'), tx('expense', 40.5, 'food', '2026-01-02')];
  assert.equal(computeBalance(l), 59.5);
});

test('rounding', () => {
  assert.equal(computeBalance([tx('income', 0.1, 'a', '2026-01-01'), tx('income', 0.2, 'a', '2026-01-01')]), 0.3);
  const r = computeMonthlyReport([
    tx('income', 0.3, 'a', '2026-01-01'),
    tx('expense', 0.1, 'x', '2026-01-02'),
    tx('expense', 0.2, 'x', '2026-01-03'),
  ], '2026-01');
  assert.equal(r.balance, 0);
  assert.ok(!Object.is(r.balance, -0));
  assert.equal(r.categories.x, 0.3);
});

test('negative balance', () => {
  assert.equal(computeBalance([tx('income', 10, 'a', '2026-01-01'), tx('expense', 25.25, 'b', '2026-01-01')]), -15.25);
});

test('month isolation', () => {
  const l = [
    tx('income', 100, 's', '2026-01-31'),
    tx('expense', 10, 'food', '2026-01-15'),
    tx('expense', 1, 'food', '2025-01-15'),
    tx('expense', 2, 'food', '2026-02-01'),
    tx('income', 4, 's', '2025-12-31'),
    tx('expense', 8, 'food', '2026-10-01'),
  ];
  assert.deepEqual(computeMonthlyReport(l, '2026-01'), {
    month: '2026-01', income: 100, expense: 10, balance: 90, categories: { food: 10 },
  });
  assert.equal(computeMonthlyReport(l, '2026-02').expense, 2);
});

test('categories are case-sensitive, expense only, in first-occurrence order', () => {
  const l = [
    tx('expense', 5, 'Food', '2026-03-01'),
    tx('expense', 3, 'food', '2026-03-02'),
    tx('income', 50, 'salary', '2026-03-03'),
    tx('expense', 1.1, 'Food', '2026-03-04'),
  ];
  const r = computeMonthlyReport(l, '2026-03');
  assert.deepEqual(r.categories, { Food: 6.1, food: 3 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
});
