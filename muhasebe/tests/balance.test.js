import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

const tx = (id, type, amount) => ({
  id,
  type,
  amount,
  category: 'misc',
  date: '2026-03-01',
  note: '',
});

async function getBalance(baseUrl) {
  const res = await fetch(baseUrl + '/api/balance');
  return { status: res.status, body: await res.json() };
}

test('empty ledger gives balance 0', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const r = await getBalance(baseUrl);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { balance: 0 });
  } finally {
    await close();
  }
});

test('seeded ledger gives income minus expense rounded to 2 decimals', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(
    dataFile,
    JSON.stringify({
      transactions: [tx(1, 'income', 100.1), tx(2, 'income', 0.2), tx(3, 'expense', 30.15)],
    }),
  );
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const r = await getBalance(baseUrl);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { balance: 70.15 });
  } finally {
    await close();
  }
});

test('balance is identical after restart with same data file', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(
    dataFile,
    JSON.stringify({ transactions: [tx(1, 'income', 50), tx(2, 'expense', 12.34)] }),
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
    assert.deepEqual(after.body, { balance: 37.66 });
  } finally {
    await second.close();
  }
});
