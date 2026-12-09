import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempDataFile, startServer } from './helpers.js';

const post = (baseUrl, body, raw = false) =>
  fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });

const sample = { type: 'expense', amount: 12.5, category: 'Market', date: '2025-03-04', note: 'ekmek' };

test('POST stores and returns transaction, persisted to file', async () => {
  const dataFile = tempDataFile();
  const s = await startServer({ dataFile });
  try {
    const res = await post(s.baseUrl, sample);
    assert.equal(res.status, 201);
    const tx = await res.json();
    assert.equal(typeof tx.id, 'string');
    assert.ok(tx.id.length > 0);
    assert.deepEqual({ ...tx, id: undefined }, { ...sample, id: undefined });
    const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.deepEqual(saved.transactions, [tx]);
  } finally {
    await s.close();
  }
});

test('POST without note gives empty note', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const body = { ...sample };
    delete body.note;
    const res = await post(s.baseUrl, body);
    assert.equal(res.status, 201);
    assert.equal((await res.json()).note, '');
  } finally {
    await s.close();
  }
});

test('GET lists in order; empty when file is missing', async () => {
  const dataFile = tempDataFile();
  const s = await startServer({ dataFile });
  try {
    assert.equal(fs.existsSync(dataFile), false);
    let res = await fetch(`${s.baseUrl}/api/transactions`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), []);
    const a = await (await post(s.baseUrl, sample)).json();
    const b = await (await post(s.baseUrl, { ...sample, type: 'income', amount: 100 })).json();
    res = await fetch(`${s.baseUrl}/api/transactions`);
    assert.deepEqual(await res.json(), [a, b]);
  } finally {
    await s.close();
  }
});

test('data survives restart with same file', async () => {
  const dataFile = tempDataFile();
  const s1 = await startServer({ dataFile });
  let before;
  try {
    await post(s1.baseUrl, sample);
    await post(s1.baseUrl, { ...sample, category: 'Maas', type: 'income' });
    before = await (await fetch(`${s1.baseUrl}/api/transactions`)).json();
  } finally {
    await s1.close();
  }
  const s2 = await startServer({ dataFile });
  try {
    const after = await (await fetch(`${s2.baseUrl}/api/transactions`)).json();
    assert.equal(after.length, 2);
    assert.deepEqual(after, before);
  } finally {
    await s2.close();
  }
});

test('invalid JSON body gives 400', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const res = await post(s.baseUrl, '{not json', true);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'request body must be valid JSON' });
  } finally {
    await s.close();
  }
});
