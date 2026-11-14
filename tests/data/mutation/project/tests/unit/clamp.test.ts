import assert from 'node:assert/strict';
import { it } from 'node:test';
import { clamp } from '../../src/core/clamp';

it('keeps a value inside the range', () => {
  assert.equal(clamp(5, 0, 10), 5);
});

it('raises a value below the range', () => {
  assert.equal(clamp(-1, 0, 10), 0);
});
