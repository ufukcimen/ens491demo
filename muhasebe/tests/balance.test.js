import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const getBalance = async (baseUrl) => {
  const res = await fetch(baseUrl + '/api/balance');
  assert.equal(res.status, 200);
  return res.json();
};

const tx = (id, type, amount) => ({
  id, type, amount, category: 'Misc', date: '2026-01-10', note: '',
});

test('empty ledger gives balance 0', async () => {
  const { baseUrl, close } = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    assert.deepEqual(await getBalance(baseUrl), { balance: 0 });
  } finally {
    await close();
  }
});

test('seeded ledger gives income minus expense rounded to 2 decimals', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(
    dataFile,
    JSON.stringify({
      transactions: [
        tx('1', 'income', 100.1),
        tx('2', 'income', 0.2),
        tx('3', 'expense', 30.07),
      ],
    }),
  );
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(baseUrl), { balance: 70.23 });
  } finally {
    await close();
  }
});

test('balance is identical after restart with the same data file', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(
    dataFile,
    JSON.stringify({ transactions: [tx('1', 'income', 250.55), tx('2', 'expense', 40.1)] }),
  );
  let s = await startTestServer({ dataFile });
  let first;
  try {
    first = await getBalance(s.baseUrl);
  } finally {
    await s.close();
  }
  s = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(s.baseUrl), first);
    assert.equal(first.balance, 210.45);
  } finally {
    await s.close();
  }
});
