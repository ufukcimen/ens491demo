import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const tx = (id, type, amount) => ({
  id, type, amount, category: 'misc', date: '2024-03-01', note: '',
});

async function getBalance(t) {
  const res = await fetch(`${t.baseUrl}/api/balance`);
  assert.equal(res.status, 200);
  return res.json();
}

test('empty ledger gives balance 0', async () => {
  const dataFile = await makeTempDataFile();
  const t = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(t), { balance: 0 });
  } finally {
    await t.close();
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
        tx('3', 'expense', 30.55),
      ],
    }),
  );
  const t = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(t), { balance: 69.75 });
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
  const t1 = await startTestServer({ dataFile });
  let first;
  try {
    first = await getBalance(t1);
  } finally {
    await t1.close();
  }
  const t2 = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(t2), first);
    assert.deepEqual(first, { balance: 37.66 });
  } finally {
    await t2.close();
  }
});
