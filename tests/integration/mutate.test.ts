import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { childEnv } from '../../src/scripts/certify-runner';
import { runMutate } from '../../src/scripts/mutation-run';
import { ACCEPTED_LIST_FILE, MUTATION_ROOT, SURVIVORS_FILE, parseMutationTotal, type AcceptedEntry, type SurvivorRecord } from '../../src/scripts/mutation-rules';

const REPO = process.cwd();
const FIXTURE = 'tests/data/mutation/project';
const MUTATE_SCRIPT = path.join(REPO, 'src/scripts/mutate.ts');
const LOCK = `${MUTATION_ROOT}/mutate.lock`;
const FAKE_RECORD = '.blueprint-artifacts/fake-stryker.json';
const FAKE_HANG = '.blueprint-artifacts/fake-stryker-hang';
const FIX_END = /Fix: [^\n]+\.$/;
const GIT_IDENTITY: readonly string[] = ['-c', 'user.name=mutate-test', '-c', 'user.email=mutate-test@example.invalid', '-c', 'commit.gpgsign=false'];
const FAKE_STRYKER = [
  "const fs = require('node:fs');",
  "const config = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));",
  `fs.writeFileSync(${JSON.stringify(FAKE_RECORD)}, JSON.stringify({ lock: fs.existsSync(${JSON.stringify(LOCK)}) }));`,
  `if (fs.existsSync(${JSON.stringify(FAKE_HANG)})) setTimeout(() => {}, 30000);`,
  "else fs.writeFileSync(config.jsonReporter.fileName, '{\"files\": ');",
  ''
].join('\n');

const folders: string[] = [];

function temporaryFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'blueprint-mutate-'));
  folders.push(folder);
  return folder;
}

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', [...GIT_IDENTITY, ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `"git ${args.join(' ')}" failed: ${result.stderr} Fix: make git available to the integration suite.`);
  return result.stdout.trim();
}

function writeAcceptedIn(root: string, entries: readonly AcceptedEntry[]): void {
  writeFileSync(path.join(root, ACCEPTED_LIST_FILE), `${JSON.stringify({ accepted: entries }, null, 2)}\n`);
}

