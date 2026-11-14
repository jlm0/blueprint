import { it } from 'node:test';
import { isNegative } from '../../src/core/sign';
import { check } from '../support/check';

it('marks only a value below 0 as negative', () => {
  check(isNegative(-1), true);
  check(isNegative(0), false);
  check(isNegative(1), false);
});
