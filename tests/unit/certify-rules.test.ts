import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { Gate } from '../../src/scripts/certify-gates';
import {
  earlierResult,
  emptyRecord,
  exitCodeOf,
  failureStreak,
  formatGateLine,
  formatLock,
  gateListProblems,
  isRecordTemp,
  lockContention,
  lockRefusal,
  mergeTrees,
  parseLock,
  parseTestCounts,
  recordProblem,
  recordReadFailure,
  recordRun,
  runReasons,
  shouldStop,
  stateOf,
  statusAfterRun,
  unreadableRecord,
  unfinishedRun,
  type CertifyRecord,
  type CertifyRun,
  type GateResult,
  type GateStatus,
  type ReasonInput,
  type TreeState
} from '../../src/scripts/certify-rules';

const REAL_OUTPUT = readFileSync('tests/data/certify/todo-output.txt', 'utf8');
const CLEAN: TreeState = { commit: 'abc', clean: true, changes: [] };
const FIX_SENTENCE = /Fix: [^\n]+\.$/;
const FIXTURE_COUNTS = { passed: 1, failed: 0, todo: 3, todoNames: ['waits for the record parser', 'fails and stays a todo', 'runs inside a todo suite'], todoNamesIncludeSuites: false };

function gate(name: string, status: GateStatus, hash: string | null = `${name}-hash`): GateResult {
  return { name, hash, status, source: 'executed', durationMs: 10 };
}

function run(startedAt: string, gates: GateResult[], state: CertifyRun['state'] = 'stopped'): CertifyRun {
  return { startedAt, commit: 'abc', tree: 'clean', changes: [], state, reasons: [], gates };
}

function reasonsFor(overrides: Partial<ReasonInput>): string[] {
  return runReasons({ gates: [gate('lint', 'pass')], testGates: new Set(), tree: CLEAN, earlierRuns: [], ...overrides });
}

function statusAfter(record: CertifyRecord, name: string, hash: string, passed: boolean): GateStatus {
  return statusAfterRun(passed, earlierResult(record, name, hash));
}

describe('the flake rule of certify', () => {
  it('gives flaky to a pass on a hash after a failure on the same hash', () => {
    const record = recordRun(emptyRecord(), run('2026-01-01T00:00:00.000Z', [gate('test:unit', 'fail', 'A')]));
    assert.equal(statusAfter(record, 'test:unit', 'A', true), 'flaky', 'Fix: return flaky from statusAfterRun when the record holds a failure on the hash.');
  });

  it('keeps flaky on a later pass from the cache on the same hash', () => {
    let record = recordRun(emptyRecord(), run('2026-01-01T00:00:00.000Z', [gate('test:unit', 'fail', 'A')]));
    record = recordRun(record, run('2026-01-01T00:01:00.000Z', [gate('test:unit', 'flaky', 'A')]));
    assert.equal(statusAfter(record, 'test:unit', 'A', true), 'flaky', 'Fix: keep the failure count of a hash in recordRun after a flaky run.');
  });

  it('gives flaky to a pass after a failure in a run that did not finish', () => {
    const record = recordRun(emptyRecord(), unfinishedRun('2026-01-01T00:00:00.000Z', CLEAN, [gate('test:unit', 'fail', 'A')]));
    assert.equal(record.runs[0].state, 'stopped');
    assert.equal(record.runs[0].finished, false);
    assert.match(record.runs[0].reasons[0], FIX_SENTENCE);
    assert.equal(statusAfter(record, 'test:unit', 'A', true), 'flaky', 'Fix: count the failures of a run that did not finish in recordRun.');
  });

  it('gives pass to a pass on hash B after a failure on hash A', () => {
    const record = recordRun(emptyRecord(), run('2026-01-01T00:00:00.000Z', [gate('test:unit', 'fail', 'A')]));
    assert.equal(statusAfter(record, 'test:unit', 'B', true), 'pass', 'Fix: read the earlier results of the same hash only.');
  });

  it('gives pass to a first pass, and fail to a failure', () => {
    assert.equal(statusAfterRun(true, undefined), 'pass');
    assert.equal(statusAfterRun(false, { pass: 3, fail: 0, lastRunAt: 'x' }), 'fail');
  });

  it('does not let a flaky gate pass', () => {
    const reasons = reasonsFor({ gates: [gate('test:unit', 'flaky', 'A')] });
    assert.equal(stateOf(reasons), 'stopped');
    assert.ok(reasons.some(reason => reason.includes('the gate is flaky')), reasons.join('\n'));
    assert.equal(shouldStop('flaky', false), true, 'Fix: stop at a flaky gate in shouldStop.');
  });
});

