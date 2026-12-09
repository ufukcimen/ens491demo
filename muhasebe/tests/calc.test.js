import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date });

test('empty ledger', () => {
  assert.ok(Object.is(computeBalance([]), 0));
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
  const r = computeMonthlyReport([tx('income', 0.1, 'a', '2026-01-01'), tx('income', 0.2, 'a', '2026-01-02')], '2026-01');
  assert.equal(r.income, 0.3);
});

test('negative balance and no -0', () => {
  assert.equal(computeBalance([tx('income', 10, 'a', '2026-01-01'), tx('expense', 25.25, 'b', '2026-01-01')]), -15.25);
  const r = computeMonthlyReport([tx('income', 5, 'a', '2026-01-01'), tx('expense', 5, 'b', '2026-01-01')], '2026-01');
  assert.ok(Object.is(r.balance, 0));
});

test('month isolation', () => {
  const l = [
    tx('income', 100, 'a', '2026-01-31'),
    tx('income', 1, 'a', '2026-02-01'),
    tx('expense', 2, 'f', '2025-12-31'),
    tx('expense', 4, 'f', '2025-01-15'),
    tx('expense', 8, 'f', '2026-01-15'),
  ];
  assert.deepEqual(computeMonthlyReport(l, '2026-01'), {
    month: '2026-01', income: 100, expense: 8, balance: 92, categories: { f: 8 },
  });
});

test('case-sensitive categories, income-only excluded, first-occurrence order', () => {
  const l = [
    tx('expense', 1.1, 'Food', '2026-03-01'),
    tx('expense', 2, 'food', '2026-03-02'),
    tx('expense', 0.2, 'Food', '2026-03-03'),
    tx('income', 50, 'salary', '2026-03-04'),
  ];
  const r = computeMonthlyReport(l, '2026-03');
  assert.deepEqual(r.categories, { Food: 1.3, food: 2 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
});
