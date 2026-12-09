import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makeTempDataFile, startTestServer } from './helpers.js';

const getBalance = async (baseUrl) => {
  const res = await fetch(`${baseUrl}/api/balance`);
  assert.equal(res.status, 200);
  return res.json();
};

const tx = (id, type, amount) => ({
  id,
  type,
  amount,
  category: 'misc',
  date: '2026-01-10',
  note: '',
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
        tx('2', 'income', 50.2),
        tx('3', 'expense', 30.15),
        tx('4', 'expense', 0.1),
      ],
    }),
  );
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(baseUrl), { balance: 120.05 });
  } finally {
    await close();
  }
});

test('balance is identical after restart with the same data file', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(
    dataFile,
    JSON.stringify({ transactions: [tx('1', 'income', 200), tx('2', 'expense', 49.99)] }),
  );
  const first = await startTestServer({ dataFile });
  let before;
  try {
    before = await getBalance(first.baseUrl);
  } finally {
    await first.close();
  }
  const second = await startTestServer({ dataFile });
  try {
    const after = await getBalance(second.baseUrl);
    assert.deepEqual(after, before);
    assert.deepEqual(after, { balance: 150.01 });
  } finally {
    await second.close();
  }
});
