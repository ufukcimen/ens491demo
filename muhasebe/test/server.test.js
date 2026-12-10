import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { resolvePort } from '../src/config.js';
import { startServer } from './helpers.js';

test('unknown URL returns 404 JSON', async () => {
  const s = await startServer();
  try {
    const r = await fetch(`${s.baseUrl}/__missing__`);
    assert.equal(r.status, 404);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await r.json(), { error: 'Not found' });
  } finally {
    await s.close();
  }
});

test('resolvePort', () => {
  assert.equal(resolvePort({ PORT: '4567' }), 4567);
  assert.equal(resolvePort({}), 3000);
});

test('node src/main.js starts and answers', async () => {
  const child = spawn(process.execPath, ['src/main.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      child.on('error', reject);
      child.on('exit', () => reject(new Error('exited early')));
      child.stdout.on('data', (d) => {
        buf += d;
        const m = buf.match(/Muhasebe listening on http:\/\/localhost:(\d+)/);
        if (m) resolve(Number(m[1]));
      });
    });
    const r = await fetch(`http://localhost:${port}/__missing__`);
    assert.equal(r.status, 404);
  } finally {
    child.kill();
  }
});

test('package.json has no dependencies and requires node >=22', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal('dependencies' in pkg, false);
  assert.equal(pkg.engines.node, '>=22');
  assert.equal(pkg.scripts.start, 'node src/main.js');
  assert.equal(pkg.scripts.verify, 'node --test test/*.test.js');
});
