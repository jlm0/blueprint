import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const TURBO = path.resolve('node_modules/.bin/turbo');
const PACKAGE_MANAGER = (JSON.parse(readFileSync('package.json', 'utf8')) as { packageManager: string }).packageManager;
const FIX = 'Fix: pin turbo in package.json to a version that keeps this cache rule, or stop verify from replaying cached results.';

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TURBO_TELEMETRY_DISABLED: '1' };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function run(directory: string, command: string, args: readonly string[]): { status: number | null; stdout: string; output: string } {
  const result = spawnSync(command, args, { cwd: directory, encoding: 'utf8', env: childEnv() });
  assert.equal(result.error, undefined, `${command} did not start: ${String(result.error)}. Fix: run npm install, so that ${command} exists.`);
  return { status: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
}

function git(directory: string, ...args: string[]): void {
  const result = run(directory, 'git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args]);
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.output} Fix: make git work in a temp folder.`);
}

function turboRun(directory: string, task: string): { status: number | null; output: string } {
  return run(directory, TURBO, ['run', task]);
}

function plannedTask(directory: string, task: string): { hash: string; status: string } {
  const result = run(directory, TURBO, ['run', task, '--dry=json']);
  assert.equal(result.status, 0, `turbo run ${task} --dry=json failed: ${result.output} Fix: correct the temp turbo.json of this test.`);
  const summary = JSON.parse(result.stdout) as { tasks: Array<{ hash: string; cache: { status: string } }> };
  return { hash: summary.tasks[0].hash, status: summary.tasks[0].cache.status };
}

describe('the turbo cache that verify replays', () => {
  let directory: string;

  before(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'blueprint-turbo-cache-'));
    writeFileSync(path.join(directory, '.gitignore'), '.turbo\n');
    writeFileSync(path.join(directory, 'package.json'), `${JSON.stringify({
      name: 'turbo-cache-probe',
      private: true,
      packageManager: PACKAGE_MANAGER,
      scripts: { pass: 'node pass.mjs', fail: 'node fail.mjs' }
    }, null, 2)}\n`);
    writeFileSync(path.join(directory, 'turbo.json'), `${JSON.stringify({
      noUpdateNotifier: true,
      ui: 'stream',
      tasks: {
        pass: { inputs: ['$TURBO_DEFAULT$'], outputs: [] },
        fail: { inputs: ['$TURBO_DEFAULT$'], outputs: [] }
      }
    }, null, 2)}\n`);
    writeFileSync(path.join(directory, 'pass.mjs'), "console.log('pass ran');\n");
    writeFileSync(path.join(directory, 'fail.mjs'), "console.log('fail ran');\nprocess.exit(1);\n");
    git(directory, 'init', '-q');
    git(directory, 'add', '.');
    git(directory, 'commit', '-q', '-m', 'probe');
  });

  after(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('keeps no cache entry for a failed task, so a second run executes it again', () => {
    for (const attempt of ['first', 'second']) {
      const result = turboRun(directory, 'fail');
      assert.notEqual(result.status, 0, `The ${attempt} run of a failed task exited 0. ${FIX}`);
      assert.match(result.output, /fail ran/, `The ${attempt} run of a failed task did not execute it. ${FIX}`);
      assert.doesNotMatch(result.output, /cache hit/, `The ${attempt} run of a failed task replayed a cache entry. ${FIX}`);
    }
    assert.equal(plannedTask(directory, 'fail').status, 'MISS', `turbo planned a cache hit for a failed task. ${FIX}`);
  });

  it('replays a task with no change, and gives an uncommitted change to an input a new hash and a cache miss', () => {
    const first = turboRun(directory, 'pass');
    assert.equal(first.status, 0, `The first run of the pass task failed: ${first.output} Fix: correct the temp files of this test.`);
    const cached = plannedTask(directory, 'pass');
    assert.equal(cached.status, 'HIT', `turbo planned no cache hit for a task with no change. ${FIX}`);
    const replay = turboRun(directory, 'pass');
    assert.equal(replay.status, 0, `The replay of the pass task failed: ${replay.output} ${FIX}`);
    assert.match(replay.output, /cache hit/, `A run with no change did not replay from the cache. ${FIX}`);

    writeFileSync(path.join(directory, 'pass.mjs'), "console.log('pass ran');\nconsole.log('changed');\n");
    const changed = plannedTask(directory, 'pass');
    assert.notEqual(changed.hash, cached.hash, `An uncommitted change to an input kept the task hash. ${FIX}`);
    assert.equal(changed.status, 'MISS', `turbo planned a cache hit after an uncommitted change to an input. ${FIX}`);
    const rerun = turboRun(directory, 'pass');
    assert.match(rerun.output, /cache miss/, `A run after an uncommitted change replayed from the cache. ${FIX}`);
    assert.match(rerun.output, /changed/, `A run after an uncommitted change did not execute the changed input. ${FIX}`);
  });
});