function createProject(top: string, stryker: 'real' | 'fake' = 'real', folder = '.'): string {
  const root = path.join(top, folder);
  cpSync(path.join(REPO, FIXTURE), root, { recursive: true });
  cpSync(path.join(REPO, 'tests/support/no-external-work.ts'), path.join(root, 'tests/support/no-external-work.ts'));
  if (stryker === 'real') {
    symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  } else {
    const bin = path.join(root, 'node_modules/@stryker-mutator/core/bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'stryker.js'), FAKE_STRYKER);
    symlinkSync(path.join(REPO, 'node_modules/tsx'), path.join(root, 'node_modules/tsx'), 'dir');
  }
  writeAcceptedIn(root, []);
  writeFileSync(path.join(top, '.gitignore'), 'node_modules\n.blueprint-artifacts\n');
  git(top, ['init', '-q']);
  git(top, ['add', '.']);
  git(top, ['commit', '-q', '-m', 'fixture']);
  return root;
}

function targetFiles(lines: readonly string[]): string[] {
  return lines.map(line => /^mutate (src\/core\/[^:]+):/.exec(line)?.[1]).filter((file): file is string => file !== undefined).sort();
}

after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

describe('npm run mutate on a fixture project with real Stryker', () => {
  let root: string;

  function readSurvivors(): SurvivorRecord[] {
    return (JSON.parse(readFileSync(path.join(root, SURVIVORS_FILE), 'utf8')) as { survivors: SurvivorRecord[] }).survivors;
  }

  function entryOf({ status: _status, lineNumber: _line, accepted: _accepted, ...key }: SurvivorRecord): AcceptedEntry {
    return { ...key, reason: 'The fixture accepts this survivor on purpose.' };
  }

  async function mutate(): Promise<{ exitCode: number; lines: string[] }> {
    return runMutate({ root, files: [], all: true, concurrency: 2, print: () => {} });
  }

  before(() => {
    root = createProject(temporaryFolder());
  });

  it('fails on a survivor with a Fix: text and a non-zero exit code', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', MUTATE_SCRIPT, '--all', '--concurrency', '2'], { cwd: root, env: childEnv(), encoding: 'utf8' });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /^mutate src\/core\/clamp\.ts: \d+ mutants; \d+ killed, [1-9]\d* survived/m);
    assert.match(result.stdout, /^mutate src\/core\/sign\.ts: \d+ mutants; \d+ killed, 0 survived, 0 no coverage/m);
    const problems = result.stdout.split('\n').filter(line => line.startsWith('- Survived: src/core/clamp.ts:'));
    assert.ok(problems.length > 0, result.stdout);
    for (const problem of problems) assert.match(problem, FIX_END);
    assert.ok(readSurvivors().every(survivor => survivor.file === 'src/core/clamp.ts' && !survivor.accepted));
    assert.equal(existsSync(path.join(root, LOCK)), false, `The run left ${LOCK}. Fix: remove the lock at the end of each run.`);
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
    writeAcceptedIn(root, readSurvivors().map(entryOf));
    const outcome = await mutate();
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.match(outcome.lines.join('\n'), /^mutate total: 2 files; .*; ([1-9]\d*) survivors, 0 not accepted, 0 stale entries;/m);
  });

  it('fails on a stale entry that matches no mutant', async () => {
    const entries = readSurvivors().map(entryOf);
    writeAcceptedIn(root, [...entries, { ...entries[0], original: 'value === high', replacement: 'true' }]);
    const outcome = await mutate();
    assert.equal(outcome.exitCode, 1);
    const stale = outcome.lines.filter(line => line.includes('matches no mutant of this run'));
    assert.equal(stale.length, 1, outcome.lines.join('\n'));
    assert.match(stale[0], FIX_END);
  });
});

describe('the incremental results of mutate', () => {
  it('runs each mutant again after a change in a test helper, and finds the survivors', async () => {
    const root = createProject(temporaryFolder());
    const first = await runMutate({ root, files: ['src/core/sign.ts'], all: false, concurrency: 2, print: () => {} });
    assert.equal(first.exitCode, 0, first.lines.join('\n'));
    writeFileSync(path.join(root, 'tests/support/check.ts'), 'export function check(_actual: unknown, _expected: unknown): void {}\n');
    const second = await runMutate({ root, files: ['src/core/sign.ts'], all: false, concurrency: 2, print: () => {} });
    assert.match(second.lines.join('\n'), /^mutate src\/core\/sign\.ts: \d+ mutants; \d+ killed, [1-9]\d* survived/m, `${second.lines.join('\n')}\nFix: delete the incremental file of a target when a file that it depends on changes.`);
    assert.equal(second.exitCode, 1);
  });
});

