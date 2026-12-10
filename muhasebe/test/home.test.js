import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startServer, makeTempDir } from './helpers.js';

test('GET / serves the single-page UI', async () => {
  const s = await startServer({ dataFile: path.join(makeTempDir(), 'l.json') });
  try {
    const r = await fetch(s.baseUrl + '/');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
    const html = await r.text();
    for (const needle of ['id="transaction-form"', 'id="form-error"', 'id="balance"', 'id="transactions"', 'src="/app.js"']) {
      assert.ok(html.includes(needle), 'missing ' + needle);
    }
    assert.match(html, /<input[^>]*type="month"[^>]*id="report-month"|<input[^>]*id="report-month"[^>]*type="month"/);
    assert.ok(html.includes('id="report"'), 'missing #report');
    assert.ok(html.includes('id="report-categories"'), 'missing #report-categories');
  } finally { await s.close(); }
});

test('GET /app.js serves JavaScript', async () => {
  const s = await startServer({ dataFile: path.join(makeTempDir(), 'l.json') });
  try {
    const r = await fetch(s.baseUrl + '/app.js');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /javascript/);
    assert.ok((await r.text()).includes('/api/transactions'));
  } finally { await s.close(); }
});
