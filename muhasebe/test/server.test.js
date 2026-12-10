import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer, tempDataFile } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('unknown route returns 404 JSON', async () => {
  const { baseUrl, close } = await startTestServer({ dataFile: tempDataFile() });
  try {
    const res = await fetch(`${baseUrl}/__missing__`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(typeof body.error, 'string');
  } finally {
    await close();
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

test('node src/main.js listens on PORT', async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/main.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATA_FILE: tempDataFile() },
    stdio: 'ignore',
  });
  try {
    let res;
    for (let i = 0; i < 100; i++) {
      try {
        res = await fetch(`http://127.0.0.1:${port}/__missing__`);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert.ok(res, 'server did not answer');
    assert.equal(res.status, 404);
  } finally {
    child.kill();
  }
});