describe('the failure budget of certify', () => {
  const failingRuns = (count: number): CertifyRun[] => Array.from({ length: count }, (_, index) => run(`2026-01-0${index + 1}T00:00:00.000Z`, [gate('test:unit', 'fail')]));

  it('spends the budget at 3 failures in sequence', () => {
    const reasons = reasonsFor({ gates: [gate('test:unit', 'fail')], earlierRuns: failingRuns(2) });
    assert.ok(reasons.some(reason => reason.includes('failed in 3 runs in sequence') && reason.includes('ask a person to decide')), reasons.join('\n'));
  });

  it('counts a failure of a run that did not finish', () => {
    const earlierRuns = [...failingRuns(1), unfinishedRun('2026-01-05T00:00:00.000Z', CLEAN, [gate('test:unit', 'fail')])];
    const reasons = reasonsFor({ gates: [gate('test:unit', 'fail')], earlierRuns });
    assert.ok(reasons.some(reason => reason.includes('failed in 3 runs in sequence')), reasons.join('\n'));
  });

  it('keeps the budget at 2 failures in sequence', () => {
    const reasons = reasonsFor({ gates: [gate('test:unit', 'fail')], earlierRuns: failingRuns(1) });
    assert.ok(!reasons.some(reason => reason.includes('budget')), reasons.join('\n'));
  });

  it('starts the count again after a pass', () => {
    assert.equal(failureStreak(['fail', 'fail', 'pass', 'fail', 'fail']), 2);
  });

  it('counts a flaky run, and steps over a run where the gate did not run', () => {
    assert.equal(failureStreak(['fail', 'not-run', undefined, 'flaky', 'fail']), 3);
  });
});

describe('the todo rule of certify', () => {
  it('reads the counts and the todo names from a real node:test summary', () => {
    assert.deepEqual(parseTestCounts(REAL_OUTPUT), FIXTURE_COUNTS);
  });

  it('reads the same summary through the turbo line prefix', () => {
    const prefixed = REAL_OUTPUT.split('\n').map(line => `test:unit: ${line}`).join('\n');
    assert.deepEqual(parseTestCounts(prefixed), FIXTURE_COUNTS);
  });

  it('names only the todo tests, not a todo suite, so that the count of names equals the summary count', () => {
    const counts = parseTestCounts(REAL_OUTPUT);
    assert.ok(!counts?.todoNames.includes('a todo suite'), `Fix: leave the end line of a suite out of the todo names. Received: ${counts?.todoNames.join(', ')}.`);
    assert.equal(counts?.todoNames.length, counts?.todo, 'Fix: name each todo test once, and name no suite.');
  });

  it('names the todo tests and suites when a todo test has subtests, and says so in the reason', () => {
    const output = ['▶ parent todo', '  ✔ child (0.2ms) # TODO', '✔ parent todo (0.5ms) # TODO', 'ℹ tests 2', 'ℹ pass 0', 'ℹ fail 0', 'ℹ todo 2'].join('\n');
    const counts = parseTestCounts(output);
    assert.deepEqual(counts, { passed: 0, failed: 0, todo: 2, todoNames: ['child', 'parent todo'], todoNamesIncludeSuites: true });
    const reasons = reasonsFor({ gates: [{ ...gate('test:unit', 'pass'), tests: counts }], testGates: new Set(['test:unit']) });
    assert.ok(reasons.some(reason => reason.includes('holds 2 todo tests. The todo tests and suites are "child", "parent todo"')), reasons.join('\n'));
  });

  it('gives no counts for output with no summary', () => {
    assert.equal(parseTestCounts('lint: Found 0 warnings and 0 errors.'), undefined);
  });

  it('blocks certified while one todo test stays', () => {
    const counted = { ...gate('test:unit', 'pass'), tests: { passed: 5, failed: 0, todo: 1, todoNames: ['waits for the parser'] } };
    const reasons = reasonsFor({ gates: [counted], testGates: new Set(['test:unit']) });
    assert.equal(stateOf(reasons), 'stopped');
    assert.ok(reasons.some(reason => reason.includes('holds 1 todo tests: "waits for the parser"')), reasons.join('\n'));
  });

  it('blocks certified when a passing test gate prints no summary', () => {
    const reasons = reasonsFor({ gates: [gate('test:unit', 'pass')], testGates: new Set(['test:unit']) });
    assert.ok(reasons.some(reason => reason.includes('printed no node:test summary')), reasons.join('\n'));
  });

  it('certifies a test gate with counts and no todo test', () => {
    const counted = { ...gate('test:unit', 'pass'), tests: { passed: 5, failed: 0, todo: 0, todoNames: [] } };
    assert.deepEqual(reasonsFor({ gates: [counted], testGates: new Set(['test:unit']) }), []);
  });
});

