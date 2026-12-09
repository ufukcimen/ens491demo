import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const valid = { type: 'expense', amount: 12.5, category: 'food', date: '2024-02-29' };

async function setup() {
  const dataFile = await makeTempDataFile();
  const t = await startTestServer({ dataFile });
  const post = (body, raw = false) =>
    fetch(`${t.baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw ? body : JSON.stringify(body),
    });
  const list = async () => (await fetch(`${t.baseUrl}/api/transactions`)).json();
  return { dataFile, t, post, list };
}

test('valid POST with and without note returns 201', async () => {
  const { t, post } = await setup();
  try {
    let res = await post({ ...valid, note: 'lunch' });
    assert.equal(res.status, 201);
    let body = await res.json();
    assert.equal(typeof body.id, 'string');
    assert.ok(body.id.length > 0);
    const { id, ...rest } = body;
    assert.deepEqual(rest, { ...valid, note: 'lunch' });
    res = await post({ type: 'income', amount: 100, category: 'salary', date: '2024-01-01' });
    assert.equal(res.status, 201);
    body = await res.json();
    assert.equal(body.note, '');
    assert.equal(body.type, 'income');
    assert.equal(body.amount, 100);
  } finally {
    await t.close();
  }
});

test('GET lists transactions in insertion order', async () => {
  const { t, post, list } = await setup();
  try {
    assert.deepEqual(await list(), []);
    const a = await (await post({ ...valid, category: 'a' })).json();
    const b = await (await post({ ...valid, category: 'b' })).json();
    const c = await (await post({ ...valid, category: 'c' })).json();
    assert.deepEqual(await list(), [a, b, c]);
  } finally {
    await t.close();
  }
});

const invalid = [
  ['amount 0', { ...valid, amount: 0 }, /greater than 0/],
  ['negative amount', { ...valid, amount: -5 }, /greater than 0/],
  ['string amount', { ...valid, amount: '10' }, /must be a number/],
  ['3 decimals', { ...valid, amount: 1.234 }, /at most 2 decimals/],
  ['wrong type', { ...valid, type: 'transfer' }, /income|expense/],
  ['empty category', { ...valid, category: '' }, /category/],
  ['invalid date', { ...valid, date: '2024-02-30' }, /date/],
];

test('invalid input returns 400 with error and leaves data unchanged', async () => {
  const { dataFile, t, post, list } = await setup();
  try {
    await post(valid);
    const before = await list();
    const fileBefore = await fs.readFile(dataFile, 'utf8');
    for (const [name, body, re] of invalid) {
      const res = await post(body);
      assert.equal(res.status, 400, name);
      const json = await res.json();
      assert.match(json.error, re, name);
    }
    const res = await post('{not json', true);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'request body must be valid JSON' });
    assert.deepEqual(await list(), before);
    assert.equal(await fs.readFile(dataFile, 'utf8'), fileBefore);
  } finally {
    await t.close();
  }
});

test('transactions persist across server restart', async () => {
  const { dataFile, t, post, list } = await setup();
  let before;
  try {
    await post({ ...valid, note: 'x' });
    await post({ ...valid, type: 'income' });
    before = await list();
  } finally {
    await t.close();
  }
  const t2 = await startTestServer({ dataFile });
  try {
    const after = await (await fetch(`${t2.baseUrl}/api/transactions`)).json();
    assert.equal(after.length, 2);
    assert.deepEqual(after, before);
  } finally {
    await t2.close();
  }
});
