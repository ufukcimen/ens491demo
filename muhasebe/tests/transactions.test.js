import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

const valid = { type: 'expense', amount: 12.5, category: 'food', date: '2024-02-29', note: 'lunch' };

async function post(baseUrl, body, raw = false) {
  const res = await fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function list(baseUrl) {
  const res = await fetch(`${baseUrl}/api/transactions`);
  assert.equal(res.status, 200);
  return res.json();
}

async function withServer(fn) {
  const dataFile = await makeTempDataFile();
  const s = await startTestServer({ dataFile });
  try {
    await fn(s, dataFile);
  } finally {
    await s.close();
  }
}

test('valid POST with and without note returns 201', async () => {
  await withServer(async ({ baseUrl }) => {
    const a = await post(baseUrl, valid);
    assert.equal(a.status, 201);
    assert.equal(typeof a.body.id, 'string');
    const { id, ...rest } = a.body;
    assert.deepEqual(rest, valid);
    const { note, ...noNote } = valid;
    const b = await post(baseUrl, noNote);
    assert.equal(b.status, 201);
    assert.equal(b.body.note, '');
    assert.notEqual(id, b.body.id);
  });
});

test('GET lists transactions in insertion order', async () => {
  await withServer(async ({ baseUrl }) => {
    assert.deepEqual(await list(baseUrl), []);
    const a = await post(baseUrl, valid);
    const b = await post(baseUrl, { ...valid, type: 'income', amount: 100 });
    const c = await post(baseUrl, { ...valid, amount: 3 });
    assert.deepEqual(await list(baseUrl), [a.body, b.body, c.body]);
  });
});

const invalid = [
  ['amount 0', { ...valid, amount: 0 }, 'amount must be greater than 0'],
  ['negative amount', { ...valid, amount: -5 }, 'amount must be greater than 0'],
  ['string amount', { ...valid, amount: '10' }, 'amount must be a number'],
  ['3 decimals', { ...valid, amount: 1.234 }, 'amount must have at most 2 decimals'],
  ['wrong type', { ...valid, type: 'transfer' }, 'type must be "income" or "expense"'],
  ['empty category', { ...valid, category: '' }, 'category must not be empty'],
  ['invalid date', { ...valid, date: '2024-02-30' }, 'date must be a valid date in YYYY-MM-DD format'],
];

for (const [name, body, error] of invalid) {
  test(`rejects ${name} with 400`, async () => {
    await withServer(async ({ baseUrl }) => {
      const r = await post(baseUrl, body);
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error });
    });
  });
}

test('rejects invalid JSON with 400', async () => {
  await withServer(async ({ baseUrl }) => {
    const r = await post(baseUrl, '{not json', true);
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { error: 'request body must be valid JSON' });
  });
});

test('rejected requests leave store and data file unchanged', async () => {
  await withServer(async ({ baseUrl }, dataFile) => {
    const a = await post(baseUrl, valid);
    const before = await list(baseUrl);
    const fileBefore = await fs.readFile(dataFile, 'utf8');
    for (const [, body] of invalid) assert.equal((await post(baseUrl, body)).status, 400);
    assert.equal((await post(baseUrl, '{bad', true)).status, 400);
    assert.deepEqual(await list(baseUrl), before);
    assert.deepEqual(before, [a.body]);
    assert.equal(await fs.readFile(dataFile, 'utf8'), fileBefore);
  });
});

test('transactions persist across server restart', async () => {
  const dataFile = await makeTempDataFile();
  const s1 = await startTestServer({ dataFile });
  await post(s1.baseUrl, valid);
  await post(s1.baseUrl, { ...valid, type: 'income', amount: 50, note: undefined });
  const before = await list(s1.baseUrl);
  await s1.close();
  const s2 = await startTestServer({ dataFile });
  try {
    assert.equal(before.length, 2);
    assert.deepEqual(await list(s2.baseUrl), before);
  } finally {
    await s2.close();
  }
});
