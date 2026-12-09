import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const valid = { type: 'expense', amount: 12.5, category: 'food', date: '2024-02-29' };

function post(t, body, raw = false) {
  return fetch(`${t.baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });
}

async function list(t) {
  const res = await fetch(`${t.baseUrl}/api/transactions`);
  assert.equal(res.status, 200);
  return res.json();
}

test('valid POST with and without note returns 201', async () => {
  const t = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    let res = await post(t, valid);
    assert.equal(res.status, 201);
    const a = await res.json();
    assert.equal(typeof a.id, 'string');
    assert.deepEqual({ ...a, id: undefined }, { ...valid, note: '', id: undefined });
    res = await post(t, { ...valid, type: 'income', note: 'salary' });
    assert.equal(res.status, 201);
    const b = await res.json();
    assert.equal(b.note, 'salary');
    assert.equal(b.type, 'income');
    assert.notEqual(a.id, b.id);
  } finally {
    await t.close();
  }
});

test('GET lists in insertion order', async () => {
  const t = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    assert.deepEqual(await list(t), []);
    const added = [];
    for (const category of ['a', 'b', 'c']) {
      added.push(await (await post(t, { ...valid, category })).json());
    }
    assert.deepEqual(await list(t), added);
  } finally {
    await t.close();
  }
});

const invalid = [
  ['amount 0', { ...valid, amount: 0 }, 'amount must be greater than 0'],
  ['negative amount', { ...valid, amount: -5 }, 'amount must be greater than 0'],
  ['string amount', { ...valid, amount: '10' }, 'amount must be a number'],
  ['3 decimals', { ...valid, amount: 1.234 }, 'amount must have at most 2 decimals'],
  ['wrong type', { ...valid, type: 'transfer' }, 'type must be "income" or "expense"'],
  ['empty category', { ...valid, category: '' }, 'category must not be empty'],
  ['invalid date', { ...valid, date: '2023-02-30' }, 'date must be a valid date in YYYY-MM-DD format'],
];

test('invalid input returns 400 and leaves state unchanged', async () => {
  const dataFile = await makeTempDataFile();
  const t = await startTestServer({ dataFile });
  try {
    await post(t, valid);
    const before = await list(t);
    const fileBefore = await fs.readFile(dataFile, 'utf8');
    for (const [name, body, message] of invalid) {
      const res = await post(t, body);
      assert.equal(res.status, 400, name);
      assert.deepEqual(await res.json(), { error: message }, name);
    }
    const res = await post(t, '{not json', true);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'request body must be valid JSON' });
    assert.deepEqual(await list(t), before);
    assert.equal(await fs.readFile(dataFile, 'utf8'), fileBefore);
  } finally {
    await t.close();
  }
});

test('transactions survive a restart on the same data file', async () => {
  const dataFile = await makeTempDataFile();
  const t1 = await startTestServer({ dataFile });
  let before;
  try {
    await post(t1, valid);
    await post(t1, { ...valid, type: 'income', note: 'x' });
    before = await list(t1);
  } finally {
    await t1.close();
  }
  const t2 = await startTestServer({ dataFile });
  try {
    assert.equal(before.length, 2);
    assert.deepEqual(await list(t2), before);
  } finally {
    await t2.close();
  }
});
