import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkSidecars, migrateDryRun, type MigrateDryRun, type SidecarCheckOutcome } from '../../src/scripts/sidecar-check';
import { errorDigests, type SidecarBaseline } from '../../src/scripts/sidecar-rules';
import { baselinePath, frozenCopyPath, sidecarPlanInputs, sidecarStore } from '../../src/scripts/sidecar-store';

const FIX_END = /Fix: [^\n]+\.$/;
const SOURCES = {
  mira: 'fixtures/valid/mira-ai/design/blueprint',
  older: 'tests/data/migrations/2.0.0-to-3.0.0/input'
} as const;

let root: string;

function fileHashes(directory: string, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = `${prefix}${entry.name}`;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return fileHashes(full, `${relative}/`);
    return [`${relative} ${createHash('sha256').update(readFileSync(full)).digest('hex')}`];
  }).sort();
}

function writeList(sidecars: ReadonlyArray<{ name: string; path: string }>): void {
  writeFileSync(path.join(root, 'certify.local.json'), JSON.stringify({ sidecars }));
}

function liveHashes(): Record<string, string[]> {
  return Object.fromEntries(Object.keys(SOURCES).map(name => [name, fileHashes(path.join(root, 'live', name))]));
}

function readBaseline(name: string): SidecarBaseline {
  return JSON.parse(readFileSync(baselinePath(sidecarStore(root), name), 'utf8')) as SidecarBaseline;
}

async function check(accept = false, dryRun?: MigrateDryRun): Promise<SidecarCheckOutcome & { lines: string[] }> {
  const lines: string[] = [];
  const outcome = await checkSidecars({ root, store: sidecarStore(root), accept, print: line => lines.push(line), ...(dryRun === undefined ? {} : { dryRun }) });
  return { ...outcome, lines };
}

function outcomes(outcome: SidecarCheckOutcome): string[] {
  return outcome.summaries.map(summary => `${summary.name}=${summary.baseline}:${summary.newErrors}`);
}

