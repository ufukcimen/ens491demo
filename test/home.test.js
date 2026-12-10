import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

test('GET / serves the web UI', async () => {
  const s = await startServer();
  try {
    const res = await fetch(s.baseUrl + '/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    const body = await res.text();
    for (const id of ['add-form', 'form-error', 'balance', 'transactions', 'report-month', 'report', 'report-error']) {
      assert.ok(body.includes(`id="${id}"`), id);
    }
  } finally {
    await s.stop();
  }
});

test('GET /app.js serves JavaScript', async () => {
  const s = await startServer();
  try {
    const res = await fetch(s.baseUrl + '/app.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.ok((await res.text()).includes('/api/transactions'));
  } finally {
    await s.stop();
  }
});
