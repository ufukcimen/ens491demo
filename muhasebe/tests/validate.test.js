import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 12.5, category: 'Food', date: '2025-01-05' };
const run = (o) => validateTransaction({ ...base, ...o });
const bad = (o, msg) => assert.deepEqual(run(o), { ok: false, error: msg });

test('valid income and expense are accepted unchanged', () => {
  assert.deepEqual(validateTransaction(base), { ok: true, value: { ...base, note: '' } });
  const inc = { ...base, type: 'income', note: 'salary' };
  assert.deepEqual(validateTransaction(inc), { ok: true, value: inc });
});

test('non-object input rejected', () => {
  for (const v of [null, undefined, [], 'x', 5]) {
    assert.deepEqual(validateTransaction(v), {
      ok: false,
      error: 'request body must be a JSON object',
    });
  }
});

test('type rule', () => {
  const m = 'type must be "income" or "expense"';
  bad({ type: 'transfer' }, m);
  bad({ type: undefined }, m);
  assert.equal(run({ type: 'income' }).ok, true);
});

test('amount must be a number', () => {
  const m = 'amount must be a number';
  bad({ amount: '12.50' }, m);
  bad({ amount: null }, m);
  bad({ amount: undefined }, m);
  bad({ amount: NaN }, m);
  bad({ amount: Infinity }, m);
});

test('amount must be positive', () => {
  bad({ amount: 0 }, 'amount must be greater than 0');
  bad({ amount: -5 }, 'amount must be greater than 0');
  assert.equal(run({ amount: 1 }).ok, true);
});

test('amount decimals', () => {
  const m = 'amount must have at most 2 decimals';
  bad({ amount: 1.001 }, m);
  bad({ amount: 0.005 }, m);
  assert.equal(run({ amount: 19.99 }).ok, true);
  assert.equal(run({ amount: 0.1 }).ok, true);
});

test('category rule keeps value untrimmed', () => {
  const m = 'category must not be empty';
  bad({ category: '' }, m);
  bad({ category: '   ' }, m);
  bad({ category: 5 }, m);
  assert.equal(run({ category: ' Food ' }).value.category, ' Food ');
});

test('date rule', () => {
  const m = 'date must be a valid date in YYYY-MM-DD format';
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', undefined, 20250105]) {
    bad({ date: d }, m);
  }
  bad({ date: '2025-02-29' }, m);
  assert.equal(run({ date: '2024-02-29' }).ok, true);
});

test('note rule', () => {
  bad({ note: 5 }, 'note must be a string');
  assert.equal(run({ note: 'hi' }).value.note, 'hi');
  assert.equal(run({}).value.note, '');
});

test('extra fields ignored', () => {
  const r = run({ extra: 1 });
  assert.deepEqual(Object.keys(r.value), ['type', 'amount', 'category', 'date', 'note']);
});

test('checks run in order', () => {
  assert.equal(validateTransaction({}).error, 'type must be "income" or "expense"');
  assert.equal(validateTransaction({ type: 'income' }).error, 'amount must be a number');
});