describe('the state of a certify run', () => {
  it('certifies a clean tree where each gate passes', () => {
    const reasons = reasonsFor({ gates: [gate('lint', 'pass'), gate('build', 'pass')] });
    assert.equal(stateOf(reasons), 'certified');
    assert.equal(exitCodeOf('certified'), 0);
  });

  it('stops on a dirty tree, and names each change', () => {
    const reasons = reasonsFor({ tree: { commit: 'abc', clean: false, changes: ['notes.txt'] } });
    assert.equal(stateOf(reasons), 'stopped');
    assert.ok(reasons.some(reason => reason.startsWith('The git tree is not clean (notes.txt)')), reasons.join('\n'));
    assert.equal(exitCodeOf('stopped'), 1);
  });

  it('gives a commit change in the run its own reason, with both commits', () => {
    const tree = mergeTrees(CLEAN, { commit: 'def', clean: true, changes: [] });
    assert.equal(tree.clean, false, 'Fix: give a run whose commit changed a tree that is not clean.');
    const reasons = reasonsFor({ tree });
    assert.deepEqual(reasons, [`The commit changed in the run, from abc to def, so the gate results do not belong to one commit. Fix: make no commit while certify runs, and run npm run certify again.`]);
  });

  it('names the changed files and the commit change when both occur', () => {
    const reasons = reasonsFor({ tree: mergeTrees({ ...CLEAN, clean: false, changes: ['notes.txt'] }, { commit: 'def', clean: true, changes: [] }) });
    assert.ok(reasons.some(reason => reason.startsWith('The commit changed in the run, from abc to def')), reasons.join('\n'));
    assert.ok(reasons.some(reason => reason.startsWith('The git tree is not clean (notes.txt)')), reasons.join('\n'));
  });

  it('certifies with a named skip, and lists the skip', () => {
    const skipped: GateResult = { name: 'sidecars', hash: null, status: 'skipped', source: null, durationMs: 0, skipReason: 'no sidecar on this machine' };
    assert.deepEqual(reasonsFor({ gates: [gate('lint', 'pass'), skipped] }), []);
    assert.match(formatGateLine(skipped), /skipped: no sidecar on this machine/);
  });

  it('stops on a skip with no reason', () => {
    const skipped: GateResult = { name: 'sidecars', hash: null, status: 'skipped', source: null, durationMs: 0, skipReason: ' ' };
    assert.equal(stateOf(reasonsFor({ gates: [skipped] })), 'stopped');
    const gates: Gate[] = [{ name: 'sidecars', mode: 'cached', tests: false, skip: '' }];
    assert.ok(gateListProblems(gates).some(problem => problem.includes('is skipped with no reason')));
  });

  it('stops on a failed gate and on each gate that did not run', () => {
    const reasons = reasonsFor({ gates: [gate('lint', 'fail'), gate('build', 'not-run')] });
    assert.ok(reasons.some(reason => reason.startsWith('The gate "lint" failed')), reasons.join('\n'));
    assert.ok(reasons.some(reason => reason.includes('"build" did not run')), reasons.join('\n'));
  });

  it('stops at the first gate that does not pass, unless keep-going is on', () => {
    for (const status of ['fail', 'flaky'] as const) {
      assert.equal(shouldStop(status, false), true);
      assert.equal(shouldStop(status, true), false);
    }
    assert.equal(shouldStop('pass', false), false);
    assert.equal(shouldStop('skipped', false), false);
  });

  it('ends each reason with a Fix: sentence', () => {
    const counted = { ...gate('test:unit', 'flaky'), tests: { passed: 5, failed: 0, todo: 1, todoNames: ['x'] } };
    const reasons = [
      ...reasonsFor({
        gates: [gate('lint', 'fail'), counted, gate('test:guards', 'pass'), gate('build', 'not-run'), { name: 'z', hash: null, status: 'skipped', source: null, durationMs: 0 }],
        testGates: new Set(['test:unit', 'test:guards']),
        tree: { commit: 'abc', clean: false, changes: ['a'], commitAfter: 'def' },
        earlierRuns: [run('2026-01-01T00:00:00.000Z', [gate('lint', 'fail')]), run('2026-01-02T00:00:00.000Z', [gate('lint', 'fail')])]
      }),
      ...gateListProblems([{ name: '', mode: 'cached', tests: false }, { name: 'a', mode: 'cached', tests: false }, { name: 'a', mode: 'cached', tests: false, skip: '' }])
    ];
    assert.ok(reasons.length >= 10, reasons.join('\n'));
    for (const reason of reasons) assert.match(reason, FIX_SENTENCE);
  });
});

