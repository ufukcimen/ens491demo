import test from 'node:test';
import assert from 'node:assert/strict';
import { round2 } from '../src/money.js';

test('round2 rounds to 2 decimals', () => {
  assert.equal(round2(0.1 + 0.2), 0.3);
  assert.equal(round2(1.005), 1.01);
  assert.equal(round2(2), 2);
});
