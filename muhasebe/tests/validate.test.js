import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 10, category: 'Food', date: '2025-01-05' };
const run = (patch) => validateTransaction({ ...base, ...patch });

test('rule 1: input must be an object', () => {
  for (const bad of [null, [], 'x', 5, undefined]) {
    assert.deepEqual(validateTransaction(bad), { ok: false, error: 'request body must be a JSON object' });
  }
  assert.equal(validateTransaction(base).ok, true);
});

test('rule 2: type', () => {
  const msg = 'type must be "income" or "expense"';
  assert.deepEqual(run({ type: 'transfer' }), { ok: false, error: msg });
  assert.deepEqual(run({ type: undefined }), { ok: false, error: msg });
  assert.equal(run({ type: 'income' }).value.type, 'income');
});

test('rule 3: amount must be a number', () => {
  for (const a of ['12.50', null, undefined, NaN, Infinity]) {
    assert.deepEqual(run({ amount: a }), { ok: false, error: 'amount must be a number' });
  }
  assert.equal(run({ amount: 12.5 }).ok, true);
});

test('rule 4: amount > 0', () => {
  for (const a of [0, -5]) {
    assert.deepEqual(run({ amount: a }), { ok: false, error: 'amount must be greater than 0' });
  }
  assert.equal(run({ amount: 1 }).ok, true);
});

test('rule 5: at most 2 decimals', () => {
  for (const a of [1.001, 0.005]) {
    assert.deepEqual(run({ amount: a }), { ok: false, error: 'amount must have at most 2 decimals' });
  }
  assert.equal(run({ amount: 19.99 }).ok, true);
  assert.equal(run({ amount: 0.1 }).ok, true);
});

test('rule 6: category', () => {
  for (const c of ['', '   ', 5, undefined]) {
    assert.deepEqual(run({ category: c }), { ok: false, error: 'category must not be empty' });
  }
  assert.equal(run({ category: ' Food ' }).value.category, ' Food ');
});

test('rule 7: date', () => {
  const msg = 'date must be a valid date in YYYY-MM-DD format';
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', 20250105, undefined]) {
    assert.deepEqual(run({ date: d }), { ok: false, error: msg });
  }
  assert.equal(run({ date: '2024-02-29' }).ok, true);
});

test('rule 8: note', () => {
  assert.deepEqual(run({ note: 5 }), { ok: false, error: 'note must be a string' });
  assert.equal(run({}).value.note, '');
  assert.equal(run({ note: 'hi' }).value.note, 'hi');
});

test('valid result keeps values and ignores extra fields', () => {
  const r = validateTransaction({ ...base, type: 'income', note: 'n', extra: 1 });
  assert.deepEqual(r, {
    ok: true,
    value: { type: 'income', amount: 10, category: 'Food', date: '2025-01-05', note: 'n' },
  });
});

test('checks run in order', () => {
  assert.equal(validateTransaction({}).error, 'type must be "income" or "expense"');
});