describe('the certify record', () => {
  it('keeps the last 50 runs and the results of their hashes only', () => {
    let record = emptyRecord();
    for (let index = 0; index < 55; index += 1) {
      record = recordRun(record, run(new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(), [gate('lint', 'pass', `hash-${index}`)]));
    }
    assert.equal(record.runs.length, 50);
    assert.equal(record.runs[0].gates[0].hash, 'hash-5');
    assert.deepEqual(Object.keys(record.results.lint).length, 50);
    assert.equal(record.results.lint['hash-4'], undefined);
  });

  it('keeps the last certified run after later stopped runs', () => {
    const certified = run('2026-01-01T00:00:00.000Z', [gate('lint', 'pass')], 'certified');
    let record = recordRun(emptyRecord(), certified);
    record = recordRun(record, run('2026-01-02T00:00:00.000Z', [gate('lint', 'fail')]));
    assert.equal(record.lastCertified?.startedAt, certified.startedAt);
  });

  it('counts no result for a gate that did not run or that has no hash', () => {
    const record = recordRun(emptyRecord(), run('2026-01-01T00:00:00.000Z', [gate('lint', 'not-run'), gate('build', 'fail', null)]));
    assert.deepEqual(record.results, {});
  });

  it('accepts an empty record and a record with runs and results', () => {
    assert.equal(recordProblem(emptyRecord()), undefined);
    const record = recordRun(emptyRecord(), run('2026-01-01T00:00:00.000Z', [gate('lint', 'fail', 'A')], 'certified'));
    assert.equal(recordProblem(JSON.parse(JSON.stringify(record))), undefined);
  });

  it('names the problem of a record of another shape, before a gate runs', () => {
    const cases: Array<[unknown, string]> = [
      [[], 'it is not a JSON object'],
      [{ version: 2, runs: [], results: {}, lastCertified: null }, 'it has the version 2'],
      [{ version: 1, results: {}, lastCertified: null }, 'it has no runs list'],
      [{ version: 1, runs: [], lastCertified: null }, 'it has no results object'],
      [{ version: 1, runs: [{ startedAt: 'x', commit: 'c', state: 'stopped', reasons: [], gates: [{ name: 'lint', hash: null, status: 'odd' }] }], results: {}, lastCertified: null }, 'gate 0 of run 0 has the unknown status "odd"'],
      [{ version: 1, runs: [], results: { lint: { A: { pass: 1 } } }, lastCertified: null }, 'the result of "lint" on the hash A has no pass count, fail count, and lastRunAt'],
      [{ version: 1, runs: [], results: {}, lastCertified: { startedAt: 'x' } }, 'lastCertified has no commit']
    ];
    for (const [value, problem] of cases) assert.equal(recordProblem(value), problem, `Fix: report "${problem}" from recordProblem.`);
  });

  it('names the file and ends the refusal of a record with a Fix: sentence', () => {
    const message = unreadableRecord('certification/record.json', 'it has the version 2');
    assert.ok(message.includes('certification/record.json'), message);
    assert.match(message, /Fix: move certification\/record\.json to another path, such as certification\/record\.json\.old, and run npm run certify again\.$/);
  });
});

