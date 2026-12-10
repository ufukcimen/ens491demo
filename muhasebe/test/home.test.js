import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, tempDataFile } from './helpers.js';

test('GET / serves the page', async () => {
  const s = await startTestServer({ dataFile: tempDataFile() });
  try {
    const res = await fetch(`${s.baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const body = await res.text();
    for (const id of ['transaction-form', 'form-error', 'balance', 'transactions', '/app.js', 'report-month', 'id="report"']) {
      assert.ok(body.includes(id), id);
    }
  } finally {
    await s.close();
  }
});

test('GET /app.js serves javascript', async () => {
  const s = await startTestServer({ dataFile: tempDataFile() });
  try {
    const res = await fetch(`${s.baseUrl}/app.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
  } finally {
    await s.close();
  }
});

test('unknown URL still 404', async () => {
  const s = await startTestServer({ dataFile: tempDataFile() });
  try {
    const res = await fetch(`${s.baseUrl}/__missing__`);
    assert.equal(res.status, 404);
  } finally {
    await s.close();
  }
});
