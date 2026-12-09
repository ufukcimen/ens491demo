import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile, startTestServer } from './helpers.js';

const sample = (n) => ({ type: 'expense', amount: n, category: 'food', date: '2026-01-01', note: 'n' + n });

test('missing file gives empty ledger and creates no file', async () => {
  const file = await makeTempDataFile();
  const store = createStore(file);
  await store.load();
  assert.deepEqual(store.all(), []);
  await assert.rejects(fs.access(file));
});

test('add writes the file, creating missing parent directories', async () => {
  const file = path.join(path.dirname(await makeTempDataFile()), 'a', 'b', 'ledger.json');
  const store = createStore(file);
  await store.load();
  const stored = await store.add(sample(5));
  assert.match(stored.id, /^[0-9a-f-]{36}$/);
  const onDisk = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(onDisk, { transactions: [stored] });
  assert.equal((await fs.readdir(path.dirname(file))).length, 1);
});

test('a second store returns the same transactions in order', async () => {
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
  await store.add(sample(1));
  store.all().pop();
  assert.equal(store.all().length, 1);
});

test('corrupt file makes load() and createApp() reject, file unchanged', async () => {
  const file = await makeTempDataFile();
  await fs.writeFile(file, '{ not json');
  await assert.rejects(createStore(file).load(), (e) => e instanceof Error && e.message.includes(file));
  await assert.rejects(createApp({ dataFile: file }), (e) => e.message.includes(file));
  assert.equal(await fs.readFile(file, 'utf8'), '{ not json');
});

test('wrong format makes load() throw', async () => {
  const file = await makeTempDataFile();
  await fs.writeFile(file, '{"transactions": 5}');
  await assert.rejects(createStore(file).load(), (e) => e.message.includes(file));
});

test('failed write rolls back the in-memory append', async () => {
  const dir = path.dirname(await makeTempDataFile());
  const file = path.join(dir, 'ledger.json');
  await fs.mkdir(file); // a directory in the way makes rename fail
  const store = createStore(file);
  await assert.rejects(store.add(sample(1)));
  assert.deepEqual(store.all(), []);
});

test('createApp with a store-backed context starts', async () => {
  const file = await makeTempDataFile();
  const { server, close } = await startTestServer({ dataFile: file });
  try {
    assert.deepEqual(server.store.all(), []);
  } finally {
    await close();
  }
});
