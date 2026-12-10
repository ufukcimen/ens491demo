import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

test('GET /api/health returns ok', async () => {
  const s = await startServer();
  try {
    const res = await fetch(s.baseUrl + '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    await s.stop();
  }
});

test('unknown URL returns 404 JSON', async () => {
  const s = await startServer();
  try {
    const res = await fetch(s.baseUrl + '/__missing__');
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.ok(body.error);
  } finally {
    await s.stop();
  }
});

test('two servers get different ports', async () => {
  const a = await startServer();
  const b = await startServer();
  try {
    assert.notEqual(new URL(a.baseUrl).port, new URL(b.baseUrl).port);
    assert.notEqual(a.dataFile, b.dataFile);
  } finally {
    await a.stop();
    await b.stop();
  }
});
