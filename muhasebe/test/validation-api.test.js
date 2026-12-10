import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, tempDataFile } from './helpers.js';

const ok = { type: 'income', amount: 10, category: 'salary', date: '2025-02-28', note: 'n' };
const dateMsg = 'Date must be a valid date in YYYY-MM-DD format';

test('rejected requests return 400 and change nothing', async () => {
  const s = await startTestServer({ dataFile: tempDataFile() });
  try {
    const post = (b) =>
      fetch(`${s.baseUrl}/api/transactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(b),
      });
    const get = async (p) => (await fetch(s.baseUrl + p)).json();
    assert.equal((await post(ok)).status, 201);
    const txBefore = await get('/api/transactions');
    const balBefore = await get('/api/balance');

    const cases = [
      [[1, 2], 'Request body must be a JSON object'],
      [{ ...ok, type: 'transfer' }, 'Type must be income or expense'],
      [{ ...ok, amount: '12.50' }, 'Amount must be a number'],
      [{ ...ok, amount: 0 }, 'Amount must be greater than 0'],
      [{ ...ok, amount: -3 }, 'Amount must be greater than 0'],
      [{ ...ok, amount: 1.005 }, 'Amount must have at most 2 decimals'],
      [{ ...ok, category: '' }, 'Category must not be empty'],
      [{ ...ok, category: '  ' }, 'Category must not be empty'],
      [{ ...ok, date: '2025-02-30' }, dateMsg],
      [{ ...ok, date: '02/03/2025' }, dateMsg],
      [{ ...ok, note: 5 }, 'Note must be text'],
    ];
    for (const [body, msg] of cases) {
      const res = await post(body);
      assert.equal(res.status, 400, msg);
      assert.deepEqual(await res.json(), { error: msg });
    }

    assert.deepEqual(await get('/api/transactions'), txBefore);
    assert.deepEqual(await get('/api/balance'), balBefore);

    assert.equal((await post({ ...ok, amount: 0.29 })).status, 201);
    assert.equal((await post({ ...ok, amount: 12.5 })).status, 201);
  } finally {
    await s.close();
  }
});
