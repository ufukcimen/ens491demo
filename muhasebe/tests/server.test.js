import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeTempDataFile, startTestServer } from './helpers.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('unknown path returns 404 JSON', async () => {
  const t = await startTestServer({ dataFile: await makeTempDataFile() });
  try {
    const res = await fetch(`${t.baseUrl}/__missing__`);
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
    let out = '';
    const match = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', () => reject(new Error('exited early: ' + out)));
      child.stdout.on('data', (d) => {
        out += d;
        const m = out.match(/^Muhasebe listening on http:\/\/localhost:(\d+)$/m);
        if (m) resolve(m);
      });
    });
    const res = await fetch(`http://localhost:${match[1]}/__missing__`);
    assert.equal(res.status, 404);
  } finally {
    child.kill();
  }
});
