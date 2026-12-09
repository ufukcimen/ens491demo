import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const valid = { type: 'expense', amount: 12.5, category: 'food', date: '2024-02-29', note: 'lunch' };

function post(t, body, raw = false) {
  return fetch(`${t.baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });
}
async function list(t) {
  const res = await fetch(`${t.baseUrl}/api/transactions`);
  assert.equal(res.status, 200);
  return res.json();
}
async function withServer(fn) {
  const dataFile = await makeTempDataFile();
  const t = await startTestServer({ dataFile });
  try {
    await fn(t, dataFile);
  } finally {
    await t.close();
  }
}
function withoutId(tx) {
  const copy = Object.assign({}, tx);
  delete copy.id;
  return copy;
}

test('valid POST with and without note returns 201', () =>
  withServer(async (t) => {
    const res = await post(t, valid);
    assert.equal(res.status, 201);
    const a = await res.json();
    assert.equal(typeof a.id, 'string');
    assert.deepEqual(withoutId(a), valid);

    const noNote = withoutId(valid);
    delete noNote.note;
    const res2 = await post(t, noNote);
    assert.equal(res2.status, 201);
    const b = await res2.json();
    assert.equal(b.note, '');
    assert.deepEqual(withoutId(b), Object.assign({}, noNote, { note: '' }));
    assert.notEqual(a.id, b.id);
  }));

test('GET lists transactions in insertion order', () =>
  withServer(async (t) => {
    assert.deepEqual(await list(t), []);
    const created = [];
    for (const amount of [3, 1, 2]) {
      created.push(await (await post(t, Object.assign({}, valid, { amount }))).json());
    }
    assert.deepEqual(await list(t), created);
  }));

const invalid = [
  ['amount 0', { amount: 0 }, /greater than 0/],
  ['negative amount', { amount: -5 }, /greater than 0/],
  ['string amount', { amount: '10' }, /must be a number/],
  ['3 decimals', { amount: 1.234 }, /at most 2 decimals/],
  ['wrong type', { type: 'transfer' }, /type must be/],
  ['empty category', { category: '' }, /category must not be empty/],
  ['invalid date', { date: '2023-02-29' }, /valid date/],
];

test('invalid input returns 400 and leaves state unchanged', () =>
  withServer(async (t, dataFile) => {
    const first = await (await post(t, valid)).json();
    const before = await fs.readFile(dataFile, 'utf8');
    for (const [name, override, re] of invalid) {
      const res = await post(t, Object.assign({}, valid, override));
      assert.equal(res.status, 400, name);
      const json = await res.json();
      assert.deepEqual(Object.keys(json), ['error'], name);
      assert.match(json.error, re, name);
    }
    const res = await post(t, '{not json', true);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'request body must be valid JSON' });

    assert.deepEqual(await list(t), [first]);
    assert.equal(await fs.readFile(dataFile, 'utf8'), before);
  }));

test('rejected requests do not create the data file', () =>
  withServer(async (t, dataFile) => {
    await post(t, Object.assign({}, valid, { amount: 0 }));
    await assert.rejects(fs.access(dataFile));
  }));

test('transactions persist across server restart', async () => {
  const dataFile = await makeTempDataFile();
  const t1 = await startTestServer({ dataFile });
  let before;
  try {
    await post(t1, valid);
    await post(t1, Object.assign({}, valid, { type: 'income', amount: 100, note: undefined }));
    before = await list(t1);
    assert.equal(before.length, 2);
  } finally {
    await t1.close();
  }
  const t2 = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await list(t2), before);
  } finally {
    await t2.close();
  }
});
