import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, makeTempDataFile } from './helpers.js';

test('GET / serves the single-page UI', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const res = await fetch(baseUrl + '/');
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').startsWith('text/html'));
    const html = await res.text();
    for (const id of ['transaction-form', 'form-error', 'transactions', 'balance', 'report-month']) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
  } finally {
    await close();
  }
});

test('GET /app.js serves JavaScript', async () => {
  const dataFile = await makeTempDataFile();
  const { baseUrl, close } = await startTestServer({ dataFile });
  try {
    const res = await fetch(baseUrl + '/app.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
  } finally {
    await close();
  }
});
