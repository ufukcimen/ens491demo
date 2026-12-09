import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const post = (baseUrl, body, raw = false) =>
  fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });
const list = async (baseUrl) => (await fetch(`${baseUrl}/api/transactions`)).json();
const valid = { type: 'expense', amount: 12.5, category: 'food', date: '2026-01-15' };

test('valid POST with and without note returns 201', async () => {
  const { baseUrl, close } = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    let res = await post(baseUrl, { ...valid, note: 'lunch' });
    assert.equal(res.status, 201);
    let body = await res.json();
    assert.equal(typeof body.id, 'string');
    assert.deepEqual(body, { id: body.id, ...valid, note: 'lunch' });
    res = await post(baseUrl, valid);
    assert.equal(res.status, 201);
    body = await res.json();
    assert.equal(body.note, '');
    assert.deepEqual(Object.keys(body).sort(), ['amount', 'category', 'date', 'id', 'note', 'type']);
  } finally {
    await close();
  }
});

test('GET lists in insertion order', async () => {
  const { baseUrl, close } = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    assert.deepEqual(await list(baseUrl), []);
    const a = await (await post(baseUrl, { ...valid, category: 'a' })).json();
    const b = await (await post(baseUrl, { ...valid, type: 'income', category: 'b' })).json();
    const c = await (await post(baseUrl, { ...valid, category: 'c' })).json();
    const res = await fetch(`${baseUrl}/api/transactions`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), [a, b, c]);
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

test('invalid input returns 400 with message and leaves data unchanged', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    await post(baseUrl, valid);
    const before = await list(baseUrl);
    const fileBefore = await fs.readFile(dataFile, 'utf8');
    for (const [name, body, message] of invalid) {
      const res = await post(baseUrl, body);
      assert.equal(res.status, 400, name);
      assert.deepEqual(await res.json(), { error: message }, name);
    }
    const res = await post(baseUrl, '{not json', true);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'request body must be valid JSON' });
    assert.deepEqual(await list(baseUrl), before);
    assert.equal(await fs.readFile(dataFile, 'utf8'), fileBefore);
  } finally {
    await close();
  }
});

test('transactions survive a server restart', async () => {
  const dataFile = await makeTempDataFile();
  const first = await startTestServer({ dataFile });
  let before;
  try {
    await post(first.baseUrl, valid);
    await post(first.baseUrl, { ...valid, type: 'income', note: 'x' });
    before = await list(first.baseUrl);
  } finally {
    await first.close();
  }
  const second = await startTestServer({ dataFile });
  try {
    assert.equal(before.length, 2);
    assert.deepEqual(await list(second.baseUrl), before);
  } finally {
    await second.close();
  }
});
