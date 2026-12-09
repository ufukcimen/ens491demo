import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 12.5, category: 'Food', date: '2025-01-05' };
const err = (patch, msg) =>
  assert.deepEqual(validateTransaction({ ...base, ...patch }), { ok: false, error: msg });
const ok = (patch) => {
  const r = validateTransaction({ ...base, ...patch });
  assert.equal(r.ok, true);
  return r.value;
};

test('non-object input rejected', () => {
  for (const v of [null, undefined, [], 'x', 5]) {
    assert.deepEqual(validateTransaction(v), { ok: false, error: 'request body must be a JSON object' });
  }
  assert.equal(validateTransaction(base).ok, true);
});

test('type', () => {
  assert.equal(ok({ type: 'income' }).type, 'income');
  assert.equal(ok({ type: 'expense' }).type, 'expense');
  const msg = 'type must be "income" or "expense"';
  err({ type: 'transfer' }, msg);
  err({ type: undefined }, msg);
});

test('amount must be a number', () => {
  for (const a of ['12.50', null, undefined, NaN, Infinity]) err({ amount: a }, 'amount must be a number');
});

test('amount must be positive', () => {
  err({ amount: 0 }, 'amount must be greater than 0');
  err({ amount: -5 }, 'amount must be greater than 0');
  assert.equal(ok({ amount: 1 }).amount, 1);
});

test('amount decimals', () => {
  err({ amount: 1.001 }, 'amount must have at most 2 decimals');
  err({ amount: 0.005 }, 'amount must have at most 2 decimals');
  assert.equal(ok({ amount: 19.99 }).amount, 19.99);
  assert.equal(ok({ amount: 0.1 }).amount, 0.1);
});

test('category', () => {
  err({ category: '' }, 'category must not be empty');
  err({ category: '   ' }, 'category must not be empty');
  err({ category: 5 }, 'category must not be empty');
  err({ category: undefined }, 'category must not be empty');
  assert.equal(ok({ category: ' Food ' }).category, ' Food ');
});

test('date', () => {
  const msg = 'date must be a valid date in YYYY-MM-DD format';
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', undefined, 20250105]) err({ date: d }, msg);
  assert.equal(ok({ date: '2024-02-29' }).date, '2024-02-29');
  err({ date: '2025-02-29' }, msg);
});

test('note', () => {
  assert.equal(ok({}).note, '');
  assert.equal(ok({ note: 'hello' }).note, 'hello');
  assert.equal(ok({ note: '' }).note, '');
  err({ note: 5 }, 'note must be a string');
  err({ note: null }, 'note must be a string');
});

test('value is returned and extra fields ignored', () => {
  assert.deepEqual(validateTransaction({ ...base, note: 'n', extra: 1 }), {
    ok: true,
    value: { ...base, note: 'n' },
  });
});

test('first failure wins', () => {
  assert.equal(validateTransaction({ type: 'x', amount: 'y' }).error, 'type must be "income" or "expense"');
});
