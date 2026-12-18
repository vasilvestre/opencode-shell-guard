import test from 'node:test';
import assert from 'node:assert/strict';
import { add } from '../src/calc.mjs';

test('add adds two numbers', () => {
  assert.equal(add(2, 3), 5);
});

test('add handles negatives', () => {
  assert.equal(add(-1, -2), -3);
});
