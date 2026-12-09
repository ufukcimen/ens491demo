import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile } from './helpers.js';

const sample = (n) => ({ type: 'expense', amount: n, category: 'food', date: '2026-01-01', note: `n${n}` });

test('loading a missing file gives an empty ledger and creates no file', async () => {
  const file = await makeTempDataFile();
  const store = createStore(file);
  await store.load();
  assert.deepEqual(store.all(), []);
  await assert.rejects(fs.access(file), { code: 'ENOENT' });
});

test('add writes the file, creating missing parent directories', async () => {
  const file = path.join(path.dirname(await makeTempDataFile()), 'a', 'b', 'ledger.json');
  const store = createStore(file);
  await store.load();
  const tx = await store.add(sample(5));
  assert.ok(tx.id);
  const data = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(data, { transactions: [tx] });
  assert.deepEqual(Object.keys(tx), ['id', 'type', 'amount', 'category', 'date', 'note']);
});

test('a second store loads identical transactions in order', async () => {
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

test('a corrupt file makes load() throw and is left unchanged', async () => {
  const file = await makeTempDataFile();
  await fs.writeFile(file, '{not json');
  await assert.rejects(createStore(file).load(), (e) => e instanceof Error && e.message.includes(file));
  assert.equal(await fs.readFile(file, 'utf8'), '{not json');
  await fs.writeFile(file, '{"foo": 1}');
  await assert.rejects(createStore(file).load(), (e) => e.message.includes(file));
});

test('createApp starts with a store-backed context and rejects on a corrupt file', async () => {
  const file = await makeTempDataFile();
  const server = await createApp({ dataFile: file });
  assert.ok(server);
  await fs.writeFile(file, 'garbage');
  await assert.rejects(createApp({ dataFile: file }), (e) => e.message.includes(file));
  assert.equal(await fs.readFile(file, 'utf8'), 'garbage');
});
