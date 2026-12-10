import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startServer, tempDataFile } from './helpers.js';

const post = (s, body) =>
  fetch(s.baseUrl + '/api/transactions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const sample = { type: 'expense', amount: 12.5, category: ' Food ', date: '2024-01-02', note: 'lunch' };

test('POST returns 201 with all fields and an id', async () => {
  const s = await startServer();
  try {
    const res = await post(s, sample);
    assert.equal(res.status, 201);
    const tx = await res.json();
    assert.equal(typeof tx.id, 'string');
    assert.ok(tx.id.length > 0);
    delete tx.id;
    assert.deepEqual(tx, { ...sample, category: 'Food' });
  } finally {
    await s.stop();
  }
});

test('missing note is stored as empty string', async () => {
  const s = await startServer();
  try {
    const body = { ...sample };
    delete body.note;
    const res = await post(s, body);
    assert.equal(res.status, 201);
    assert.equal((await res.json()).note, '');
  } finally {
    await s.stop();
  }
});

test('invalid JSON responds 400', async () => {
  const s = await startServer();
  try {
    const res = await fetch(s.baseUrl + '/api/transactions', { method: 'POST', body: '{nope' });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
  } finally {
    await s.stop();
  }
});

test('GET lists transactions in insertion order', async () => {
  const s = await startServer();
  try {
    const a = await (await post(s, { ...sample, category: 'A' })).json();
    const b = await (await post(s, { ...sample, category: 'B' })).json();
    const c = await (await post(s, { ...sample, category: 'C' })).json();
    const res = await fetch(s.baseUrl + '/api/transactions');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), [a, b, c]);
  } finally {
    await s.stop();
  }
});

test('transactions survive a restart and are written to the data file', async () => {
  const dataFile = tempDataFile();
  try {
    const s1 = await startServer({ dataFile });
    await post(s1, sample);
    await post(s1, { ...sample, type: 'income', category: 'Salary' });
    const before = await (await fetch(s1.baseUrl + '/api/transactions')).json();
    const onDisk = JSON.parse(await fs.readFile(dataFile, 'utf8'));
    assert.deepEqual(onDisk, { transactions: before });
    await s1.stop();

    const s2 = await startServer({ dataFile });
    try {
      const after = await (await fetch(s2.baseUrl + '/api/transactions')).json();
      assert.equal(after.length, 2);
      assert.deepEqual(after, before);
    } finally {
      await s2.stop();
    }
  } finally {
    await fs.rm(dataFile, { force: true });
  }
});

test('invalid input is rejected with 400 and nothing changes', async () => {
  const s = await startServer();
  try {
    await post(s, sample);
    const listBefore = await (await fetch(s.baseUrl + '/api/transactions')).json();
    const fileBefore = await fs.readFile(s.dataFile, 'utf8');
    const cases = [
      { amount: 0 },
      { amount: -5 },
      { amount: '12.50' },
      { amount: 1.234 },
      { type: 'transfer' },
      { category: '   ' },
      { date: '2025-02-30' },
      { date: '2025/01/01' },
    ];
    for (const patch of cases) {
      const res = await post(s, { ...sample, ...patch });
      assert.equal(res.status, 400, JSON.stringify(patch));
      const { error } = await res.json();
      assert.equal(typeof error, 'string');
      assert.ok(error.length > 0);
    }
    assert.deepEqual(await (await fetch(s.baseUrl + '/api/transactions')).json(), listBefore);
    assert.equal(await fs.readFile(s.dataFile, 'utf8'), fileBefore);
  } finally {
    await s.stop();
  }
});

test('non-existent data file gives an empty list and is created on first add', async () => {
  const s = await startServer();
  try {
    await assert.rejects(fs.access(s.dataFile));
    const res = await fetch(s.baseUrl + '/api/transactions');
    assert.deepEqual(await res.json(), []);
    await assert.rejects(fs.access(s.dataFile));
    await post(s, sample);
    const onDisk = JSON.parse(await fs.readFile(s.dataFile, 'utf8'));
    assert.equal(onDisk.transactions.length, 1);
  } finally {
    await s.stop();
  }
});
