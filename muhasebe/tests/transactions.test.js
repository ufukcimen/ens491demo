import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

const valid = { type: 'expense', amount: 12.5, category: 'food', date: '2024-02-29', note: 'lunch' };

async function post(baseUrl, body, raw = false) {
  const res = await fetch(baseUrl + '/api/transactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function list(baseUrl) {
  const res = await fetch(baseUrl + '/api/transactions');
  return { status: res.status, body: await res.json() };
}

function withoutId(t) {
  const { id, ...rest } = t;
  return rest;
}

test('valid POST with and without note returns 201', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const a = await post(baseUrl, valid);
    assert.equal(a.status, 201);
    assert.equal(typeof a.body.id, 'string');
    assert.deepEqual(withoutId(a.body), valid);
    const { note, ...noNote } = valid;
    const b = await post(baseUrl, noNote);
    assert.equal(b.status, 201);
    assert.equal(typeof b.body.id, 'string');
    assert.deepEqual(withoutId(b.body), { ...noNote, note: '' });
    assert.notEqual(a.body.id, b.body.id);
  } finally {
    await close();
  }
});

test('GET lists transactions in insertion order', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    assert.deepEqual((await list(baseUrl)).body, []);
    const ids = [];
    for (const amount of [3, 1, 2]) ids.push((await post(baseUrl, { ...valid, amount })).body.id);
    const res = await list(baseUrl);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.map((t) => t.id), ids);
    assert.deepEqual(res.body.map((t) => t.amount), [3, 1, 2]);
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
  ['invalid date', { ...valid, date: '2023-02-30' }, 'date must be a valid date in YYYY-MM-DD format'],
];

for (const [name, body, error] of invalid) {
  test(`rejects ${name} with 400`, async () => {
    const dataFile = await makeTempDataFile();
    const { baseUrl, close } = await startTestServer({ dataFile });
    try {
      const res = await post(baseUrl, body);
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error });
    } finally {
      await close();
    }
  });
}

test('rejects invalid JSON with 400', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const res = await post(baseUrl, '{not json', true);
    assert.equal(res.status, 400);
    assert.equal(typeof res.body.error, 'string');
    assert.ok(res.body.error.length > 0);
  } finally {
    await close();
  }
});

test('rejected requests leave store and data file unchanged', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    await post(baseUrl, valid);
    await post(baseUrl, { ...valid, amount: 7 });
    const before = (await list(baseUrl)).body;
    const fileBefore = await fs.readFile(dataFile, 'utf8');
    for (const [, body] of invalid) assert.equal((await post(baseUrl, body)).status, 400);
    assert.equal((await post(baseUrl, '{bad', true)).status, 400);
    assert.deepEqual((await list(baseUrl)).body, before);
    assert.equal(await fs.readFile(dataFile, 'utf8'), fileBefore);
  } finally {
    await close();
  }
});

test('transactions persist across server restart', async () => {
  const dataFile = await makeTempDataFile();
  const first = await startTestServer({ dataFile });
  let before;
  try {
    await post(first.baseUrl, valid);
    await post(first.baseUrl, { type: 'income', amount: 100, category: 'salary', date: '2024-03-01' });
    before = (await list(first.baseUrl)).body;
    assert.equal(before.length, 2);
  } finally {
    await first.close();
  }
  const second = await startTestServer({ dataFile });
  try {
    assert.deepEqual((await list(second.baseUrl)).body, before);
  } finally {
    await second.close();
  }
});
