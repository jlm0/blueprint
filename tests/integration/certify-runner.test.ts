import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { GATES, type Gate } from '../../src/scripts/certify-gates';
import { certifyCommand, childEnv, runCertify, turboHost, type CertifyHost, type CertifyOutcome } from '../../src/scripts/certify-runner';
import { parseTestCounts, type CertifyRecord, type TreeState } from '../../src/scripts/certify-rules';

const GATE_SCRIPT = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const name = process.argv[2];
const file = name.replace(/[^a-z0-9-]/gi, '-');
writeFileSync(\`ran-\${file}\`, 'ran');
const mode = existsSync(\`mode-\${file}\`) ? readFileSync(\`mode-\${file}\`, 'utf8').trim() : 'pass';
console.log(\`\${name} output\`);
if (name === 'sidecars') console.log('sidecars: sidecar app-one: schema 3.1.0; frozen 2 errors, 1 new; live 0 changes, 2 errors; 1.0s; baseline compared');
if (process.argv[3] === 'tests') {
  console.log(['ℹ tests 2', 'ℹ pass 2', \`ℹ fail \${mode === 'fail' ? 1 : 0}\`, \`ℹ todo \${mode === 'todo' ? 1 : 0}\`].join('\\n'));
}
writeFileSync(\`pid-\${file}\`, String(process.pid));
if (mode === 'kill-parent') process.kill(process.ppid, 'SIGKILL');
if (mode === 'wait') {
  const until = Date.now() + 10000;
  while (!existsSync(\`release-\${file}\`) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
}
if (mode === 'hang-tree') {
  const { spawn } = await import('node:child_process');
  const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  writeFileSync(\`grandchild-\${file}\`, String(grandchild.pid));
}
if (mode === 'hang' || mode === 'hang-tree') {
  await new Promise(resolve => setTimeout(resolve, 120000));
  writeFileSync(\`ended-\${file}\`, 'ended');
}
process.exitCode = mode === 'fail' ? 1 : 0;
`;

const DRIVER_SCRIPT = `
import path from 'node:path';
const [runnerUrl, directory, gatesJson] = process.argv.slice(2);
const { runCertify } = await import(runnerUrl);
const host = {
  plan: () => ({ hash: 'h1', cached: false }),
  command: gate => ({ file: process.execPath, args: ['gate.mjs', gate.name, ...(gate.tests ? ['tests'] : [])] }),
  tree: () => ({ commit: 'c1', clean: true, changes: [] })
};
const outcome = await runCertify({ gates: JSON.parse(gatesJson), host, directory: path.join(directory, 'certification'), cwd: directory, keepGoing: true, print: line => console.log(line) });
process.exitCode = outcome.exitCode;
`;

const RUNNER_URL = pathToFileURL(path.resolve('src/scripts/certify-runner.ts')).href;

const FAKE_GATES: readonly Gate[] = [
  { name: 'alpha', mode: 'cached', tests: false },
  { name: 'beta:unit', mode: 'cached', tests: true },
  { name: 'gamma', mode: 'always', tests: false }
];

let directory: string;
let tree: TreeState;
let minute: number;

function fileOf(name: string): string {
  return name.replace(/[^a-z0-9-]/gi, '-');
}

function setMode(name: string, mode: 'pass' | 'fail' | 'todo' | 'kill-parent' | 'wait' | 'hang' | 'hang-tree'): void {
  writeFileSync(path.join(directory, `mode-${fileOf(name)}`), mode);
}

function setHash(name: string, hash: string): void {
  writeFileSync(path.join(directory, `hash-${fileOf(name)}`), hash);
}

function setCached(name: string): void {
  writeFileSync(path.join(directory, `cached-${fileOf(name)}`), 'yes');
}

function ran(name: string): boolean {
  return existsSync(path.join(directory, `ran-${fileOf(name)}`));
}

const fakeHost: CertifyHost = {
  plan(gate) {
    const hashFile = path.join(directory, `hash-${fileOf(gate.name)}`);
    return { hash: existsSync(hashFile) ? readFileSync(hashFile, 'utf8') : 'h1', cached: existsSync(path.join(directory, `cached-${fileOf(gate.name)}`)) };
  },
  command(gate) {
    return { file: process.execPath, args: ['gate.mjs', gate.name, ...(gate.tests ? ['tests'] : [])] };
  },
  tree() {
    return tree;
  }
};

function driverArgs(gates: readonly Gate[]): string[] {
  writeFileSync(path.join(directory, 'driver.mjs'), DRIVER_SCRIPT);
  return ['--import', 'tsx', path.join(directory, 'driver.mjs'), RUNNER_URL, directory, JSON.stringify(gates)];
}

function certifyInChild(gates: readonly Gate[] = FAKE_GATES): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, driverArgs(gates), { encoding: 'utf8', env: childEnv() });
}

