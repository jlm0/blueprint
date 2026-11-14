import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { childEnv } from '../../src/scripts/certify-runner';
import { runMutate } from '../../src/scripts/mutation-run';
import { ACCEPTED_LIST_FILE, SURVIVORS_FILE, type AcceptedEntry, type SurvivorRecord } from '../../src/scripts/mutation-rules';

const REPO = process.cwd();
const FIXTURE = 'tests/data/mutation/project';
const FIX_END = /Fix: [^\n]+\.$/;

let root: string;

function writeAccepted(entries: readonly AcceptedEntry[]): void {
  writeFileSync(path.join(root, ACCEPTED_LIST_FILE), `${JSON.stringify({ accepted: entries }, null, 2)}\n`);
}

function readSurvivors(): SurvivorRecord[] {
  return (JSON.parse(readFileSync(path.join(root, SURVIVORS_FILE), 'utf8')) as { survivors: SurvivorRecord[] }).survivors;
}

function entryOf({ status: _status, lineNumber: _line, accepted: _accepted, ...key }: SurvivorRecord): AcceptedEntry {
  return { ...key, reason: 'The fixture accepts this survivor on purpose.' };
}

async function mutate(): Promise<{ exitCode: number; lines: string[] }> {
  return runMutate({ root, files: [], all: true, concurrency: 2, print: () => {} });
}

describe('npm run mutate on a fixture project with real Stryker', () => {
  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'blueprint-mutate-'));
    cpSync(path.join(REPO, FIXTURE), root, { recursive: true });
    cpSync(path.join(REPO, 'tests/support/no-external-work.ts'), path.join(root, 'tests/support/no-external-work.ts'));
    symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    writeAccepted([]);
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('fails on a survivor with a Fix: text and a non-zero exit code', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', path.join(REPO, 'src/scripts/mutate.ts'), '--all', '--concurrency', '2'], { cwd: root, env: childEnv(), encoding: 'utf8' });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /^mutate src\/core\/clamp\.ts: \d+ mutants; \d+ killed, [1-9]\d* survived/m);
    assert.match(result.stdout, /^mutate src\/core\/sign\.ts: \d+ mutants; \d+ killed, 0 survived, 0 no coverage/m);
    const problems = result.stdout.split('\n').filter(line => line.startsWith('- Survived: src/core/clamp.ts:'));
    assert.ok(problems.length > 0, result.stdout);
    for (const problem of problems) assert.match(problem, FIX_END);
    assert.ok(readSurvivors().every(survivor => survivor.file === 'src/core/clamp.ts' && !survivor.accepted));
  });

  it('reuses each result on a second run with no change', async () => {
    const outcome = await mutate();
    const line = outcome.lines.find(entry => entry.startsWith('mutate src/core/clamp.ts:')) ?? '';
    const [, mutants, reused] = /: (\d+) mutants; .*; (\d+) reused;/.exec(line) ?? [];
    assert.ok(Number(mutants) > 0, line);
    assert.equal(reused, mutants, line);
    assert.equal(outcome.exitCode, 1);
  });

  it('passes when the accepted list names each survivor', async () => {
    writeAccepted(readSurvivors().map(entryOf));
    const outcome = await mutate();
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.match(outcome.lines.join('\n'), /^mutate total: 2 files; .*; ([1-9]\d*) survivors, 0 not accepted, 0 stale entries;/m);
  });

  it('fails on a stale entry that matches no mutant', async () => {
    const entries = readSurvivors().map(entryOf);
    writeAccepted([...entries, { ...entries[0], original: 'value === high', replacement: 'true' }]);
    const outcome = await mutate();
    assert.equal(outcome.exitCode, 1);
    const stale = outcome.lines.filter(line => line.includes('matches no mutant of this run'));
    assert.equal(stale.length, 1, outcome.lines.join('\n'));
    assert.match(stale[0], FIX_END);
  });
});
