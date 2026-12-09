import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile } from './helpers.js';

const tx = (n) => ({ type: 'expense', amount: n, category: 'food', date: '2026-01-01', note: `n${n}` });
const exists = (f) => fs.access(f).then(() => true, () => false);

test('loading a missing file gives an empty ledger and creates no file', async () => {
  const file = await makeTempDataFile();
  const store = createStore(file);
  await store.load();
  assert.deepEqual(store.all(), []);
  assert.equal(await exists(file), false);
});

test('add writes the file, creating missing parent directories', async () => {
  const base = await makeTempDataFile();
  const file = path.join(path.dirname(base), 'a', 'b', 'ledger.json');
  const store = createStore(file);
  await store.load();
  const stored = await store.add(tx(1));
  assert.ok(stored.id);
  const text = await fs.readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(text), { transactions: [stored] });
  assert.ok(text.includes('\n  "transactions"'));
  assert.deepEqual((await fs.readdir(path.dirname(file))), ['ledger.json']);
});

test('a second store returns the same transactions in order', async () => {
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

test('all() returns a copy', async () => {
  const file = await makeTempDataFile();
  const s = createStore(file);
  await s.load();
  s.all().push({});
  assert.deepEqual(s.all(), []);
});

test('corrupt file makes load() and createApp() reject and is left unchanged', async () => {
  const file = await makeTempDataFile();
  await fs.writeFile(file, '{not json');
  await assert.rejects(createStore(file).load(), (e) => e instanceof Error && e.message.includes(file));
  await assert.rejects(createApp({ dataFile: file }), (e) => e.message.includes(file));
  assert.equal(await fs.readFile(file, 'utf8'), '{not json');
  await fs.writeFile(file, '{"foo": 1}');
  await assert.rejects(createStore(file).load(), (e) => e.message.includes(file));
});

test('failed write rolls back the in-memory append', async () => {
  const base = await makeTempDataFile();
  const blocker = path.join(path.dirname(base), 'blocker');
  await fs.writeFile(blocker, 'x');
  const store = createStore(path.join(blocker, 'ledger.json'));
  await store.load();
  await assert.rejects(store.add(tx(1)));
  assert.deepEqual(store.all(), []);
});

test('createApp with a store-backed context still starts', async () => {
  const file = await makeTempDataFile();
  const server = await createApp({ dataFile: file });
  await new Promise((r) => server.listen(0, r));
  try {
    const res = await fetch(`http://localhost:${server.address().port}/__missing__`);
    assert.equal(res.status, 404);
  } finally {
    await new Promise((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
});
