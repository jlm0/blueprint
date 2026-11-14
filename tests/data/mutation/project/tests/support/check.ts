import assert from 'node:assert/strict';

export function check(actual: unknown, expected: unknown): void {
  assert.equal(actual, expected);
}
