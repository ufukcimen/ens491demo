import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDataFile, startTestServer } from './helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('unknown path returns 404 JSON error', async () => {
  const t = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    const res = await fetch(`${t.baseUrl}/nope?x=1`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await res.json(), { error: 'not found' });
  } finally {
    await t.close();
  }
});

test('main.js prints listening line and answers HTTP', async () => {
  const dataFile = await makeTempDataFile();
  const child = spawn(process.execPath, ['src/main.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', DATA_FILE: dataFile },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const m = await new Promise((resolve, reject) => {
      let buf = '';
      child.on('error', reject);
      child.on('exit', (c) => reject(new Error(`exited early: ${c}`)));
      child.stdout.on('data', (d) => {
        buf += d;
        const found = buf.match(/^Muhasebe listening on http:\/\/localhost:(\d+)$/m);
        if (found) resolve(found);
      });
    });
    const res = await fetch(`http://localhost:${m[1]}/anything`);
    assert.equal(res.status, 404);
  } finally {
    child.removeAllListeners('exit');
    child.kill();
  }
});
