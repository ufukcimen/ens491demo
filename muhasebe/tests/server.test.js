import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDataFile, startTestServer } from './helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('unknown path returns 404 with JSON error', async () => {
  const { baseUrl, close } = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    const res = await fetch(`${baseUrl}/__missing__`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await res.json(), { error: 'not found' });
  } finally {
    await close();
  }
});

test('main.js prints the listening line and answers HTTP', async () => {
  const dataFile = await makeTempDataFile();
  const child = spawn(process.execPath, ['src/main.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', DATA_FILE: dataFile },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d;
        const m = buf.match(/^Muhasebe listening on http:\/\/localhost:(\d+)$/m);
        if (m) resolve(m[1]);
      });
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`exited early: ${code}`)));
    });
    const res = await fetch(`http://localhost:${port}/__missing__`);
    assert.equal(res.status, 404);
  } finally {
    child.kill();
  }
});
