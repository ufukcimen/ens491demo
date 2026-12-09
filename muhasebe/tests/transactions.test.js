import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

const valid = { type: 'expense', amount: 12.5, category: 'food', date: '2026-03-01' };

async function post(baseUrl, body, raw = false) {
  const res = await fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function list(baseUrl) {
  const res = await fetch(`${baseUrl}/api/transactions`);
  assert.equal(res.status, 200);
  return res.json();
}

test('valid POST with and without note returns 201', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const a = await post(baseUrl, valid);
    assert.equal(a.status, 201);
    assert.equal(typeof a.body.id, 'string');
    assert.deepEqual({ ...a.body, id: undefined }, { ...valid, note: '', id: undefined });
    const b = await post(baseUrl, { ...valid, note: 'lunch' });
    assert.equal(b.status, 201);
    assert.equal(b.body.note, 'lunch');
    assert.notEqual(a.body.id, b.body.id);
  } finally {
    await close();
  }
});

test('GET lists transactions in insertion order', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await list(baseUrl), []);
    const stored = [];
    for (const amount of [3, 1, 2]) stored.push((await post(baseUrl, { ...valid, amount })).body);
    assert.deepEqual(await list(baseUrl), stored);
  } finally {
    await close();
  }
});

test('invalid input returns 400 with message and changes nothing', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const first = (await post(baseUrl, valid)).body;
    const before = await fs.readFile(dataFile, 'utf8');
    const cases = [
      [{ ...valid, amount: 0 }, 'amount must be greater than 0'],
      [{ ...valid, amount: -5 }, 'amount must be greater than 0'],
      [{ ...valid, amount: '10' }, 'amount must be a number'],
      [{ ...valid, amount: 1.234 }, 'amount must have at most 2 decimals'],
      [{ ...valid, type: 'refund' }, 'type must be "income" or "expense"'],
      [{ ...valid, category: '' }, 'category must not be empty'],
      [{ ...valid, date: '2026-02-30' }, 'date must be a valid date in YYYY-MM-DD format'],
    ];
    for (const [body, error] of cases) {
      const r = await post(baseUrl, body);
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error });
    }
    const r = await post(baseUrl, '{not json', true);
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { error: 'request body must be valid JSON' });
    assert.deepEqual(await list(baseUrl), [first]);
    assert.equal(await fs.readFile(dataFile, 'utf8'), before);
  } finally {
    await close();
  }
});

test('transactions persist across server restart', async () => {
  const dataFile = await makeTempDataFile();
  const s1 = await startTestServer({ dataFile });
  let before;
  try {
    await post(s1.baseUrl, valid);
    await post(s1.baseUrl, { ...valid, type: 'income', note: 'x' });
    before = await list(s1.baseUrl);
  } finally {
    await s1.close();
  }
  const s2 = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await list(s2.baseUrl), before);
  } finally {
    await s2.close();
  }
});
