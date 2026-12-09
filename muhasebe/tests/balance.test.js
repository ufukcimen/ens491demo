import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (id, type, amount) => ({
  id,
  type,
  amount,
  category: 'misc',
  date: '2024-03-01',
  note: '',
});

async function getBalance(baseUrl) {
  const res = await fetch(`${baseUrl}/api/balance`);
  assert.equal(res.status, 200);
  return res.json();
}

test('empty ledger gives balance 0', async () => {
  const dataFile = await makeTempDataFile();
  const t = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(t.baseUrl), { balance: 0 });
  } finally {
    await t.close();
  }
});

test('seeded ledger gives income minus expense rounded to 2 decimals', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(
    dataFile,
    JSON.stringify({
      transactions: [tx('1', 'income', 100.1), tx('2', 'income', 0.2), tx('3', 'expense', 30.07)],
    }),
  );
  const t = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(t.baseUrl), { balance: 70.23 });
  } finally {
    await t.close();
  }
});

test('balance is identical after restart with the same data file', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(
    dataFile,
    JSON.stringify({ transactions: [tx('1', 'income', 50), tx('2', 'expense', 12.34)] }),
  );
  const a = await startTestServer({ dataFile });
  let first;
  try {
    first = await getBalance(a.baseUrl);
  } finally {
    await a.close();
  }
  const b = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(b.baseUrl), first);
    assert.equal(first.balance, 37.66);
  } finally {
    await b.close();
  }
});
