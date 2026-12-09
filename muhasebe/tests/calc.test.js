import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalance, computeMonthlyReport } from '../src/calc.js';

const t = (type, amount, category, date) => ({ type, amount, category, date });

test('empty ledger', () => {
  assert.ok(Object.is(computeBalance([]), 0));
  assert.deepEqual(computeMonthlyReport([], '2026-01'), {
    month: '2026-01', income: 0, expense: 0, balance: 0, categories: {},
  });
});

test('mixed and rounding', () => {
  assert.equal(computeBalance([t('income', 0.1, 'a', '2026-01-01'), t('income', 0.2, 'a', '2026-01-02')]), 0.3);
  assert.equal(computeBalance([t('income', 100, 's', '2026-01-01'), t('expense', 40.5, 'f', '2026-01-02')]), 59.5);
});

test('negative balance and no -0', () => {
  assert.equal(computeBalance([t('expense', 5.25, 'f', '2026-01-01')]), -5.25);
  const r = computeMonthlyReport([t('income', 1, 'a', '2026-01-01'), t('expense', 1, 'a', '2026-01-02')], '2026-01');
  assert.ok(Object.is(r.balance, 0));
});

test('month isolation', () => {
  const txs = [
    t('income', 10, 's', '2026-01-31'), t('income', 20, 's', '2026-02-01'),
    t('income', 40, 's', '2025-02-10'), t('expense', 5, 'f', '2026-03-01'),
    t('income', 1, 's', '2026-02-28'), t('expense', 0.3, 'f', '2026-02-15'),
  ];
  assert.deepEqual(computeMonthlyReport(txs, '2026-02'), {
    month: '2026-02', income: 21, expense: 0.3, balance: 20.7, categories: { f: 0.3 },
  });
});

test('categories case-sensitive, income-only excluded, first-occurrence order', () => {
  const r = computeMonthlyReport([
    t('expense', 1.1, 'Food', '2026-04-01'), t('expense', 2, 'food', '2026-04-02'),
    t('expense', 0.2, 'Food', '2026-04-03'), t('income', 50, 'Salary', '2026-04-04'),
  ], '2026-04');
  assert.deepEqual(r.categories, { Food: 1.3, food: 2 });
  assert.deepEqual(Object.keys(r.categories), ['Food', 'food']);
});
