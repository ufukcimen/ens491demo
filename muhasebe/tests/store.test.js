import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile, startTestServer } from './helpers.js';

const sample = (n) => ({ type: 'expense', amount: n, category: 'food', date: '2026-01-02', note: 'n' + n });

test('loading a missing file gives an empty ledger and creates no file', async () => {
  const file = await makeTempDataFile();
  const store = createStore(file);
  await store.load();
  assert.deepEqual(store.all(), []);
  await assert.rejects(fs.access(file));
});

test('add writes the file, creating a missing parent directory', async () => {
  const file = path.join(path.dirname(await makeTempDataFile()), 'a', 'b', 'ledger.json');
  const store = createStore(file);
  await store.load();
  const tx = await store.add(sample(5));
  assert.match(tx.id, /^[0-9a-f-]{36}$/);
  const onDisk = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(onDisk, { transactions: [tx] });
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['ledger.json']);
});

test('a second store loads identical transactions in order (restart)', async () => {
  const file = await makeTempDataFile();
  const a = createStore(file);
  await a.load();
  await a.add(sample(1));
  await a.add(sample(2));
  await a.add(sample(3));
  const b = createStore(file);
  await b.load();
  assert.deepEqual(b.all(), a.all());
  assert.deepEqual(b.all().map((t) => t.amount), [1, 2, 3]);
});

test('all() returns a copy', async () => {
  const store = createStore(await makeTempDataFile());
  await store.load();
  store.all().push({});
  assert.equal(store.all().length, 0);
});

test('a failed write rolls back the in-memory append', async () => {
  const file = await makeTempDataFile();
  await fs.mkdir(file, { recursive: true }); // a directory where the file should be: rename fails
  const store = createStore(file);
  await assert.rejects(store.add(sample(1)));
  assert.deepEqual(store.all(), []);
});

test('corrupt or malformed files make load() and createApp() reject without changes', async () => {
  for (const content of ['{not json', '{"foo": 1}', '[]']) {
    const file = await makeTempDataFile();
    await fs.writeFile(file, content);
    await assert.rejects(createStore(file).load(), (err) => err.message.includes(file));
    await assert.rejects(createApp({ dataFile: file }), (err) => err.message.includes(file));
    assert.equal(await fs.readFile(file, 'utf8'), content);
  }
});

test('createApp with a store-backed context still starts', async () => {
  const file = await makeTempDataFile();
  const app = await startTestServer({ dataFile: file });
  try {
    const res = await fetch(app.baseUrl + '/__missing__');
    assert.equal(res.status, 404);
  } finally {
    await app.close();
  }
});
