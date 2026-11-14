import assert from 'node:assert/strict';
import { it } from 'node:test';
import { isNegative } from '../../src/core/sign';

it('marks only a value below 0 as negative', () => {
  assert.equal(isNegative(-1), true);
  assert.equal(isNegative(0), false);
  assert.equal(isNegative(1), false);
});
