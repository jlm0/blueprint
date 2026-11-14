import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const PRELOAD = './tests/support/no-external-work.ts';
const FIXTURES = 'tests/data/unit-guard';
const FIX_TEXT = /Fix: move this test file to tests\/integration, or pass an in-process option where one exists, such as inProcessValidator for the core operations\./;

function runFixture(fixture: string, withPreload: boolean): { status: number | null; output: string } {
  const preload = withPreload ? ['--import', PRELOAD] : [];
  const env: NodeJS.ProcessEnv = { ...process.env, TSX_DISABLE_CACHE: '1' };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--import', 'tsx', ...preload, '--test', '--test-reporter=spec', `${FIXTURES}/${fixture}`], { encoding: 'utf8', env });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const MUST_FAIL = [
  { fixture: 'starts-worker.fixture.ts', action: /A unit test constructed a worker_threads Worker/ },
  { fixture: 'spawns-child-process.fixture.ts', action: /A unit test called child_process\.spawnSync/ },
  { fixture: 'listens-on-server.fixture.ts', action: /A unit test called listen on a net server/ }
] as const;

describe('the unit suite preload that blocks workers, child processes, and servers', () => {
  it('loads in the test:unit script', () => {
    const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts;
    assert.ok(scripts['test:unit'].includes(`--import ${PRELOAD}`), `Fix: add "--import ${PRELOAD}" after "--import tsx" in the test:unit script of package.json.`);
  });

  for (const { fixture, action } of MUST_FAIL) {
    it(`passes ${fixture} with no preload`, () => {
      const run = runFixture(fixture, false);
      assert.equal(run.status, 0, run.output);
      assert.match(run.output, /ℹ pass 1\n/);
    });

    it(`fails ${fixture} with a Fix: line under the preload`, () => {
      const run = runFixture(fixture, true);
      assert.notEqual(run.status, 0, run.output);
      assert.match(run.output, action);
      assert.match(run.output, FIX_TEXT);
    });
  }

  it('passes a test that does its work in process under the preload', () => {
    const run = runFixture('pure.fixture.ts', true);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /ℹ pass 1\n/);
  });
});
