import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const post = (baseUrl, body, raw = false) =>
  fetch(baseUrl + '/api/transactions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });
const list = async (baseUrl) => (await fetch(baseUrl + '/api/transactions')).json();
const withoutId = (t) => {
  const { id, ...rest } = t;
  return rest;
};

const valid = { type: 'income', amount: 100.5, category: 'Salary', date: '2026-01-15', note: 'jan' };

test('valid POST with and without note returns 201', async () => {
  const { baseUrl, close } = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    let res = await post(baseUrl, valid);
    assert.equal(res.status, 201);
    const a = await res.json();
    assert.ok(a.id);
    assert.deepEqual(withoutId(a), valid);
    const { note, ...noNote } = valid;
    res = await post(baseUrl, noNote);
    assert.equal(res.status, 201);
    const b = await res.json();
    assert.ok(b.id);
    assert.notEqual(a.id, b.id);
    assert.deepEqual(withoutId(b), { ...noNote, note: '' });
  } finally {
    await close();
  }
});

test('GET lists in insertion order', async () => {
  const { baseUrl, close } = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    assert.deepEqual(await list(baseUrl), []);
    const ids = [];
    for (const category of ['A', 'B', 'C']) {
      ids.push((await (await post(baseUrl, { ...valid, category })).json()).id);
    }
    const all = await list(baseUrl);
    assert.deepEqual(all.map((t) => t.id), ids);
    assert.deepEqual(all.map((t) => t.category), ['A', 'B', 'C']);
  } finally {
    await close();
  }
});

const invalid = [
  ['amount 0', { ...valid, amount: 0 }, 'amount must be greater than 0'],
  ['negative amount', { ...valid, amount: -5 }, 'amount must be greater than 0'],
  ['string amount', { ...valid, amount: '10' }, 'amount must be a number'],
  ['3 decimals', { ...valid, amount: 1.234 }, 'amount must have at most 2 decimals'],
  ['wrong type', { ...valid, type: 'transfer' }, 'type must be "income" or "expense"'],
  ['empty category', { ...valid, category: '' }, 'category must not be empty'],
  ['invalid date', { ...valid, date: '2026-02-30' }, 'date must be a valid date in YYYY-MM-DD format'],
];

test('invalid input returns 400 and leaves data unchanged', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    await post(baseUrl, valid);
    await post(baseUrl, { ...valid, category: 'Other' });
    const before = await list(baseUrl);
    const fileBefore = await fs.readFile(dataFile, 'utf8');
    for (const [name, body, message] of invalid) {
      const res = await post(baseUrl, body);
      assert.equal(res.status, 400, name);
      assert.deepEqual(await res.json(), { error: message }, name);
    }
    const bad = await post(baseUrl, '{not json', true);
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'request body must be valid JSON' });
    assert.deepEqual(await list(baseUrl), before);
    assert.equal(await fs.readFile(dataFile, 'utf8'), fileBefore);
  } finally {
    await close();
  }
});

test('transactions persist across server restart', async () => {
  const dataFile = await makeTempDataFile();
  let s = await startTestServer({ dataFile });
  let before;
  try {
    await post(s.baseUrl, valid);
    await post(s.baseUrl, { ...valid, type: 'expense', category: 'Food' });
    before = await list(s.baseUrl);
  } finally {
    await s.close();
  }
  s = await startTestServer({ dataFile });
  try {
    assert.equal(before.length, 2);
    assert.deepEqual(await list(s.baseUrl), before);
  } finally {
    await s.close();
  }
});
