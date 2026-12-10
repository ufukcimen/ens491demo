import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const good = { type: 'income', amount: 10, category: 'Salary', date: '2025-01-31', note: 'x' };
const bad = (patch, re) => {
  const r = validateTransaction({ ...good, ...patch });
  assert.equal(r.ok, false);
  assert.match(r.error, re);
};

test('valid input returns ok with normalized value', () => {
  const r = validateTransaction({ ...good, category: '  Pay ' });
  assert.deepEqual(r, { ok: true, value: { ...good, category: 'Pay' } });
});

test('note defaults to empty string', () => {
  const { note, ...rest } = good;
  assert.equal(validateTransaction(rest).value.note, '');
});

test('non-string note rejected', () => bad({ note: 5 }, /note/i));

test('body must be an object', () => {
  for (const b of [null, undefined, 5, 'x', []]) {
    assert.equal(validateTransaction(b).ok, false);
  }
});

test('type must be income or expense', () => {
  bad({ type: 'transfer' }, /income.*expense/);
  bad({ type: undefined }, /income.*expense/);
  assert.equal(validateTransaction({ ...good, type: 'expense' }).ok, true);
});

test('amount must be a number', () => {
  bad({ amount: '12.50' }, /must be a number/);
  bad({ amount: null }, /must be a number/);
  bad({ amount: NaN }, /must be a number/);
  bad({ amount: Infinity }, /must be a number/);
});

test('amount must be greater than 0', () => {
  bad({ amount: 0 }, /greater than 0/);
  bad({ amount: -5 }, /greater than 0/);
});

test('amount has at most 2 decimals', () => {
  bad({ amount: 1.234 }, /2 decimals/);
  assert.equal(validateTransaction({ ...good, amount: 12.5 }).ok, true);
  assert.equal(validateTransaction({ ...good, amount: 12.34 }).ok, true);
});

test('category must be non-empty after trimming', () => {
  bad({ category: '' }, /category/i);
  bad({ category: '   ' }, /category/i);
  bad({ category: 5 }, /category/i);
});

test('date must be YYYY-MM-DD and a real day', () => {
  bad({ date: '2025/01/01' }, /date/i);
  bad({ date: '2025-1-1' }, /date/i);
  bad({ date: 20250101 }, /date/i);
  bad({ date: '2025-02-30' }, /date/i);
  bad({ date: '2025-13-01' }, /date/i);
  assert.equal(validateTransaction({ ...good, date: '2024-02-29' }).ok, true);
  bad({ date: '2025-02-29' }, /date/i);
});
