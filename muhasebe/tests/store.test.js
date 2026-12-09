import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile } from './helpers.js';

const tx = (n) => ({ type: 'expense', amount: n, category: 'food', date: '2026-01-01', note: `n${n}` });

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
  const stored = await store.add(tx(1));
  assert.ok(stored.id);
  const text = await fs.readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(text), { transactions: [stored] });
  assert.ok(text.includes('\n  "transactions"'));
});

test('a second store sees the same transactions in order', async () => {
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

test('a corrupt file makes load() and createApp() throw and is left unchanged', async () => {
  const file = await makeTempDataFile();
  await fs.writeFile(file, '{not json');
  await assert.rejects(createStore(file).load(), (e) => e instanceof Error && e.message.includes(file));
  await assert.rejects(createApp({ dataFile: file }), (e) => e.message.includes(file));
  assert.equal(await fs.readFile(file, 'utf8'), '{not json');
  await fs.writeFile(file, '{"foo":1}');
  await assert.rejects(createStore(file).load(), /unexpected format/);
});

test('createApp with a store-backed context still starts', async () => {
  const file = await makeTempDataFile();
  const server = await createApp({ dataFile: file });
  await new Promise((resolve) => server.listen(0, resolve));
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});
