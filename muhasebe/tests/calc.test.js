import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date, note: '' });

test('empty ledger', () => {
  assert.equal(Object.is(computeBalance([]), 0), true);
  assert.deepEqual(computeMonthlyReport([], '2026-01'), {
    month: '2026-01', income: 0, expense: 0, balance: 0, categories: {},
  });
});

test('mixed incomes and expenses', () => {
  const t = [tx('income', 100, 'salary', '2026-01-01'), tx('expense', 30.5, 'food', '2026-01-02')];
  assert.equal(computeBalance(t), 69.5);
  assert.deepEqual(computeMonthlyReport(t, '2026-01'), {
    month: '2026-01', income: 100, expense: 30.5, balance: 69.5, categories: { food: 30.5 },
  });
});

test('rounding is exact', () => {
  const t = [tx('income', 0.1, 'a', '2026-01-01'), tx('income', 0.2, 'a', '2026-01-02')];
  assert.equal(computeBalance(t), 0.3);
  assert.equal(computeMonthlyReport(t, '2026-01').income, 0.3);
  const e = [tx('expense', 0.1, 'x', '2026-01-01'), tx('expense', 0.2, 'x', '2026-01-01')];
  assert.equal(computeMonthlyReport(e, '2026-01').categories.x, 0.3);
});

test('negative balance and no -0', () => {
  const t = [tx('income', 10, 'a', '2026-01-01'), tx('expense', 25.25, 'b', '2026-01-02')];
  assert.equal(computeBalance(t), -15.25);
  assert.equal(computeMonthlyReport(t, '2026-01').balance, -15.25);
  const z = [tx('income', 5, 'a', '2026-01-01'), tx('expense', 5, 'a', '2026-01-01')];
  assert.equal(Object.is(computeBalance(z), 0), true);
  assert.equal(Object.is(computeMonthlyReport(z, '2026-01').balance, 0), true);
});

test('month isolation from adjacent months and other years', () => {
  const t = [
    tx('income', 1, 'a', '2026-01-31'),
    tx('income', 2, 'a', '2026-02-01'),
    tx('income', 4, 'a', '2026-03-01'),
    tx('expense', 8, 'a', '2025-02-15'),
    tx('expense', 16, 'a', '2027-02-15'),
  ];
  assert.deepEqual(computeMonthlyReport(t, '2026-02'), {
    month: '2026-02', income: 2, expense: 0, balance: 2, categories: {},
  });
});

test('categories are case-sensitive, expense-only, in first-occurrence order', () => {
  const t = [
    tx('expense', 5, 'Food', '2026-01-01'),
    tx('expense', 3, 'food', '2026-01-02'),
    tx('income', 50, 'salary', '2026-01-03'),
    tx('expense', 2, 'Food', '2026-01-04'),
  ];
  const r = computeMonthlyReport(t, '2026-01');
  assert.deepEqual(r.categories, { Food: 7, food: 3 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
  assert.equal('salary' in r.categories, false);
});
