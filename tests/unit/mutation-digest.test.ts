import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isDigestInput, targetDigest } from '../../src/scripts/mutation-digest';

describe('the digest of the inputs of a mutate target', () => {
  it('takes files under src, tests, fixtures, and starter, and package-lock.json, with no test file', () => {
    const files = ['src/core/a.ts', 'tests/support/check.ts', 'tests/unit/a.test.ts', 'fixtures/x/brand.json', 'starter/index.html', 'package-lock.json', 'package.json', 'README.md', 'srcx/a.ts'];
    assert.deepEqual(files.filter(isDigestInput), ['src/core/a.ts', 'tests/support/check.ts', 'fixtures/x/brand.json', 'starter/index.html', 'package-lock.json']);
  });

  it('changes with the content or the path of an input, and not with the target itself', () => {
    const inputs = [{ file: 'src/core/a.ts', hash: '1' }, { file: 'tests/support/check.ts', hash: '2' }];
    const base = targetDigest(inputs, 'src/core/a.ts');
    assert.equal(targetDigest([{ file: 'src/core/a.ts', hash: '9' }, inputs[1]], 'src/core/a.ts'), base, 'Fix: leave the target out of its own digest.');
    assert.notEqual(targetDigest([inputs[0], { file: 'tests/support/check.ts', hash: '3' }], 'src/core/a.ts'), base, 'Fix: include the content of each input in the digest.');
    assert.notEqual(targetDigest([inputs[0], { file: 'tests/support/other.ts', hash: '2' }], 'src/core/a.ts'), base, 'Fix: include the path of each input in the digest.');
  });
});
