import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { makeTempDataFile, startTestServer } from './helpers.js';

const sample = (n) => ({
  type: 'expense',
  amount: n,
  category: 'food',
  date: '2026-01-01',
  note: 'n' + n,
});

test('missing file loads empty and creates no file', async () => {
  const f = await makeTempDataFile();
  const s = createStore(f);
  await s.load();
  assert.deepEqual(s.all(), []);
  await assert.rejects(fs.access(f));
});

test('add writes file, creating missing parent directory', async () => {
  const f = path.join(path.dirname(await makeTempDataFile()), 'a', 'b', 'ledger.json');
  const s = createStore(f);
  await s.load();
  const tx = await s.add(sample(1));
  assert.ok(tx.id);
  const data = JSON.parse(await fs.readFile(f, 'utf8'));
  assert.deepEqual(data, { transactions: [tx] });
});

test('second store sees identical transactions in order', async () => {
  const f = await makeTempDataFile();
  const s = createStore(f);
  await s.load();
  for (const n of [1, 2, 3]) await s.add(sample(n));
  const s2 = createStore(f);
  await s2.load();
  assert.deepEqual(s2.all(), s.all());
  assert.equal(s2.all().length, 3);
});

test('corrupt file makes load and createApp reject, file unchanged', async () => {
  const f = await makeTempDataFile();
  await fs.writeFile(f, '{not json');
  await assert.rejects(createStore(f).load(), (e) => e.message.includes(f));
  await assert.rejects(createApp({ dataFile: f }), (e) => e.message.includes(f));
  assert.equal(await fs.readFile(f, 'utf8'), '{not json');
  await fs.writeFile(f, '{"foo":1}');
  await assert.rejects(createStore(f).load(), (e) => e.message.includes(f));
});

test('failed write rolls back the in-memory append', async () => {
  const f = await makeTempDataFile();
  await fs.mkdir(f); // a directory where the file should be: rename fails
  const s = createStore(f);
  await assert.rejects(s.add(sample(1)));
  assert.deepEqual(s.all(), []);
});

test('createApp with store still starts', async () => {
  const app = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    const res = await fetch(app.baseUrl + '/nope');
    assert.equal(res.status, 404);
  } finally {
    await app.close();
  }
});
