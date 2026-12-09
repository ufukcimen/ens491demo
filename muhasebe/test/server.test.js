import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer, tempDataFile } from './helpers.js';

const projectDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('GET /api/health is discovered and returns ok', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const r = await fetch(`${s.baseUrl}/api/health?x=1`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
  } finally {
    await s.close();
  }
});

test('unknown path responds 404 JSON', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const r = await fetch(`${s.baseUrl}/nope`);
    assert.equal(r.status, 404);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await r.json(), { error: 'not found' });
  } finally {
    await s.close();
  }
});

test('tempDataFile lives in a new dir under os.tmpdir()', () => {
  const a = tempDataFile();
  const b = tempDataFile();
  assert.notEqual(path.dirname(a), path.dirname(b));
  assert.equal(path.basename(a), 'ledger.json');
  assert.ok(path.dirname(a).startsWith(os.tmpdir()));
});

test('startServer listens on an ephemeral port', async () => {
  const s = await startServer({ dataFile: tempDataFile() });
  try {
    const port = new URL(s.baseUrl).port;
    assert.notEqual(port, '');
    assert.notEqual(port, '3000');
  } finally {
    await s.close();
  }
});

test('node src/server.js answers on PORT', async () => {
  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: projectDir,
    env: { ...process.env, PORT: String(port), DATA_FILE: tempDataFile() },
    stdio: 'ignore',
  });
  try {
    let res;
    for (let i = 0; i < 100 && !res; i++) {
      try {
        res = await fetch(`http://127.0.0.1:${port}/api/health`);
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert.ok(res, 'server did not answer');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    child.kill();
  }
});
