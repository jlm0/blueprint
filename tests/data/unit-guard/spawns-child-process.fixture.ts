import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';

it('starts a child process', () => {
  const result = spawnSync(process.execPath, ['--version'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
});
