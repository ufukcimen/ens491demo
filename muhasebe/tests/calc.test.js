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
  assert.deepEqual(computeMonthlyReport(l, '2026-01'), {
    month: '2026-01', income: 100, expense: 30.5, balance: 69.5, categories: { food: 30.5 },
  });
});

test('rounding', () => {
  const l = [tx('income', 0.1, 'a', '2026-01-01'), tx('income', 0.2, 'a', '2026-01-02')];
  assert.equal(computeBalance(l), 0.3);
  assert.equal(computeMonthlyReport(l, '2026-01').income, 0.3);
  const e = [tx('expense', 0.1, 'a', '2026-01-01'), tx('expense', 0.2, 'a', '2026-01-02')];
  assert.equal(computeMonthlyReport(e, '2026-01').categories.a, 0.3);
});

test('negative balance', () => {
  const l = [tx('income', 10, 's', '2026-01-01'), tx('expense', 25.25, 'f', '2026-01-02')];
  assert.equal(computeBalance(l), -15.25);
  assert.equal(computeMonthlyReport(l, '2026-01').balance, -15.25);
});

test('month isolation', () => {
  const l = [
    tx('income', 1, 's', '2025-12-31'),
    tx('expense', 2, 'f', '2026-02-01'),
    tx('income', 4, 's', '2025-01-15'),
    tx('income', 8, 's', '2026-01-15'),
    tx('expense', 3, 'f', '2026-01-31'),
  ];
  assert.deepEqual(computeMonthlyReport(l, '2026-01'), {
    month: '2026-01', income: 8, expense: 3, balance: 5, categories: { f: 3 },
  });
});

test('case-sensitive categories and income-only exclusion', () => {
  const l = [
    tx('expense', 5, 'Food', '2026-01-01'),
    tx('expense', 7, 'food', '2026-01-02'),
    tx('expense', 1, 'Food', '2026-01-03'),
    tx('income', 50, 'salary', '2026-01-04'),
  ];
  const r = computeMonthlyReport(l, '2026-01');
  assert.deepEqual(r.categories, { Food: 6, food: 7 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
  assert.ok(!('salary' in r.categories));
});
