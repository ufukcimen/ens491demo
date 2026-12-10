import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, tempDataFile } from './helpers.js';

const post = (baseUrl, body) =>
  fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const sample = { type: 'expense', amount: 12.5, category: 'food', date: '2026-01-02', note: 'lunch' };

test('POST returns 201 with stored transaction and id', async () => {
  const s = await startTestServer();
  try {
    const res = await post(s.baseUrl, sample);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(typeof body.id, 'string');
    assert.ok(body.id.length > 0);
    const { id, ...rest } = body;
    assert.deepEqual(rest, sample);
  } finally {
    await s.close();
  }
});

test('missing note becomes empty string', async () => {
  const s = await startTestServer();
  try {
    const noNote = { ...sample };
    delete noNote.note;
    const res = await post(s.baseUrl, noNote);
    assert.equal(res.status, 201);
    assert.equal((await res.json()).note, '');
  } finally {
    await s.close();
  }
});

test('invalid JSON returns 400', async () => {
  const s = await startTestServer();
  try {
    const res = await post(s.baseUrl, '{nope');
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Request body must be valid JSON' });
  } finally {
    await s.close();
  }
});

test('GET returns transactions in insertion order', async () => {
  const s = await startTestServer();
  try {
    const ids = [];
    for (const n of [1, 2, 3]) {
      ids.push((await (await post(s.baseUrl, { ...sample, amount: n })).json()).id);
    }
    const res = await fetch(`${s.baseUrl}/api/transactions`);
    assert.equal(res.status, 200);
    const list = await res.json();
    assert.deepEqual(list.map((t) => t.id), ids);
    assert.deepEqual(list.map((t) => t.amount), [1, 2, 3]);
  } finally {
    await s.close();
  }
});

test('data persists across restart and file contains transactions', async () => {
  const dataFile = tempDataFile();
  const s1 = await startTestServer({ dataFile });
  let before;
  try {
    await post(s1.baseUrl, sample);
    await post(s1.baseUrl, { ...sample, amount: 99 });
    before = await (await fetch(`${s1.baseUrl}/api/transactions`)).json();
  } finally {
    await s1.close();
  }
  const onDisk = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.deepEqual(onDisk.transactions, before);
  assert.equal(fs.existsSync(`${dataFile}.tmp`), false);

  const s2 = await startTestServer({ dataFile });
  try {
    const after = await (await fetch(`${s2.baseUrl}/api/transactions`)).json();
    assert.deepEqual(after, before);
    assert.equal(after.length, 2);
  } finally {
    await s2.close();
  }
});

test('non-existent data file starts empty and is not created until a write', async () => {
  const dataFile = path.join(path.dirname(tempDataFile()), 'sub', 'ledger.json');
  const s = await startTestServer({ dataFile });
  try {
    const res = await fetch(`${s.baseUrl}/api/transactions`);
    assert.deepEqual(await res.json(), []);
    assert.equal(fs.existsSync(dataFile), false);
    await post(s.baseUrl, sample);
    assert.equal(fs.existsSync(dataFile), true);
  } finally {
    await s.close();
  }
});
