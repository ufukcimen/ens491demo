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
    const res = await fetch(baseUrl + '/__missing__');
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
    const line = await new Promise((resolve, reject) => {
      let buf = '';
      child.once('error', reject);
      child.once('exit', () => reject(new Error('child exited early')));
      child.stdout.on('data', (d) => {
        buf += d;
        const i = buf.indexOf('\n');
        if (i >= 0) resolve(buf.slice(0, i).trim());
      });
    });
    const m = /^Muhasebe listening on http:\/\/localhost:(\d+)$/.exec(line);
    assert.ok(m, 'unexpected line: ' + line);
    const res = await fetch('http://localhost:' + m[1] + '/__missing__');
    assert.equal(res.status, 404);
  } finally {
    child.kill();
  }
});