describe('the default targets of mutate', () => {
  let root: string;
  let base: string;

  async function changedTargets(since = base): Promise<{ exitCode: number; lines: string[]; files: string[] }> {
    const outcome = await runMutate({ root, files: [], all: false, since, concurrency: 2, print: () => {} });
    return { ...outcome, files: targetFiles(outcome.lines) };
  }

  before(() => {
    root = createProject(temporaryFolder());
    base = git(root, ['rev-parse', 'HEAD']);
  });

  beforeEach(() => {
    git(root, ['reset', '-q', '--hard', base]);
    git(root, ['clean', '-fdq']);
  });

  it('prints the total line with 0 files and 0 survivors when no file changed', async () => {
    const outcome = await changedTargets();
    assert.equal(outcome.exitCode, 0, outcome.lines.join('\n'));
    assert.deepEqual(parseMutationTotal(outcome.lines.join('\n')), { files: 0, survivors: 0, unaccepted: 0 }, `${outcome.lines.join('\n')}\nFix: print the total line on a run with 0 target files.`);
  });

  it('takes the module of a deleted direct test file', async () => {
    rmSync(path.join(root, 'tests/unit/sign.test.ts'));
    const outcome = await changedTargets();
    assert.deepEqual(outcome.files, ['src/core/sign.ts'], `${outcome.lines.join('\n')}\nFix: read the imports of a deleted test file at the base commit.`);
  });

  it('takes the module that a changed test file imported at the base commit', async () => {
    writeFileSync(path.join(root, 'tests/unit/sign.test.ts'), "import { it } from 'node:test';\n\nit('checks nothing', () => {});\n");
    const outcome = await changedTargets();
    assert.deepEqual(outcome.files, ['src/core/sign.ts'], `${outcome.lines.join('\n')}\nFix: read the imports of a changed test file at the base commit.`);
  });

  it('takes the modules of the test files that import a changed helper', async () => {
    writeFileSync(path.join(root, 'tests/support/check.ts'), `${readFileSync(path.join(root, 'tests/support/check.ts'), 'utf8')}\nexport const CHECKED = true;\n`);
    const outcome = await changedTargets();
    assert.deepEqual(outcome.files, ['src/core/sign.ts'], `${outcome.lines.join('\n')}\nFix: count a changed helper as a change in each direct test file that imports it.`);
  });

  it('takes each file that the accepted list names at the base commit and now', async () => {
    const entry: AcceptedEntry = { file: 'src/core/sign.ts', mutator: 'EqualityOperator', original: 'a', replacement: 'b', line: 'a;', occurrence: 0, reason: 'The fixture names this file on purpose.' };
    writeAcceptedIn(root, [entry]);
    git(root, ['commit', '-q', '-am', 'name sign.ts']);
    const named = git(root, ['rev-parse', 'HEAD']);
    writeAcceptedIn(root, [{ ...entry, file: 'src/core/clamp.ts' }]);
    const outcome = await changedTargets(named);
    assert.deepEqual(outcome.files, ['src/core/clamp.ts', 'src/core/sign.ts'], `${outcome.lines.join('\n')}\nFix: take each file that the accepted list names when the list changed.`);
  });
});

describe('the default targets of mutate in a folder below the git root', () => {
  it('takes a changed file with a path from the folder of the run', async () => {
    const top = temporaryFolder();
    const root = createProject(top, 'real', 'project');
    const base = git(top, ['rev-parse', 'HEAD']);
    writeFileSync(path.join(root, 'src/core/sign.ts'), `${readFileSync(path.join(root, 'src/core/sign.ts'), 'utf8')}\nexport const SIGNED = true;\n`);
    const outcome = await runMutate({ root, files: [], all: false, since: base, concurrency: 2, print: () => {} });
    assert.deepEqual(targetFiles(outcome.lines), ['src/core/sign.ts'], `${outcome.lines.join('\n')}\nFix: call git diff with --relative.`);
  });
});

