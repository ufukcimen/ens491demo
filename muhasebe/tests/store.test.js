import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (n) => ({ type: 'expense', amount: n, category: 'food', date: '2026-01-01', note: `n${n}` });

test('loading a missing file gives an empty ledger and creates no file', async () => {
  const file = await makeTempDataFile();
  const store = createStore(file);
  await store.load();
  assert.deepEqual(store.all(), []);
  await assert.rejects(fs.access(file));
});

test('add writes the file, creating the parent directory', async () => {
  const file = path.join(path.dirname(await makeTempDataFile()), 'a', 'b', 'ledger.json');
  const store = createStore(file);
  await store.load();
  const stored = await store.add(tx(5));
  assert.match(stored.id, /^[0-9a-f-]{36}$/);
  const data = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(data, { transactions: [stored] });
});

test('a second store loads identical transactions in order', async () => {
  const file = await makeTempDataFile();
  const a = createStore(file);
  await a.load();
  await a.add(tx(1));
  await a.add(tx(2));
  await a.add(tx(3));
  const b = createStore(file);
  await b.load();
  assert.deepEqual(b.all(), a.all());
  assert.deepEqual(b.all().map((t) => t.amount), [1, 2, 3]);
});

test('a corrupt file makes load() and createApp() reject, file unchanged', async () => {
  const file = await makeTempDataFile();
  await fs.writeFile(file, '{not json', 'utf8');
  await assert.rejects(createStore(file).load(), (e) => e.message.includes(file));
  await assert.rejects(createApp({ dataFile: file }), (e) => e.message.includes(file));
  assert.equal(await fs.readFile(file, 'utf8'), '{not json');
  await fs.writeFile(file, '{"foo":1}', 'utf8');
  await assert.rejects(createStore(file).load(), (e) => e.message.includes(file));
});

test('createApp with a store-backed context still starts', async () => {
  const t = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    const res = await fetch(`${t.baseUrl}/__missing__`);
    assert.equal(res.status, 404);
  } finally {
    await t.close();
  }
});
