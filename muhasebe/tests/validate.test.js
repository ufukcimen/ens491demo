import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 12.5, category: 'Food', date: '2025-01-05', note: 'lunch' };
const run = (patch) => validateTransaction({ ...base, ...patch });

test('valid transaction is accepted and extra fields dropped', () => {
  assert.deepEqual(validateTransaction({ ...base, extra: 1 }), { ok: true, value: base });
  assert.equal(run({ type: 'income' }).ok, true);
});

test('non-object body rejected', () => {
  for (const v of [null, [], 'x', 5, undefined]) {
    assert.deepEqual(validateTransaction(v), { ok: false, error: 'request body must be a JSON object' });
  }
});

test('type rule', () => {
  const e = { ok: false, error: 'type must be "income" or "expense"' };
  assert.deepEqual(run({ type: 'transfer' }), e);
  assert.deepEqual(run({ type: undefined }), e);
});

test('amount must be a number', () => {
  const e = { ok: false, error: 'amount must be a number' };
  for (const a of ['12.50', null, undefined, NaN, Infinity]) assert.deepEqual(run({ amount: a }), e);
});

test('amount must be positive', () => {
  const e = { ok: false, error: 'amount must be greater than 0' };
  assert.deepEqual(run({ amount: 0 }), e);
  assert.deepEqual(run({ amount: -5 }), e);
});

test('amount decimals', () => {
  const e = { ok: false, error: 'amount must have at most 2 decimals' };
  assert.deepEqual(run({ amount: 1.001 }), e);
  assert.deepEqual(run({ amount: 0.005 }), e);
  assert.equal(run({ amount: 19.99 }).ok, true);
  assert.equal(run({ amount: 0.1 }).ok, true);
});

test('category rule and stored as typed', () => {
  const e = { ok: false, error: 'category must not be empty' };
  assert.deepEqual(run({ category: '' }), e);
  assert.deepEqual(run({ category: '   ' }), e);
  assert.deepEqual(run({ category: 5 }), e);
  assert.equal(run({ category: ' Food ' }).value.category, ' Food ');
});

test('date rule', () => {
  const e = { ok: false, error: 'date must be a valid date in YYYY-MM-DD format' };
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', undefined, 20250105]) {
    assert.deepEqual(run({ date: d }), e);
  }
  assert.equal(run({ date: '2024-02-29' }).ok, true);
});

test('note rule', () => {
  assert.deepEqual(run({ note: 5 }), { ok: false, error: 'note must be a string' });
  const { note, ...noNote } = base;
  assert.equal(validateTransaction(noNote).value.note, '');
  assert.equal(run({ note: 'hi' }).value.note, 'hi');
});

test('checks run in order', () => {
  assert.equal(validateTransaction({ type: 'x', amount: 'y' }).error, 'type must be "income" or "expense"');
  assert.equal(validateTransaction({ type: 'income', amount: -1, category: '' }).error, 'amount must be greater than 0');
});
