import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, makeTempDir } from './helpers.js';

const post = (s, body) => fetch(s.baseUrl + '/api/transactions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const base = { type: 'expense', amount: 12.5, category: 'Market', date: '2025-03-04' };

test('POST returns 201 with generated id and note ""', async () => {
  const s = await startServer({ dataFile: path.join(makeTempDir(), 'l.json') });
  try {
    const r = await post(s, { ...base, id: 'client' });
    assert.equal(r.status, 201);
    const t = await r.json();
    assert.equal(typeof t.id, 'string');
    assert.notEqual(t.id, 'client');
    assert.deepEqual({ ...t, id: undefined }, { ...base, id: undefined, note: '' });
  } finally { await s.close(); }
});

test('POST keeps note; null note becomes ""', async () => {
  const s = await startServer({ dataFile: path.join(makeTempDir(), 'l.json') });
  try {
    assert.equal((await (await post(s, { ...base, note: 'hi' })).json()).note, 'hi');
    assert.equal((await (await post(s, { ...base, note: null })).json()).note, '');
  } finally { await s.close(); }
});

test('GET lists in order, persists across restart and file after each POST', async () => {
  const file = path.join(makeTempDir(), 'data', 'l.json');
  let s = await startServer({ dataFile: file });
  const created = [];
  try {
    for (let i = 1; i <= 3; i++) {
      created.push(await (await post(s, { ...base, amount: i })).json());
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).transactions, created);
    }
    const r = await fetch(s.baseUrl + '/api/transactions');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), created);
  } finally { await s.close(); }
  s = await startServer({ dataFile: file });
  try {
    assert.deepEqual(await (await fetch(s.baseUrl + '/api/transactions')).json(), created);
  } finally { await s.close(); }
});
