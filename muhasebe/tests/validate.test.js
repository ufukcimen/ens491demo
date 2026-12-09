import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTransaction } from '../src/validate.js';

const base = { type: 'expense', amount: 12.5, category: 'Food', date: '2025-01-05', note: 'lunch' };
const run = (patch) => validateTransaction({ ...base, ...patch });

test('non-object input rejected', () => {
  for (const bad of [null, [], 'x', 5, undefined]) {
    assert.deepEqual(validateTransaction(bad), { ok: false, error: 'request body must be a JSON object' });
  }
  assert.deepEqual(validateTransaction({ ...base }), { ok: true, value: base });
});

test('type rule', () => {
  const e = 'type must be "income" or "expense"';
  assert.deepEqual(run({ type: 'transfer' }), { ok: false, error: e });
  assert.deepEqual(run({ type: undefined }), { ok: false, error: e });
  assert.equal(run({ type: 'income' }).ok, true);
  assert.equal(run({ type: 'expense' }).ok, true);
});

test('amount must be a number', () => {
  for (const a of ['12.50', null, undefined, NaN, Infinity]) {
    assert.deepEqual(run({ amount: a }), { ok: false, error: 'amount must be a number' });
  }
});

test('amount must be positive', () => {
  for (const a of [0, -5]) {
    assert.deepEqual(run({ amount: a }), { ok: false, error: 'amount must be greater than 0' });
  }
});

test('amount decimals', () => {
  const e = { ok: false, error: 'amount must have at most 2 decimals' };
  assert.deepEqual(run({ amount: 1.001 }), e);
  assert.deepEqual(run({ amount: 0.005 }), e);
  assert.equal(run({ amount: 19.99 }).ok, true);
  assert.equal(run({ amount: 0.1 }).ok, true);
});

test('category rule', () => {
  for (const c of ['', '   ', 5, undefined]) {
    assert.deepEqual(run({ category: c }), { ok: false, error: 'category must not be empty' });
  }
  assert.equal(run({ category: '  Food ' }).value.category, '  Food ');
});

test('date rule', () => {
  const e = { ok: false, error: 'date must be a valid date in YYYY-MM-DD format' };
  for (const d of ['2025-02-30', '2025-13-01', '2025-1-5', '05.01.2025', undefined, 20250105]) {
    assert.deepEqual(run({ date: d }), e);
  }
  assert.equal(run({ date: '2024-02-29' }).ok, true);
  assert.equal(run({ date: '2025-02-29' }).ok, false);
});

test('note rule and result shape', () => {
  assert.deepEqual(run({ note: 5 }), { ok: false, error: 'note must be a string' });
  assert.equal(run({ note: 'hi' }).value.note, 'hi');
  const { note, ...noNote } = base;
  assert.deepEqual(validateTransaction({ ...noNote, extra: 1 }), {
    ok: true,
    value: { type: 'expense', amount: 12.5, category: 'Food', date: '2025-01-05', note: '' },
  });
});

test('first failing rule wins', () => {
  assert.equal(validateTransaction({}).error, 'type must be "income" or "expense"');
  assert.equal(run({ amount: -1, category: '' }).error, 'amount must be greater than 0');
});