describe('the record files of certify', () => {
  it('names the system error code and the file in a read failure, and ends it with a Fix: sentence', () => {
    const message = recordReadFailure('certification/record.json', 'EACCES');
    assert.ok(message.includes('the system error EACCES'), message);
    assert.match(message, /Fix: make certification\/record\.json a file that your user can read and write, or move it to another path, such as certification\/record\.json\.old, and run npm run certify again\.$/);
  });

  it('matches only the temp files of the record', () => {
    for (const name of ['record.json.123.tmp', 'record.json.1.tmp']) assert.equal(isRecordTemp(name), true, `Fix: match ${name} as a temp file of the record.`);
    for (const name of ['record.json', 'record.json.tmp', 'record.json.abc.tmp', 'certify.lock.123.tmp', 'xrecord.json.1.tmp']) assert.equal(isRecordTemp(name), false, `Fix: do not match ${name} as a temp file of the record.`);
  });
});

describe('the lock of certify', () => {
  it('writes and reads the process id and the start time', () => {
    const holder = { pid: 4321, startedAt: '2026-01-01T00:00:00.000Z' };
    assert.deepEqual(parseLock(formatLock(holder)), holder);
  });

  it('reads no holder from a lock with no valid process id', () => {
    for (const text of ['', '{', '{"pid":0,"startedAt":"x"}', '{"pid":-1,"startedAt":"x"}', '{"pid":"12","startedAt":"x"}', '{"pid":12}']) {
      assert.equal(parseLock(text), undefined, `Fix: read no holder from ${JSON.stringify(text)}.`);
    }
  });

  it('names the live process, the start time, and the lock file in the refusal, and tells to remove the lock only when no run is in progress', () => {
    const refusal = lockRefusal('certification/certify.lock', { pid: 4321, startedAt: '2026-01-01T00:00:00.000Z' }, true);
    assert.equal(refusal, 'certify cannot start, because the process 4321, which started at 2026-01-01T00:00:00.000Z, holds the lock certification/certify.lock. Fix: wait for the process 4321 to end, or, if no certify run is in progress, remove certification/certify.lock, and run npm run certify again.');
    assert.match(lockContention('certification/certify.lock'), FIX_SENTENCE);
  });

  it('says that the process of a dead lock does not exist, and tells to remove the lock file', () => {
    const refusal = lockRefusal('certification/certify.lock', { pid: 4321, startedAt: '2026-01-01T00:00:00.000Z' }, false);
    assert.equal(refusal, 'certify cannot start, because the lock certification/certify.lock names the process 4321, which started at 2026-01-01T00:00:00.000Z, and that process does not exist, so its run ended without a release of the lock. Fix: remove certification/certify.lock, and run npm run certify again.');
  });

  it('names the lock file of a lock that does not parse, and tells to remove it', () => {
    for (const alive of [true, false]) {
      assert.equal(lockRefusal('certification/certify.lock', undefined, alive), 'certify cannot start, because the lock certification/certify.lock holds no valid process id and start time. Fix: remove certification/certify.lock, and run npm run certify again.');
    }
  });
});
