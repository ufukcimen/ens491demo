import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTempDataFile, startTestServer } from './helpers.js';

test('GET / serves the single-page UI', async () => {
  const t = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    const res = await fetch(`${t.baseUrl}/`);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').startsWith('text/html'));
    const html = await res.text();
    for (const id of ['transaction-form', 'form-error', 'transactions', 'balance', 'report-month']) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
  } finally {
    await t.close();
  }
});

test('GET /app.js serves JavaScript', async () => {
  const t = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    const res = await fetch(`${t.baseUrl}/app.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
  } finally {
    await t.close();
  }
});
