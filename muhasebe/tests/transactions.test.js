import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const post = (app, body, raw) =>
  fetch(app.baseUrl + '/api/transactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw ?? JSON.stringify(body),
  });
const list = async (app) => (await fetch(app.baseUrl + '/api/transactions')).json();
const withoutId = ({ id, ...rest }) => rest;

const valid = { type: 'income', amount: 100.5, category: 'salary', date: '2024-02-29', note: 'feb' };

test('valid POST with and without note returns 201', async () => {
  const app = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    let res = await post(app, valid);
    assert.equal(res.status, 201);
    const a = await res.json();
    assert.equal(typeof a.id, 'string');
    assert.deepEqual(withoutId(a), valid);

    const { note, ...noNote } = valid;
    res = await post(app, noNote);
    assert.equal(res.status, 201);
    const b = await res.json();
    assert.equal(b.note, '');
    assert.deepEqual(withoutId(b), { ...noNote, note: '' });
    assert.notEqual(a.id, b.id);
  } finally {
    await app.close();
  }
});

test('GET lists in insertion order', async () => {
  const app = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    assert.deepEqual(await list(app), []);
    const ids = [];
    for (const category of ['a', 'b', 'c']) {
      ids.push((await (await post(app, { ...valid, category })).json()).id);
    }
    const res = await fetch(app.baseUrl + '/api/transactions');
    assert.equal(res.status, 200);
    const got = await res.json();
    assert.deepEqual(got.map((t) => t.id), ids);
    assert.deepEqual(got.map((t) => t.category), ['a', 'b', 'c']);
  } finally {
    await app.close();
  }
});

const invalid = [
  ['amount 0', { ...valid, amount: 0 }, /greater than 0/],
  ['negative amount', { ...valid, amount: -5 }, /greater than 0/],
  ['string amount', { ...valid, amount: '10' }, /must be a number/],
  ['3 decimals', { ...valid, amount: 1.234 }, /at most 2 decimals/],
  ['wrong type', { ...valid, type: 'transfer' }, /type must be/],
  ['empty category', { ...valid, category: '' }, /category must not be empty/],
  ['invalid date', { ...valid, date: '2024-02-30' }, /valid date/],
];

test('invalid input returns 400 with message and leaves state unchanged', async () => {
  const dataFile = await makeTempDataFile();
  const app = await startTestServer({ dataFile });
  try {
    await post(app, valid);
    const before = await list(app);
    const fileBefore = await fs.readFile(dataFile, 'utf8');
    const cases = [...invalid, ['invalid JSON', null, /valid JSON/]];
    for (const [name, body, re] of cases) {
      const res = body === null ? await post(app, null, '{bad') : await post(app, body);
      assert.equal(res.status, 400, name);
      const json = await res.json();
      assert.deepEqual(Object.keys(json), ['error'], name);
      assert.match(json.error, re, name);
    }
    assert.deepEqual(await list(app), before);
    assert.equal(await fs.readFile(dataFile, 'utf8'), fileBefore);
  } finally {
    await app.close();
  }
});

test('transactions persist across server restart', async () => {
  const dataFile = await makeTempDataFile();
  const app = await startTestServer({ dataFile });
  let before;
  try {
    await post(app, valid);
    await post(app, { ...valid, type: 'expense', amount: 3 });
    before = await list(app);
  } finally {
    await app.close();
  }
  const app2 = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await list(app2), before);
    assert.equal(before.length, 2);
  } finally {
    await app2.close();
  }
});
