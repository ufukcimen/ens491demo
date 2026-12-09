import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date, note: '' });

test('empty ledger', () => {
  assert.equal(computeBalance([]), 0);
  assert.ok(!Object.is(computeBalance([]), -0));
  assert.deepEqual(computeMonthlyReport([], '2026-01'), {
    month: '2026-01', income: 0, expense: 0, balance: 0, categories: {},
  });
});

test('mixed incomes and expenses', () => {
  const l = [tx('income', 100, 'salary', '2026-01-01'), tx('expense', 30.5, 'food', '2026-01-02')];
  assert.equal(computeBalance(l), 69.5);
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
  const l = [tx('income', 10, 'a', '2026-01-01'), tx('expense', 25.25, 'b', '2026-01-02')];
  assert.equal(computeBalance(l), -15.25);
  assert.equal(computeMonthlyReport(l, '2026-01').balance, -15.25);
});

test('month isolation incl. adjacent months and other year', () => {
  const l = [
    tx('income', 100, 'a', '2026-02-01'),
    tx('expense', 10, 'f', '2026-02-28'),
    tx('income', 1000, 'a', '2026-01-31'),
    tx('expense', 500, 'f', '2026-03-01'),
    tx('income', 7, 'a', '2025-02-10'),
    tx('expense', 3, 'f', '2025-02-10'),
  ];
  assert.deepEqual(computeMonthlyReport(l, '2026-02'), {
    month: '2026-02', income: 100, expense: 10, balance: 90, categories: { f: 10 },
  });
});

test('categories are case-sensitive, expense-only, in first-occurrence order', () => {
  const l = [
    tx('expense', 1.1, 'Food', '2026-01-01'),
    tx('expense', 2, 'food', '2026-01-02'),
    tx('income', 50, 'salary', '2026-01-03'),
    tx('expense', 0.2, 'Food', '2026-01-04'),
  ];
  const r = computeMonthlyReport(l, '2026-01');
  assert.deepEqual(r.categories, { Food: 1.3, food: 2 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
  assert.ok(!('salary' in r.categories));
});
