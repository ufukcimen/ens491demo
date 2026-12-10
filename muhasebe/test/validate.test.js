import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const ok = { type: 'income', amount: 10, category: 'salary', date: '2025-02-28' };
const v = (o) => validateTransaction({ ...ok, ...o });

test('valid with and without note', () => {
  assert.equal(validateTransaction(ok), null);
  assert.equal(v({ note: 'hi' }), null);
  assert.equal(v({ amount: 0.29 }), null);
  assert.equal(v({ amount: 12.5 }), null);
});

test('non-object body', () => {
  for (const b of [null, [], 'x', 5, undefined]) {
    assert.equal(validateTransaction(b), 'Request body must be a JSON object');
  }
});

test('type', () => {
  assert.equal(v({ type: 'other' }), 'Type must be income or expense');
  assert.equal(v({ type: undefined }), 'Type must be income or expense');
});

test('amount', () => {
  assert.equal(v({ amount: '12.50' }), 'Amount must be a number');
  assert.equal(v({ amount: null }), 'Amount must be a number');
  assert.equal(v({ amount: NaN }), 'Amount must be a number');
  assert.equal(v({ amount: 0 }), 'Amount must be greater than 0');
  assert.equal(v({ amount: -5 }), 'Amount must be greater than 0');
  assert.equal(v({ amount: 1.005 }), 'Amount must have at most 2 decimals');
});

test('category', () => {
  assert.equal(v({ category: '' }), 'Category must not be empty');
  assert.equal(v({ category: '   ' }), 'Category must not be empty');
  assert.equal(v({ category: 3 }), 'Category must not be empty');
});

test('date', () => {
  const msg = 'Date must be a valid date in YYYY-MM-DD format';
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-01', 'abc', 20250101, undefined]) {
    assert.equal(v({ date: d }), msg);
  }
  assert.equal(v({ date: '2024-02-29' }), null);
});

test('note', () => {
  assert.equal(v({ note: 5 }), 'Note must be text');
});

test('order: first problem wins', () => {
  assert.equal(validateTransaction({ type: 'x', amount: 'y' }), 'Type must be income or expense');
});
