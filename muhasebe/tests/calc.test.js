import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const t = (type, amount, category, date) => ({ type, amount, category, date });

test('empty ledger', () => {
  assert.equal(computeBalance([]), 0);
  assert.deepEqual(computeMonthlyReport([], '2026-01'), {
    month: '2026-01',
    income: 0,
    expense: 0,
    balance: 0,
    categories: {},
  });
});

test('mixed incomes and expenses', () => {
  assert.equal(
    computeBalance([t('income', 100, 'salary', '2026-01-01'), t('expense', 40.5, 'food', '2026-01-02')]),
    59.5,
  );
});

test('rounding', () => {
  assert.equal(computeBalance([t('income', 0.1, 'a', '2026-01-01'), t('income', 0.2, 'a', '2026-01-01')]), 0.3);
});

test('negative balance and no -0', () => {
  assert.equal(
    computeBalance([t('income', 10, 'a', '2026-01-01'), t('expense', 25.25, 'b', '2026-01-01')]),
    -15.25,
  );
  assert.ok(Object.is(computeBalance([t('income', 5, 'a', '2026-01-01'), t('expense', 5, 'a', '2026-01-01')]), 0));
});

test('month isolation', () => {
  const txs = [
    t('income', 100, 'a', '2026-02-01'),
    t('expense', 10, 'food', '2026-02-28'),
    t('expense', 1, 'food', '2026-01-31'),
    t('expense', 2, 'food', '2026-03-01'),
    t('expense', 4, 'food', '2025-02-10'),
  ];
  assert.deepEqual(computeMonthlyReport(txs, '2026-02'), {
    month: '2026-02',
    income: 100,
    expense: 10,
    balance: 90,
    categories: { food: 10 },
  });
});

test('categories are case-sensitive and exclude income-only', () => {
  const txs = [
    t('expense', 1.1, 'Food', '2026-01-01'),
    t('expense', 2.2, 'food', '2026-01-02'),
    t('expense', 0.2, 'Food', '2026-01-03'),
    t('income', 50, 'salary', '2026-01-04'),
  ];
  const r = computeMonthlyReport(txs, '2026-01');
  assert.deepEqual(r.categories, { Food: 1.3, food: 2.2 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
});
