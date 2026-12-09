import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (n) => ({ type: 'expense', amount: n, category: 'food', date: '2026-01-01', note: `n${n}` });
const exists = (f) => fs.access(f).then(() => true, () => false);

test('missing file loads empty and creates no file', async () => {
  const f = await makeTempDataFile();
  const s = createStore(f);
  await s.load();
  assert.deepEqual(s.all(), []);
  assert.equal(await exists(f), false);
});

test('add writes file, creating missing parent directory', async () => {
  const f = path.join(path.dirname(await makeTempDataFile()), 'a', 'b', 'ledger.json');
  const s = createStore(f);
  await s.load();
  const stored = await s.add(tx(1));
  assert.ok(stored.id);
  const data = JSON.parse(await fs.readFile(f, 'utf8'));
  assert.deepEqual(data, { transactions: [stored] });
  assert.deepEqual(s.all(), [stored]);
});

test('second store sees same transactions in order', async () => {
  const f = await makeTempDataFile();
  const s1 = createStore(f);
  await s1.load();
  for (const n of [1, 2, 3]) await s1.add(tx(n));
  const s2 = createStore(f);
  await s2.load();
  assert.deepEqual(s2.all(), s1.all());
  assert.deepEqual(s2.all().map((t) => t.amount), [1, 2, 3]);
});

test('add rolls back in memory when write fails', async () => {
  const f = await makeTempDataFile();
  await fs.mkdir(f); // a directory sits where the data file should be, so rename fails
  const s = createStore(f);
  await assert.rejects(s.add(tx(1)));
  assert.deepEqual(s.all(), []);
});

test('corrupt file makes load and createApp reject, file unchanged', async () => {
  const f = await makeTempDataFile();
  await fs.mkdir(path.dirname(f), { recursive: true });
  await fs.writeFile(f, '{not json');
  await assert.rejects(createStore(f).load(), (e) => e.message.includes(f));
  await assert.rejects(createApp({ dataFile: f }), (e) => e.message.includes(f));
  assert.equal(await fs.readFile(f, 'utf8'), '{not json');
});

test('wrong format makes load throw', async () => {
  const f = await makeTempDataFile();
  await fs.writeFile(f, '[]');
  await assert.rejects(createStore(f).load(), (e) => e.message.includes(f));
});

test('createApp with store-backed context still starts', async () => {
  const f = await makeTempDataFile();
  const t = await startTestServer({ dataFile: f });
  try {
    assert.equal((await fetch(`${t.baseUrl}/nope`)).status, 404);
  } finally {
    await t.close();
  }
});
