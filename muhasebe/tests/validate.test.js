import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 10, category: 'Food', date: '2025-01-05' };
const run = (patch) => validateTransaction({ ...base, ...patch });

test('valid income and expense are accepted unchanged', () => {
  for (const type of ['income', 'expense']) {
    assert.deepEqual(run({ type, note: 'hi' }), {
      ok: true,
      value: { type, amount: 10, category: 'Food', date: '2025-01-05', note: 'hi' },
    });
  }
});

test('non-object input is rejected', () => {
  for (const bad of [null, undefined, 5, 'x', [], [base]]) {
    assert.deepEqual(validateTransaction(bad), { ok: false, error: 'request body must be a JSON object' });
  }
});

test('type rule', () => {
  const msg = 'type must be "income" or "expense"';
  assert.deepEqual(run({ type: 'transfer' }), { ok: false, error: msg });
  assert.deepEqual(run({ type: undefined }), { ok: false, error: msg });
  assert.equal(run({ type: 'income' }).ok, true);
});

test('amount must be a number', () => {
  const msg = 'amount must be a number';
  for (const a of ['12.50', null, undefined, NaN, Infinity]) {
    assert.deepEqual(run({ amount: a }), { ok: false, error: msg });
  }
  assert.equal(run({ amount: 12.5 }).ok, true);
});

test('amount must be greater than 0', () => {
  for (const a of [0, -5]) {
    assert.deepEqual(run({ amount: a }), { ok: false, error: 'amount must be greater than 0' });
  }
  assert.equal(run({ amount: 0.01 }).ok, true);
});

test('amount decimals', () => {
  const msg = 'amount must have at most 2 decimals';
  for (const a of [1.001, 0.005]) assert.deepEqual(run({ amount: a }), { ok: false, error: msg });
  for (const a of [19.99, 0.1, 1.1, 100]) assert.equal(run({ amount: a }).ok, true);
});

test('category rule and stored as typed', () => {
  const msg = 'category must not be empty';
  for (const c of ['', '   ', undefined, 5]) assert.deepEqual(run({ category: c }), { ok: false, error: msg });
  assert.equal(run({ category: '  Food ' }).value.category, '  Food ');
});

test('date rule', () => {
  const msg = 'date must be a valid date in YYYY-MM-DD format';
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', undefined, 20250105]) {
    assert.deepEqual(run({ date: d }), { ok: false, error: msg });
  }
  assert.equal(run({ date: '2024-02-29' }).ok, true);
  assert.equal(run({ date: '2025-02-29' }).ok, false);
});

test('note rule', () => {
  assert.deepEqual(run({ note: 5 }), { ok: false, error: 'note must be a string' });
  assert.deepEqual(run({ note: null }), { ok: false, error: 'note must be a string' });
  assert.equal(run({}).value.note, '');
  assert.equal(run({ note: 'n' }).value.note, 'n');
});

test('extra fields are ignored and checks run in order', () => {
  assert.deepEqual(Object.keys(run({ extra: 1 }).value), ['type', 'amount', 'category', 'date', 'note']);
  assert.equal(validateTransaction({ type: 'x', amount: 'y' }).error, 'type must be "income" or "expense"');
});