async function waitFor(condition: () => boolean, what: string, limitMs = 15000): Promise<void> {
  const until = Date.now() + limitMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error(`The test waited ${limitMs / 1000} s for ${what}. Fix: read the gate script and the runner, and correct the step that did not happen.`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pidFrom(name: string): number {
  return Number(readFileSync(path.join(directory, name), 'utf8'));
}

function killLeftOver(pids: readonly number[]): void {
  for (const pid of pids.filter(processExists)) process.kill(pid, 'SIGKILL');
}

const SIGNAL_END_MS = 5000;

function lockPath(): string {
  return path.join(directory, 'certification', 'certify.lock');
}

function options(): Parameters<typeof runCertify>[0] {
  return { gates: FAKE_GATES, host: fakeHost, directory: path.join(directory, 'certification'), cwd: directory, keepGoing: false, print: () => undefined, now: () => new Date(Date.UTC(2026, 1, 1)) };
}

function liveRefusal(pid: number, startedAt: string): string {
  return `certify cannot start, because the process ${pid}, which started at ${startedAt}, holds the lock certification/certify.lock. Fix: wait for the process ${pid} to end, or, if no certify run is in progress, remove certification/certify.lock, and run npm run certify again.`;
}

const LOCK_START = '2026-01-01T00:00:00.000Z';

async function assertLockRefusal(content: string, expected: string): Promise<void> {
  mkdirSync(path.dirname(lockPath()), { recursive: true });
  writeFileSync(lockPath(), content);
  const errors: string[] = [];
  assert.equal(await certifyCommand(options(), line => errors.push(line)), 1, 'Fix: give exit code 1 to a run that finds a lock.');
  assert.deepEqual(errors, [expected], 'Fix: refuse each lock that this run did not make, and do not take it over.');
  assert.equal(readFileSync(lockPath(), 'utf8'), content, 'Fix: do not change or remove a lock that this run did not make.');
  assert.equal(ran('alpha'), false, 'Fix: run no gate when the lock is held.');
}

async function certify(keepGoing = false, gates: readonly Gate[] = FAKE_GATES, host: CertifyHost = fakeHost): Promise<CertifyOutcome & { lines: string[] }> {
  for (const gate of gates) rmSync(path.join(directory, `ran-${fileOf(gate.name)}`), { force: true });
  const lines: string[] = [];
  minute += 1;
  const at = new Date(Date.UTC(2026, 0, 1, 0, minute));
  const outcome = await runCertify({ gates, host, directory: path.join(directory, 'certification'), cwd: directory, keepGoing, print: line => lines.push(line), now: () => at });
  return { ...outcome, lines };
}

function record(): CertifyRecord {
  return JSON.parse(readFileSync(path.join(directory, 'certification', 'record.json'), 'utf8')) as CertifyRecord;
}

function statuses(outcome: CertifyOutcome): string[] {
  return outcome.run.gates.map(gate => `${gate.name}=${gate.status}`);
}

describe('the certify runner on fake gates', () => {
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'blueprint-certify-'));
    writeFileSync(path.join(directory, 'gate.mjs'), GATE_SCRIPT);
    tree = { commit: 'c1', clean: true, changes: [] };
    minute = 0;
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('writes each result, the hash results, the last certified run, and a log for each gate to the record', async () => {
    const outcome = await certify();
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.deepEqual(statuses(outcome), ['alpha=pass', 'beta:unit=pass', 'gamma=pass']);
    const saved = record();
    assert.equal(saved.runs.length, 1);
    assert.equal(saved.runs[0].state, 'certified');
    assert.equal(saved.runs[0].tree, 'clean');
    assert.equal(saved.runs[0].commit, 'c1');
    assert.deepEqual(saved.runs[0].gates[1].tests, { passed: 2, failed: 0, todo: 0, todoNames: [], todoNamesIncludeSuites: false });
    assert.deepEqual(saved.results.alpha.h1, { pass: 1, fail: 0, lastRunAt: saved.runs[0].startedAt });
    assert.equal(saved.lastCertified?.startedAt, saved.runs[0].startedAt);
    const log = saved.runs[0].gates[0].log ?? '';
    assert.match(readFileSync(path.join(directory, log), 'utf8'), /alpha output/);
    assert.match(outcome.lines.join('\n'), /^pass +alpha +executed/m);
    assert.match(outcome.lines.join('\n'), /^State: certified$/m);
    assert.match(outcome.lines.at(-1) ?? '', /^Record: certification\/record\.json$/);
  });

  it('gives flaky and a non-zero exit code to a pass on the same hash after a failure', async () => {
    setMode('beta:unit', 'fail');
    const failed = await certify();
    assert.notEqual(failed.exitCode, 0);
    assert.deepEqual(statuses(failed), ['alpha=pass', 'beta:unit=fail', 'gamma=not-run']);

    setMode('beta:unit', 'pass');
    const flaky = await certify();
    assert.notEqual(flaky.exitCode, 0, flaky.lines.join('\n'));
    assert.deepEqual(statuses(flaky), ['alpha=pass', 'beta:unit=flaky', 'gamma=not-run']);
    assert.ok(flaky.run.reasons.some(reason => reason.includes('the gate is flaky')), flaky.run.reasons.join('\n'));
  });

  it('applies the flake rule to a pass from the turbo cache on a hash that failed', async () => {
    setMode('beta:unit', 'fail');
    await certify();
    setMode('beta:unit', 'pass');
    setCached('beta:unit');
    const replayed = await certify();
    assert.equal(replayed.run.gates[1].source, 'cached');
    assert.equal(replayed.run.gates[1].status, 'flaky', 'Fix: give a cached pass the status of statusAfterRun, as an executed pass gets.');
    assert.notEqual(replayed.exitCode, 0);
    assert.deepEqual(record().results['beta:unit'].h1, { pass: 1, fail: 1, lastRunAt: replayed.run.startedAt });
  });

  it('keeps the failure of a run that ends in the middle, so that a later pass on the same hash is flaky', async () => {
    setMode('alpha', 'fail');
    setMode('beta:unit', 'kill-parent');
    const killed = certifyInChild();
    assert.equal(killed.signal, 'SIGKILL', `${killed.stdout}${killed.stderr}`);
    assert.ok(existsSync(path.join(directory, 'certification', 'record.json')), 'Fix: write the record after each gate.');
    const saved = record();
    assert.equal(saved.runs.length, 1);
    assert.equal(saved.runs[0].finished, false);
    assert.equal(saved.runs[0].state, 'stopped');
    assert.deepEqual(saved.runs[0].gates.map(gate => `${gate.name}=${gate.status}`), ['alpha=fail']);
    assert.ok(existsSync(lockPath()), 'Fix: keep the lock of a run that ends with SIGKILL, because no other run may remove it.');
    rmSync(lockPath());

    setMode('alpha', 'pass');
    setMode('beta:unit', 'pass');
    const later = await certify();
    assert.equal(later.run.gates[0].status, 'flaky', later.lines.join('\n'));
    assert.notEqual(later.exitCode, 0);
    assert.equal(record().runs[1].finished, true);
  });

  it('refuses a second run while the first holds the lock, and lets the first run end and record its results', async () => {
    setMode('alpha', 'wait');
    const first = certify();
    await waitFor(() => ran('alpha'), 'the first run to start the gate alpha');
    const holder = JSON.parse(readFileSync(lockPath(), 'utf8')) as { pid: number; startedAt: string };
    await assert.rejects(runCertify(options()), (error: Error) => {
      assert.equal(error.message, liveRefusal(process.pid, holder.startedAt));
      return true;
    }, 'Fix: take the lock certify.lock in runCertify before the record is read.');
    writeFileSync(path.join(directory, 'release-alpha'), 'yes');
    const outcome = await first;
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    const saved = record();
    assert.equal(saved.runs.length, 1);
    assert.equal(saved.runs[0].finished, true);
    assert.equal(readdirSync(path.join(directory, 'certification', 'logs')).length, 1);
    assert.equal(existsSync(lockPath()), false, 'Fix: release the lock at the end of the run.');
  });

  it('refuses a lock of a live certify run with exit code 1, names the lock file, and keeps the lock', async () => {
    await assertLockRefusal(`${JSON.stringify({ pid: process.pid, startedAt: LOCK_START })}\n`, liveRefusal(process.pid, LOCK_START));
  });

  it('refuses a lock whose process id belongs to another live process, and names the lock file to remove', async () => {
    await assertLockRefusal(`${JSON.stringify({ pid: 1, startedAt: LOCK_START })}\n`, liveRefusal(1, LOCK_START));
  });

  it('refuses a lock whose process does not exist, does not take it over, and keeps the lock', async () => {
    await assertLockRefusal(
      JSON.stringify({ pid: 999999, startedAt: LOCK_START }),
      `certify cannot start, because the lock certification/certify.lock names the process 999999, which started at ${LOCK_START}, and that process does not exist, so its run ended without a release of the lock. Fix: remove certification/certify.lock, and run npm run certify again.`
    );
  });

  it('refuses a lock that does not parse, and keeps the lock', async () => {
    await assertLockRefusal('not a lock', 'certify cannot start, because the lock certification/certify.lock holds no valid process id and start time. Fix: remove certification/certify.lock, and run npm run certify again.');
  });

  it('releases the lock when the run throws', async () => {
    await assert.rejects(certify(false, FAKE_GATES, { ...fakeHost, tree: () => { throw new Error('git is gone. Fix: install git.'); } }), /git is gone/);
    assert.equal(existsSync(lockPath()), false, 'Fix: release the lock in a finally block.');
  });

  it('releases the lock and ends the gate on SIGTERM, and keeps the run as not finished', async () => {
    setMode('alpha', 'hang');
    const child = spawn(process.execPath, driverArgs(FAKE_GATES), { env: childEnv(), stdio: 'ignore' });
    const exited = new Promise<number | null>(resolve => child.on('exit', code => resolve(code)));
    await waitFor(() => existsSync(path.join(directory, 'pid-alpha')), 'the child run to start the gate alpha');
    const gatePid = pidFrom('pid-alpha');
    try {
      child.kill('SIGTERM');
      assert.equal(await exited, 143, 'Fix: exit with 128 plus the signal number after the release.');
      assert.equal(existsSync(lockPath()), false, 'Fix: release the lock on a signal.');
      await waitFor(() => !processExists(gatePid), 'the gate process to end after the signal', SIGNAL_END_MS);
      assert.equal(existsSync(path.join(directory, 'ended-alpha')), false, 'Fix: send the signal to the gate, so that the gate does not run to its end.');
      assert.equal(record().runs[0].finished, false);
    } finally {
      killLeftOver([gatePid]);
    }
  });

  it('ends the gate and each process that the gate started on SIGINT', async () => {
    setMode('alpha', 'hang-tree');
    const child = spawn(process.execPath, driverArgs(FAKE_GATES), { env: childEnv(), stdio: 'ignore' });
    const exited = new Promise<number | null>(resolve => child.on('exit', code => resolve(code)));
    await waitFor(() => existsSync(path.join(directory, 'grandchild-alpha')), 'the gate alpha to start its own child process');
    const gatePid = pidFrom('pid-alpha');
    const grandchildPid = pidFrom('grandchild-alpha');
    try {
      child.kill('SIGINT');
      assert.equal(await exited, 130, 'Fix: exit with 128 plus the signal number after the release.');
      assert.equal(existsSync(lockPath()), false, 'Fix: release the lock on a signal.');
      await waitFor(() => !processExists(gatePid), 'the gate process to end after the signal', SIGNAL_END_MS);
      await waitFor(() => !processExists(grandchildPid), 'the child process of the gate to end after the signal', SIGNAL_END_MS);
    } finally {
      killLeftOver([gatePid, grandchildPid]);
    }
  });

  it('gives pass to a pass on a new hash after a failure', async () => {
    setMode('beta:unit', 'fail');
    await certify();
    setMode('beta:unit', 'pass');
    setHash('beta:unit', 'h2');
    const outcome = await certify();
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.equal(outcome.run.gates[1].status, 'pass');
  });

  it('stops at the first gate that does not pass by default, and does not start the later gates', async () => {
    setMode('beta:unit', 'fail');
    const outcome = await certify();
    assert.deepEqual(statuses(outcome), ['alpha=pass', 'beta:unit=fail', 'gamma=not-run']);
    assert.equal(ran('gamma'), false, 'Fix: start no gate after the first gate that does not pass, unless --keep-going is on.');
    assert.ok(outcome.run.reasons.some(reason => reason.includes('"gamma" did not run')), outcome.run.reasons.join('\n'));
  });

  it('runs each gate with keep-going', async () => {
    setMode('alpha', 'fail');
    setMode('beta:unit', 'fail');
    const outcome = await certify(true);
    assert.deepEqual(statuses(outcome), ['alpha=fail', 'beta:unit=fail', 'gamma=pass']);
    assert.equal(ran('gamma'), true);
    assert.notEqual(outcome.exitCode, 0);
  });

  it('stops on a todo test and on a dirty tree', async () => {
    setMode('beta:unit', 'todo');
    const todo = await certify();
    assert.equal(todo.run.state, 'stopped');
    assert.ok(todo.run.reasons.some(reason => reason.includes('holds 1 todo tests')), todo.run.reasons.join('\n'));

    setMode('beta:unit', 'pass');
    tree = { commit: 'c1', clean: false, changes: ['notes.txt'] };
    const dirty = await certify();
    assert.equal(dirty.run.state, 'stopped');
    assert.equal(dirty.run.tree, 'dirty');
    assert.notEqual(dirty.exitCode, 0);
  });

  it('gives a commit in the middle of a run its own reason with both commits, and does not certify', async () => {
    const trees = [{ commit: 'c1', clean: true, changes: [] }, { commit: 'c2', clean: true, changes: [] }];
    const outcome = await certify(false, FAKE_GATES, { ...fakeHost, tree: () => trees.shift() ?? tree });
    assert.notEqual(outcome.exitCode, 0);
    assert.deepEqual(outcome.run.reasons, ['The commit changed in the run, from c1 to c2, so the gate results do not belong to one commit. Fix: make no commit while certify runs, and run npm run certify again.']);
  });

  it('refuses a corrupt record and a record with no results before a gate runs, and keeps the file', async () => {
    const recordPath = path.join(directory, 'certification', 'record.json');
    mkdirSync(path.dirname(recordPath), { recursive: true });
    for (const [text, problem] of [['{"version":1,', 'it is not valid JSON'], ['{"version":1,"runs":[]}', 'it has no results object']]) {
      writeFileSync(recordPath, text);
      await assert.rejects(certify(), (error: Error) => {
        assert.ok(error.message.startsWith(`certify cannot read the record certification/record.json, because ${problem}`), error.message);
        assert.match(error.message, /Fix: move certification\/record\.json to another path, such as certification\/record\.json\.old, and run npm run certify again\.$/);
        return true;
      });
      assert.equal(ran('alpha'), false, 'Fix: check the record before the first gate runs.');
      assert.equal(readFileSync(recordPath, 'utf8'), text, 'Fix: do not change the record file of the user.');
    }
  });

  it('gives a read error of the record its own text with the system error code, and runs no gate', async () => {
    const recordPath = path.join(directory, 'certification', 'record.json');
    mkdirSync(recordPath, { recursive: true });
    await assert.rejects(certify(), (error: Error) => {
      assert.equal(error.message, 'certify cannot read the record certification/record.json, because the read failed with the system error EISDIR. Fix: make certification/record.json a file that your user can read and write, or move it to another path, such as certification/record.json.old, and run npm run certify again.');
      return true;
    });
    assert.equal(ran('alpha'), false, 'Fix: check the record before the first gate runs.');
  });

  it('removes the temp files of the record that an earlier run left, and keeps other files', async () => {
    const certification = path.join(directory, 'certification');
    mkdirSync(certification, { recursive: true });
    for (const name of ['record.json.99999.tmp', 'record.json.1.tmp', 'notes.tmp']) writeFileSync(path.join(certification, name), '{');
    const outcome = await certify();
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.deepEqual(readdirSync(certification).filter(name => name.endsWith('.tmp')), ['notes.tmp'], 'Fix: remove each record.json.<pid>.tmp when the run holds the lock.');
  });

  it('reports a spent failure budget after 3 failures in sequence', async () => {
    setMode('alpha', 'fail');
    for (const attempt of [1, 2]) {
      const outcome = await certify();
      assert.ok(!outcome.run.reasons.some(reason => reason.includes('budget')), `attempt ${attempt}: ${outcome.run.reasons.join('\n')}`);
    }
    const third = await certify();
    assert.ok(third.run.reasons.some(reason => reason.includes('failed in 3 runs in sequence')), third.run.reasons.join('\n'));
  });

  it('lists a named skip and certifies', async () => {
    const outcome = await certify(false, [...FAKE_GATES, { name: 'delta', mode: 'cached', tests: false, skip: 'no sidecar here' }]);
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.deepEqual(outcome.run.gates.at(-1), { name: 'delta', hash: null, status: 'skipped', source: null, durationMs: 0, skipReason: 'no sidecar here' });
  });

  it('lists a skip from the plan with its reason, and certifies', async () => {
    const host: CertifyHost = { ...fakeHost, plan: gate => (gate.name === 'delta' ? { hash: 'h9', cached: false, skip: 'no list. Fix: write it.' } : fakeHost.plan(gate)) };
    const outcome = await certify(false, [...FAKE_GATES, { name: 'delta', mode: 'always', tests: false }], host);
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.equal(ran('delta'), false, 'Fix: do not run a gate whose plan holds a skip.');
    assert.deepEqual(outcome.run.gates.at(-1), { name: 'delta', hash: 'h9', status: 'skipped', source: null, durationMs: outcome.run.gates.at(-1)?.durationMs, skipReason: 'no list. Fix: write it.' });
    assert.match(outcome.lines.join('\n'), /^skipped delta .*skipped: no list\. Fix: write it\.$/m);
  });

  it('records the sidecar counts of a sidecars gate, and refreshes the sidecars only after a certified run', async () => {
    const refreshed: string[][] = [];
    const host: CertifyHost = { ...fakeHost, certified: async gates => {
      refreshed.push(gates.map(gate => gate.name));
      return ['refreshed sidecar app-one'];
    } };
    const gates: readonly Gate[] = [FAKE_GATES[0], { name: 'sidecars', mode: 'always', tests: false, kind: 'sidecars', certifyOnly: true }];
    const outcome = await certify(false, gates, host);
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.deepEqual(record().runs[0].gates[1].sidecars, [{ name: 'app-one', schemaVersion: '3.1.0', frozenErrors: 2, newErrors: 1, liveChanges: 0, liveErrors: 2, baseline: 'compared' }]);
    assert.match(outcome.lines.join('\n'), /^pass +sidecars .*sidecars: 1 checked, 1 new errors$/m);
    assert.deepEqual(refreshed, [['alpha', 'sidecars']]);
    assert.equal(outcome.lines.at(-1), 'refreshed sidecar app-one');

    setMode('alpha', 'fail');
    const stopped = await certify(true, gates, host);
    assert.equal(stopped.run.state, 'stopped');
    assert.equal(refreshed.length, 1, 'Fix: refresh the sidecars only when the run ends in the state certified.');
  });

  it('removes the logs of runs that leave the record', async () => {
    for (let index = 0; index < 52; index += 1) await certify(false, [FAKE_GATES[0]]);
    const saved = record();
    assert.equal(saved.runs.length, 50);
    const logs = path.join(directory, 'certification', 'logs');
    assert.equal(readdirSync(logs).length, 50);
  });
});

