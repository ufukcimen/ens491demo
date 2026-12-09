import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempDataFile, startServer } from './helpers.js';

const valid = { type: 'expense', amount: 12.5, category: 'Market', date: '2025-03-04', note: 'x' };
const post = (baseUrl, body, raw = false) =>
  fetch(`${baseUrl}/api/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? body : JSON.stringify(body),
  });

const DATE_MSG = 'date must be a valid date in YYYY-MM-DD format';
const cases = [
  ['null body', 'null', 'request body must be a JSON object', true],
  ['array body', '[]', 'request body must be a JSON object', true],
  ['primitive body', '5', 'request body must be a JSON object', true],
  ['type transfer', { ...valid, type: 'transfer' }, 'type must be income or expense'],
  ['type missing', { ...valid, type: undefined }, 'type must be income or expense'],
  ['string amount', { ...valid, amount: '12.50' }, 'amount must be a number'],
  ['missing amount', { ...valid, amount: undefined }, 'amount must be a number'],
  ['zero amount', { ...valid, amount: 0 }, 'amount must be greater than 0'],
  ['negative amount', { ...valid, amount: -5 }, 'amount must be greater than 0'],
  ['3 decimals', { ...valid, amount: 1.005 }, 'amount must have at most 2 decimals'],
  ['empty category', { ...valid, category: '' }, 'category must not be empty'],
  ['whitespace category', { ...valid, category: '   ' }, 'category must not be empty'],
  ['non-string category', { ...valid, category: 5 }, 'category must not be empty'],
  ['Feb 30', { ...valid, date: '2025-02-30' }, DATE_MSG],
  ['month 13', { ...valid, date: '2025-13-01' }, DATE_MSG],
  ['slash date', { ...valid, date: '2025/03/01' }, DATE_MSG],
  ['missing date', { ...valid, date: undefined }, DATE_MSG],
  ['non-string note', { ...valid, note: 5 }, 'note must be a string'],
];

for (const [name, body, message, raw] of cases) {
  test(`rejects ${name}`, async () => {
    const s = await startServer({ dataFile: tempDataFile() });
    try {
      const res = await post(s.baseUrl, body, raw);
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: message });
    } finally {
      await s.close();
    }
  });
}

test('first failure wins', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const res = await post(s.baseUrl, { type: 'x', amount: 'y', category: '', date: 'z' });
    assert.deepEqual(await res.json(), { error: 'type must be income or expense' });
  } finally {
    await s.close();
  }
});

test('valid transactions accepted with and without note; category trimmed', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    let res = await post(s.baseUrl, valid);
    assert.equal(res.status, 201);
    const rest = { ...valid };
    delete rest.note;
    res = await post(s.baseUrl, { ...rest, category: '  Market ' });
    assert.equal(res.status, 201);
    const tx = await res.json();
    assert.equal(tx.note, '');
    assert.equal(tx.category, 'Market');
  } finally {
    await s.close();
  }
});

test('rejected requests change nothing', async () => {
  const dataFile = tempDataFile();
  const s = await startServer({ dataFile });
  try {
    assert.equal((await post(s.baseUrl, valid)).status, 201);
    const snap = async () => [
      await (await fetch(`${s.baseUrl}/api/transactions`)).text(),
      await (await fetch(`${s.baseUrl}/api/balance`)).text(),
      fs.readFileSync(dataFile, 'utf8'),
    ];
    const before = await snap();
    for (const [, body, , raw] of cases) {
      assert.equal((await post(s.baseUrl, body, raw)).status, 400);
    }
    assert.deepEqual(await snap(), before);
  } finally {
    await s.close();
  }
});
