import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDataFile, startServer } from './helpers.js';

test('GET / serves the single-page UI', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const res = await fetch(s.baseUrl + '/');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    const html = await res.text();
    for (const id of ['transaction-form', 'form-error', 'balance', 'transactions', 'report', 'report-error']) {
      assert.match(html, new RegExp('id="' + id + '"'));
    }
    assert.match(html, /<input[^>]*type="month"[^>]*id="report-month"|<input[^>]*id="report-month"[^>]*type="month"/);
  } finally {
    await s.close();
  }
});

test('GET /app.js serves JavaScript', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const res = await fetch(s.baseUrl + '/app.js');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.match(await res.text(), /api\/transactions/);
  } finally {
    await s.close();
  }
});
