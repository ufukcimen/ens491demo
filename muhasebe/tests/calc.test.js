import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const tx = (type, amount, category, date) => ({ type, amount, category, date, note: '' });

test('empty ledger', () => {
  assert.equal(computeBalance([]), 0);
  assert.deepEqual(computeMonthlyReport([], '2026-01'), {
    month: '2026-01', income: 0, expense: 0, balance: 0, categories: {},
  });
});

test('mixed incomes and expenses', () => {
  assert.equal(
    computeBalance([tx('income', 100, 'salary', '2026-01-01'), tx('expense', 40.5, 'food', '2026-01-02')]),
    59.5,
  );
});

test('rounding is exact', () => {
  assert.equal(computeBalance([tx('income', 0.1, 'a', '2026-01-01'), tx('income', 0.2, 'a', '2026-01-01')]), 0.3);
});

test('negative balance and no -0', () => {
  assert.equal(
    computeBalance([tx('income', 10, 'a', '2026-01-01'), tx('expense', 25.25, 'b', '2026-01-01')]),
    -15.25,
  );
  const zero = computeBalance([tx('income', 5, 'a', '2026-01-01'), tx('expense', 5, 'b', '2026-01-01')]);
  assert.ok(Object.is(zero, 0));
});

test('month isolation from adjacent months and other years', () => {
  const list = [
    tx('income', 100, 'salary', '2026-03-01'),
    tx('expense', 30, 'food', '2026-03-31'),
    tx('expense', 999, 'food', '2026-02-28'),
    tx('expense', 999, 'food', '2026-04-01'),
    tx('income', 999, 'salary', '2025-03-15'),
  ];
  assert.deepEqual(computeMonthlyReport(list, '2026-03'), {
    month: '2026-03', income: 100, expense: 30, balance: 70, categories: { food: 30 },
  });
});

test('categories are case-sensitive and exclude income-only', () => {
  const r = computeMonthlyReport(
    [
      tx('expense', 5, 'Food', '2026-01-01'),
      tx('expense', 0.1, 'food', '2026-01-02'),
      tx('expense', 0.2, 'food', '2026-01-03'),
      tx('income', 50, 'Salary', '2026-01-04'),
    ],
    '2026-01',
  );
  assert.deepEqual(r.categories, { Food: 5, food: 0.3 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
});
