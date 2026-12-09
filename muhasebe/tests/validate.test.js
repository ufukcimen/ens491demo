import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 10, category: 'Food', date: '2025-01-05' };
const run = (patch) => validateTransaction({ ...base, ...patch });
const TYPE_ERR = 'type must be "income" or "expense"';
const DATE_ERR = 'date must be a valid date in YYYY-MM-DD format';

test('valid income and expense are accepted unchanged', () => {
  for (const type of ['income', 'expense']) {
    const r = validateTransaction({ ...base, type, note: 'hi' });
    assert.deepEqual(r, { ok: true, value: { ...base, type, note: 'hi' } });
  }
});

test('non-object body is rejected', () => {
  for (const v of [null, undefined, [], 'x', 5]) {
    assert.deepEqual(validateTransaction(v), { ok: false, error: 'request body must be a JSON object' });
  }
});

test('type rule', () => {
  assert.equal(run({ type: 'transfer' }).error, TYPE_ERR);
  assert.equal(run({ type: undefined }).error, TYPE_ERR);
  assert.equal(run({ type: 'Income' }).error, TYPE_ERR);
});

test('amount must be a number', () => {
  for (const amount of ['12.50', null, undefined, NaN, Infinity]) {
    assert.equal(run({ amount }).error, 'amount must be a number');
  }
});

test('amount must be positive', () => {
  assert.equal(run({ amount: 0 }).error, 'amount must be greater than 0');
  assert.equal(run({ amount: -5 }).error, 'amount must be greater than 0');
  assert.equal(run({ amount: 0.01 }).ok, true);
});

test('amount decimals', () => {
  assert.equal(run({ amount: 1.001 }).error, 'amount must have at most 2 decimals');
  assert.equal(run({ amount: 0.005 }).error, 'amount must have at most 2 decimals');
  assert.equal(run({ amount: 19.99 }).ok, true);
  assert.equal(run({ amount: 0.1 }).ok, true);
});

test('category rule and no trimming', () => {
  assert.equal(run({ category: '' }).error, 'category must not be empty');
  assert.equal(run({ category: '   ' }).error, 'category must not be empty');
  assert.equal(run({ category: 5 }).error, 'category must not be empty');
  assert.equal(run({ category: undefined }).error, 'category must not be empty');
  assert.equal(run({ category: ' Food ' }).value.category, ' Food ');
});

test('date rule', () => {
  for (const date of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', 20250105, undefined]) {
    assert.equal(run({ date }).error, DATE_ERR);
  }
  assert.equal(run({ date: '2024-02-29' }).ok, true);
  assert.equal(run({ date: '2025-02-29' }).error, DATE_ERR);
});

test('note rule', () => {
  assert.equal(validateTransaction(base).value.note, '');
  assert.equal(run({ note: 'x' }).value.note, 'x');
  assert.equal(run({ note: 5 }).error, 'note must be a string');
  assert.equal(run({ note: null }).error, 'note must be a string');
});

test('extra fields are ignored; checks run in order', () => {
  assert.deepEqual(Object.keys(run({ extra: 1 }).value), ['type', 'amount', 'category', 'date', 'note']);
  assert.equal(validateTransaction({}).error, TYPE_ERR);
});