describe('the sidecar gate on fake sidecars', () => {
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'blueprint-sidecar-gate-'));
    for (const [name, source] of Object.entries(SOURCES)) cpSync(source, path.join(root, 'live', name), { recursive: true });
    writeList(Object.keys(SOURCES).map(name => ({ name, path: `live/${name}` })));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('gives a named skip with a Fix: sentence when no list exists', async () => {
    rmSync(path.join(root, 'certify.local.json'));
    const outcome = await check();
    assert.equal(outcome.decision.status, 'skipped');
    assert.ok(outcome.decision.status === 'skipped' && FIX_END.test(outcome.decision.reason), 'Fix: end the skip reason with a Fix: sentence.');
    assert.equal(existsSync(sidecarStore(root)), false, 'Fix: write no frozen copy when no list exists.');
    assert.match(sidecarPlanInputs(root).skip ?? '', /certify\.local\.json does not exist/);
  });

  it('makes a baseline on the first run, compares on the second run, and changes no live file', async () => {
    const before = liveHashes();
    const first = await check();
    assert.deepEqual(first.decision, { status: 'pass' }, first.lines.join('\n'));
    assert.deepEqual(outcomes(first), ['mira=made:0', 'older=made:0']);
    assert.ok(first.lines.every(line => line.endsWith('baseline made')), first.lines.join('\n'));
    const made = readBaseline('older');
    assert.ok(made.errors > 0, 'The older fixture needs errors after a dry run. Fix: pick a migration input with validation errors.');
    const hashBefore = sidecarPlanInputs(root).digest;

    const second = await check();
    assert.deepEqual(second.decision, { status: 'pass' }, second.lines.join('\n'));
    assert.deepEqual(outcomes(second), ['mira=compared:0', 'older=compared:0']);
    assert.deepEqual(readBaseline('older'), made, 'Fix: keep the baseline unchanged on a run that compares.');
    assert.equal(sidecarPlanInputs(root).digest, hashBefore, 'Fix: keep the frozen copies unchanged on a run that compares.');
    assert.deepEqual(liveHashes(), before, 'Fix: run the dry run only on a temp copy of each sidecar.');
  });

  it('gives the same digests on two runs of one frozen copy', async () => {
    await check();
    const frozen = frozenCopyPath(sidecarStore(root), 'older');
    const runs = [];
    for (const copy of ['copy-a', 'nested/copy-b']) {
      const target = path.join(root, copy);
      cpSync(frozen, target, { recursive: true });
      const run = await migrateDryRun(target);
      runs.push(errorDigests(run.errors, [target]));
    }
    assert.ok(runs[0].length > 0);
    assert.deepEqual(runs[0], runs[1], 'Fix: replace the temp folder path in each error before the hash.');
    assert.deepEqual(runs[0], readBaseline('older').digests);
  });

  it('fails on a digest that the baseline lacks, and passes after --accept-sidecars with the new baseline', async () => {
    await check();
    const file = baselinePath(sidecarStore(root), 'older');
    const full = readBaseline('older');
    writeFileSync(file, JSON.stringify({ ...full, digests: full.digests.slice(1) }));
    const before = liveHashes();

    const failed = await check();
    assert.equal(failed.decision.status, 'fail');
    assert.deepEqual(outcomes(failed), ['mira=compared:0', 'older=compared:1']);
    assert.ok(failed.decision.status === 'fail' && failed.decision.problems.some(problem => problem.includes('"older"') && problem.includes('--accept-sidecars') && FIX_END.test(problem)), JSON.stringify(failed.decision));
    assert.ok(failed.lines.some(line => line.startsWith('new error in older: ')), 'Fix: print the text of each new error, so that the gate log holds it.');

    const accepted = await check(true);
    assert.deepEqual(accepted.decision, { status: 'pass' }, accepted.lines.join('\n'));
    assert.deepEqual(outcomes(accepted), ['mira=accepted:0', 'older=accepted:0']);
    assert.deepEqual(readBaseline('older'), full, 'Fix: store the baseline of the live sidecar on --accept-sidecars.');

    const after = await check();
    assert.deepEqual(after.decision, { status: 'pass' }, after.lines.join('\n'));
    assert.deepEqual(liveHashes(), before);
  });

  it('fails when the operation gives one more error on the frozen copy', async () => {
    await check();
    const extra: MigrateDryRun = async project => {
      const run = await migrateDryRun(project);
      return { ...run, errors: [...run.errors, `${project}/screens.json: a new rule. Fix: obey it.`] };
    };
    const failed = await check(false, extra);
    assert.equal(failed.decision.status, 'fail');
    assert.deepEqual(outcomes(failed), ['mira=compared:1', 'older=compared:1']);
    assert.ok(failed.lines.includes('new error in mira: <sidecar>/screens.json: a new rule. Fix: obey it.'), failed.lines.join('\n'));
  });

  it('fails with a Fix: sentence on a path with no manifest.json', async () => {
    writeList([{ name: 'mira', path: 'live/mira' }, { name: 'gone', path: 'live/gone' }]);
    const outcome = await check();
    assert.equal(outcome.decision.status, 'fail');
    assert.ok(outcome.decision.status === 'fail' && outcome.decision.problems.length === 1 && outcome.decision.problems[0].includes('"gone"') && FIX_END.test(outcome.decision.problems[0]), JSON.stringify(outcome.decision));
    assert.deepEqual(outcomes(outcome), ['mira=made:0']);
  });

  it('fails with a Fix: sentence on a list that does not parse', async () => {
    writeFileSync(path.join(root, 'certify.local.json'), '{ "sidecars": ');
    const outcome = await check();
    assert.ok(outcome.decision.status === 'fail' && FIX_END.test(outcome.decision.problems[0]), JSON.stringify(outcome.decision));
  });
});
