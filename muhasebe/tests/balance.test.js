import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startTestServer, makeTempDataFile } from './helpers.js';

async function getBalance(baseUrl) {
  const res = await fetch(`${baseUrl}/api/balance`);
  assert.equal(res.status, 200);
  return res.json();
}

const seed = [
  { id: 'a', type: 'income', amount: 100.1, category: 'salary', date: '2024-01-01', note: '' },
  { id: 'b', type: 'income', amount: 0.2, category: 'misc', date: '2024-01-02', note: '' },
  { id: 'c', type: 'expense', amount: 30.15, category: 'food', date: '2024-01-03', note: '' },
];

test('empty ledger gives balance 0', async () => {
  const dataFile = await makeTempDataFile();
  const s = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(s.baseUrl), { balance: 0 });
  } finally {
    await s.close();
  }
});

test('seeded ledger gives income minus expense rounded to 2 decimals', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions: seed }));
  const s = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(s.baseUrl), { balance: 70.15 });
  } finally {
    await s.close();
  }
});

test('balance is identical after restart with same data file', async () => {
  const dataFile = await makeTempDataFile();
  await fs.writeFile(dataFile, JSON.stringify({ transactions: seed }));
  const s1 = await startTestServer({ dataFile });
  let first;
  try {
    first = await getBalance(s1.baseUrl);
  } finally {
    await s1.close();
  }
  const s2 = await startTestServer({ dataFile });
  try {
    assert.deepEqual(await getBalance(s2.baseUrl), first);
    assert.equal(first.balance, 70.15);
  } finally {
    await s2.close();
  }
});
