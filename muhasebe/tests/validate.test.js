import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 12.5, category: 'Food', date: '2025-01-05' };
const err = (patch) => validateTransaction({ ...base, ...patch });
const DATE = 'date must be a valid date in YYYY-MM-DD format';

test('valid income and expense accepted unchanged, extras dropped', () => {
  for (const type of ['income', 'expense']) {
    const r = validateTransaction({ ...base, type, extra: 1 });
    assert.deepEqual(r, { ok: true, value: { ...base, type, note: '' } });
  }
});

test('non-object bodies rejected', () => {
  for (const b of [null, [], 'x', 5, undefined]) {
    assert.deepEqual(validateTransaction(b), { ok: false, error: 'request body must be a JSON object' });
  }
});

test('note: missing becomes empty, string kept, non-string rejected', () => {
  assert.equal(err({}).value.note, '');
  assert.equal(err({ note: 'hi' }).value.note, 'hi');
  assert.equal(err({ note: 5 }).error, 'note must be a string');
  assert.equal(err({ note: null }).error, 'note must be a string');
});

test('amount must be > 0', () => {
  for (const a of [0, -5]) assert.equal(err({ amount: a }).error, 'amount must be greater than 0');
});

test('amount must be a number', () => {
  for (const a of ['12.50', null, undefined, NaN, Infinity]) {
    assert.equal(err({ amount: a }).error, 'amount must be a number');
  }
});

test('amount decimals', () => {
  for (const a of [1.001, 0.005]) assert.equal(err({ amount: a }).error, 'amount must have at most 2 decimals');
  for (const a of [19.99, 0.1]) assert.equal(err({ amount: a }).ok, true);
});

test('type validation', () => {
  const m = 'type must be "income" or "expense"';
  assert.equal(err({ type: 'transfer' }).error, m);
  assert.equal(err({ type: undefined }).error, m);
});

test('category validation, stored untrimmed', () => {
  for (const c of ['', '   ', 5, undefined]) assert.equal(err({ category: c }).error, 'category must not be empty');
  assert.equal(err({ category: ' Food ' }).value.category, ' Food ');
});

test('date validation', () => {
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', 20250105, undefined]) {
    assert.equal(err({ date: d }).error, DATE);
  }
  assert.equal(err({ date: '2024-02-29' }).ok, true);
});
