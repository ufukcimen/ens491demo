import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 10, category: 'Food', date: '2025-01-05' };
const bad = (patch, msg) =>
  assert.deepEqual(validateTransaction({ ...base, ...patch }), { ok: false, error: msg });

test('valid expense and income are accepted unchanged', () => {
  assert.deepEqual(validateTransaction(base), { ok: true, value: { ...base, note: '' } });
  const inc = { ...base, type: 'income', note: 'salary' };
  assert.deepEqual(validateTransaction(inc), { ok: true, value: inc });
});

test('non-object input rejected', () => {
  for (const v of [null, undefined, [], 'x', 5]) {
    assert.deepEqual(validateTransaction(v), { ok: false, error: 'request body must be a JSON object' });
  }
});

test('type rule', () => {
  const m = 'type must be "income" or "expense"';
  bad({ type: 'transfer' }, m);
  bad({ type: undefined }, m);
});

test('amount must be a number', () => {
  bad({ amount: '12.50' }, 'amount must be a number');
  bad({ amount: null }, 'amount must be a number');
  bad({ amount: NaN }, 'amount must be a number');
  bad({ amount: undefined }, 'amount must be a number');
});

test('amount must be positive', () => {
  bad({ amount: 0 }, 'amount must be greater than 0');
  bad({ amount: -5 }, 'amount must be greater than 0');
});

test('amount decimals', () => {
  bad({ amount: 1.001 }, 'amount must have at most 2 decimals');
  bad({ amount: 0.005 }, 'amount must have at most 2 decimals');
  assert.equal(validateTransaction({ ...base, amount: 19.99 }).ok, true);
  assert.equal(validateTransaction({ ...base, amount: 0.1 }).ok, true);
});

test('category rule keeps value as typed', () => {
  bad({ category: '' }, 'category must not be empty');
  bad({ category: '   ' }, 'category must not be empty');
  bad({ category: 5 }, 'category must not be empty');
  assert.equal(validateTransaction({ ...base, category: ' Food ' }).value.category, ' Food ');
});

test('date rule', () => {
  const m = 'date must be a valid date in YYYY-MM-DD format';
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', undefined, 20250105, '2025-02-29']) {
    bad({ date: d }, m);
  }
  assert.equal(validateTransaction({ ...base, date: '2024-02-29' }).ok, true);
});

test('note rule and extra fields ignored', () => {
  bad({ note: 5 }, 'note must be a string');
  bad({ note: null }, 'note must be a string');
  const r = validateTransaction({ ...base, note: 'hi', extra: 1 });
  assert.deepEqual(r.value, { ...base, note: 'hi' });
});
