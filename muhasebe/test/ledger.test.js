import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadLedger } from '../src/ledger.js';
import { resolveDataFile } from '../src/config.js';
import { makeTempDir } from './helpers.js';

const tx = (n) => ({ id: `id${n}`, type: 'income', amount: n, category: 'c', date: '2025-01-01', note: '' });

test('missing file gives empty ledger and creates no file', async () => {
  const file = path.join(makeTempDir(), 'sub', 'ledger.json');
  const ledger = await loadLedger(file);
  assert.deepEqual(ledger.all(), []);
  assert.equal(fs.existsSync(file), false);
});

test('add writes file and reload returns same data', async () => {
  const file = path.join(makeTempDir(), 'sub', 'ledger.json');
  const ledger = await loadLedger(file);
  await ledger.add(tx(1));
  await ledger.add(tx(2));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { transactions: [tx(1), tx(2)] });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['ledger.json']);
  const again = await loadLedger(file);
  assert.deepEqual(again.all(), [tx(1), tx(2)]);
});

test('all returns a copy', async () => {
  const ledger = await loadLedger(path.join(makeTempDir(), 'l.json'));
  await ledger.add(tx(1));
  ledger.all().push(tx(9));
  assert.equal(ledger.all().length, 1);
});

test('resolveDataFile', () => {
  assert.equal(resolveDataFile({ DATA_FILE: 'x/y.json' }), path.resolve('x/y.json'));
  assert.equal(resolveDataFile({}), path.resolve('data/ledger.json'));
});
