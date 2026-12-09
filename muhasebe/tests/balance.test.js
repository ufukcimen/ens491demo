import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const getBalance = async (app) => {
  const res = await fetch(app.baseUrl + '/api/balance');
  assert.equal(res.status, 200);
  return res.json();
};

const seed = async (dataFile) => {
  const tx = (id, type, amount) => ({ id, type, amount, category: 'c', date: '2024-01-15', note: '' });
  await fs.writeFile(
    dataFile,
    JSON.stringify({
      transactions: [tx('1', 'income', 100.1), tx('2', 'income', 200.2), tx('3', 'expense', 50.05)],
    }),
  );
};

test('empty ledger gives balance 0', async () => {
  const app = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    assert.deepEqual(await getBalance(app), { balance: 0 });
  } finally {
    await app.close();
  }
});

test('seeded ledger gives income minus expense rounded to 2 decimals', async () => {
  const dataFile = await makeTempDataFile();
  await seed(dataFile);
  const app = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(app), { balance: 250.25 });
  } finally {
    await app.close();
  }
});

test('balance is identical after restart with same data file', async () => {
  const dataFile = await makeTempDataFile();
  await seed(dataFile);
  const first = await startTestServer({ dataFile });
  let before;
  try {
    before = await getBalance(first);
  } finally {
    await first.close();
  }
  const second = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(second), before);
  } finally {
    await second.close();
  }
});