describe('the errors and the lock of mutate', () => {
  let root: string;

  before(() => {
    root = createProject(temporaryFolder(), 'fake');
  });

  beforeEach(() => {
    rmSync(path.join(root, '.blueprint-artifacts'), { recursive: true, force: true });
    rmSync(path.join(root, 'src/core/broken.ts'), { force: true });
    writeAcceptedIn(root, []);
  });

  it('names a target with a syntax error and gives a Fix: text', async () => {
    writeFileSync(path.join(root, 'src/core/broken.ts'), 'export function broken( {\n');
    const outcome = await runMutate({ root, files: ['src/core/broken.ts'], all: false, concurrency: 1, print: () => {} });
    assert.equal(outcome.exitCode, 1);
    const problem = outcome.lines.find(line => line.startsWith('- ') && line.includes('src/core/broken.ts')) ?? '';
    assert.match(problem, /syntax/, outcome.lines.join('\n'));
    assert.match(problem, FIX_END);
  });

  it('names a report that is not valid JSON and gives a Fix: text', async () => {
    const outcome = await runMutate({ root, files: ['src/core/sign.ts'], all: false, concurrency: 1, print: () => {} });
    assert.equal(outcome.exitCode, 1);
    const problem = outcome.lines.find(line => line.startsWith('- ') && line.includes('is not valid JSON')) ?? '';
    assert.match(problem, /report\.json/, outcome.lines.join('\n'));
    assert.match(problem, FIX_END);
  });

  it('takes an absolute file path', async () => {
    const outcome = await runMutate({ root, files: [path.join(root, 'src/core/sign.ts')], all: false, concurrency: 1, print: () => {} });
    assert.deepEqual(targetFiles(outcome.lines), ['src/core/sign.ts'], outcome.lines.join('\n'));
  });

  it('refuses a file that does not exist and a file outside the repo, with a Fix: text', async () => {
    for (const file of ['src/core/missing.ts', path.join(REPO, 'src/core/screen-naming.ts')]) {
      await assert.rejects(runMutate({ root, files: [file], all: false, concurrency: 1, print: () => {} }), (error: Error) => FIX_END.test(error.message));
    }
  });

  it('holds the lock during the Stryker run and removes it at the end', async () => {
    await runMutate({ root, files: ['src/core/sign.ts'], all: false, concurrency: 1, print: () => {} });
    assert.deepEqual(JSON.parse(readFileSync(path.join(root, FAKE_RECORD), 'utf8')), { lock: true }, `Fix: take ${LOCK} for the full run.`);
    assert.equal(existsSync(path.join(root, LOCK)), false);
  });

  it('removes the lock after a thrown error', async () => {
    writeFileSync(path.join(root, ACCEPTED_LIST_FILE), 'not json');
    await assert.rejects(runMutate({ root, files: ['src/core/sign.ts'], all: false, concurrency: 1, print: () => {} }));
    assert.equal(existsSync(path.join(root, LOCK)), false);
  });

  it('refuses to start when the lock exists, and leaves the lock in place', () => {
    mkdirSync(path.join(root, MUTATION_ROOT), { recursive: true });
    writeFileSync(path.join(root, LOCK), '');
    const result = spawnSync(process.execPath, ['--import', 'tsx', MUTATE_SCRIPT, 'src/core/sign.ts'], { cwd: root, env: childEnv(), encoding: 'utf8' });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /^mutate cannot start/m, result.stderr);
    assert.ok(result.stderr.includes(LOCK), result.stderr);
    assert.match(result.stderr.trim(), FIX_END);
    assert.equal(existsSync(path.join(root, FAKE_RECORD)), false);
    assert.equal(existsSync(path.join(root, LOCK)), true);
  });

  it('removes the lock on SIGTERM', async () => {
    mkdirSync(path.join(root, '.blueprint-artifacts'), { recursive: true });
    writeFileSync(path.join(root, FAKE_HANG), '');
    const child = spawn(process.execPath, ['--import', 'tsx', MUTATE_SCRIPT, 'src/core/sign.ts'], { cwd: root, env: childEnv(), stdio: 'ignore' });
    const exited = new Promise<number | null>(resolve => child.on('exit', code => resolve(code)));
    try {
      const deadline = Date.now() + 30000;
      while (!existsSync(path.join(root, FAKE_RECORD)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
      assert.deepEqual(JSON.parse(readFileSync(path.join(root, FAKE_RECORD), 'utf8')), { lock: true }, `Fix: take ${LOCK} for the full run.`);
      child.kill('SIGTERM');
      assert.equal(await exited, 143);
      assert.equal(existsSync(path.join(root, LOCK)), false, `Fix: remove ${LOCK} on SIGTERM.`);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