describe('the parser of certify on live node:test output', () => {
  it('reads the counts and names of a real todo fixture', () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', 'tests/data/certify/todo.fixture.ts'], { encoding: 'utf8', env });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}Fix: a todo test must not fail its suite.`);
    assert.deepEqual(parseTestCounts(`${result.stdout}${result.stderr}`), { passed: 1, failed: 0, todo: 3, todoNames: ['waits for the record parser', 'fails and stays a todo', 'runs inside a todo suite'], todoNamesIncludeSuites: false });
  });
});

describe('the turbo host of certify', () => {
  it('gives each gate a hash, also a gate that always executes', () => {
    const host = turboHost(process.cwd());
    for (const gate of GATES) {
      const plan = host.plan(gate);
      assert.match(plan.hash, /^[0-9a-f]{16}$/, `Fix: declare "${gate.name}" as a task in turbo.json.`);
    }
  });

  it('runs turbo with telemetry off, and forces each gate that always executes', () => {
    assert.equal(childEnv().TURBO_TELEMETRY_DISABLED, '1');
    assert.equal(childEnv().NODE_TEST_CONTEXT, undefined);
    const host = turboHost(process.cwd());
    for (const gate of GATES) {
      assert.equal(host.command(gate).args.includes('--force'), gate.mode === 'always', `Fix: pass --force only to the gates that always execute.`);
    }
  });

  it('passes --accept-sidecars only to the sidecars gate, and only when the person asks', () => {
    const plain = turboHost(process.cwd());
    const accepting = turboHost(process.cwd(), { acceptSidecars: true });
    for (const gate of GATES) {
      assert.equal(plain.command(gate).args.includes('--accept-sidecars'), false);
      assert.equal(accepting.command(gate).args.includes('--accept-sidecars'), gate.kind === 'sidecars', `Fix: pass -- --accept-sidecars to "${gate.name}" only when its kind is sidecars.`);
      if (gate.kind === 'sidecars') assert.deepEqual(accepting.command(gate).args.slice(-2), ['--', '--accept-sidecars'], 'Fix: put -- --accept-sidecars at the end of the turbo arguments.');
    }
    assert.ok(GATES.some(gate => gate.kind === 'sidecars'), 'Fix: add the gate check:sidecars with the kind sidecars to GATES.');
  });
});
