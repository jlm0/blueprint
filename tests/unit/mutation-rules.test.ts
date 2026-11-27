import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatGateLine } from '../../src/scripts/certify-rules';
import {
  ACCEPTED_LIST_FILE,
  BASELINE_FILE,
  countStatuses,
  decide,
  defaultConcurrency,
  defaultTargets,
  directTests,
  fileSlug,
  formatFileLine,
  formatTotalLine,
  isCoreTarget,
  isDirectTestFile,
  isTestHelper,
  keyMutants,
  keyText,
  lockRefusal,
  mutateDescriptors,
  noTargetsLine,
  originalText,
  overlapsRanges,
  parseAcceptedList,
  parseArguments,
  parseDiffLineRanges,
  parseMutationTotal,
  reusedCount,
  type AcceptedEntry,
  type FileResult,
  type ReportMutant
} from '../../src/scripts/mutation-rules';

const FIX_END = /Fix: [^\n]+\.$/;
const FILE = 'src/core/clamp.ts';
const SOURCE = ['export function clamp(value: number): number {', '  if (value < 0) return 0;', '  return value;', '}', ''].join('\n');

function mutant(line: number, column: number, endColumn: number, overrides: Partial<ReportMutant> = {}): ReportMutant {
  return { mutatorName: 'EqualityOperator', replacement: 'value <= 0', status: 'Survived', location: { start: { line, column }, end: { line, column: endColumn } }, ...overrides };
}

function result(source: string, mutants: readonly ReportMutant[], file = FILE): FileResult {
  return { file, mutants: keyMutants(file, source, mutants), reused: 0, seconds: 1 };
}

function entryFor(resultValue: FileResult, index: number, reason = 'The guard makes both branches equal.'): AcceptedEntry {
  const { status: _status, lineNumber: _line, ...key } = resultValue.mutants[index];
  return { ...key, reason };
}

describe('the key of a mutant', () => {
  it('slices the original text from the source by the 1-based location of Stryker', () => {
    assert.equal(originalText(SOURCE, mutant(2, 7, 16).location), 'value < 0');
    assert.equal(originalText(SOURCE, { start: { line: 1, column: 46 }, end: { line: 4, column: 2 } }), '{\n  if (value < 0) return 0;\n  return value;\n}');
  });

  it('does not change when lines move', () => {
    const before = keyMutants(FILE, SOURCE, [mutant(2, 7, 16)]);
    const after = keyMutants(FILE, `// a new first line\n\n${SOURCE}`, [mutant(4, 7, 16)]);
    assert.equal(keyText(before[0]), keyText(after[0]), 'Fix: leave the line number out of the key, and use the trimmed line text.');
    assert.notEqual(before[0].lineNumber, after[0].lineNumber);
  });

  it('gives 2 equal mutants on 2 lines with equal text different occurrence values', () => {
    const source = ['function a(value: number) {', '  if (value < 0) return 0;', '  if (value < 0) return 0;', '}', ''].join('\n');
    const keyed = keyMutants(FILE, source, [mutant(3, 7, 16), mutant(2, 7, 16)]);
    assert.deepEqual(keyed.map(entry => [entry.lineNumber, entry.occurrence]), [[2, 0], [3, 1]]);
    assert.notEqual(keyText(keyed[0]), keyText(keyed[1]));
  });

  it('uses the mutator name when the report has no replacement', () => {
    assert.equal(keyMutants(FILE, SOURCE, [mutant(2, 7, 16, { replacement: undefined, mutatorName: 'BlockStatement' })])[0].replacement, 'BlockStatement');
  });
});

describe('the decision of a mutate run', () => {
  it('fails on a survivor that the accepted list does not name, with a Fix: text', () => {
    const decision = decide([result(SOURCE, [mutant(2, 7, 16)])], [], [], ACCEPTED_LIST_FILE);
    assert.equal(decision.exitCode, 1);
    assert.equal(decision.unaccepted.length, 1);
    assert.match(decision.problems[0], /^Survived: src\/core\/clamp\.ts:2 EqualityOperator "value < 0" -> "value <= 0" \(occurrence 0\)\./);
    assert.match(decision.problems[0], FIX_END);
  });

  it('removes a survivor that an accepted entry names', () => {
    const ran = result(SOURCE, [mutant(2, 7, 16)]);
    const decision = decide([ran], [], [entryFor(ran, 0)], ACCEPTED_LIST_FILE);
    assert.equal(decision.exitCode, 0);
    assert.deepEqual(decision.problems, []);
    assert.equal(decision.survivors.length, 1);
    assert.equal(decision.survivors[0].accepted, true);
  });

  it('fails on a stale entry for a file that ran, and ignores an entry for a file that did not run', () => {
    const ran = result(SOURCE, [mutant(2, 7, 16, { status: 'Killed' })]);
    const stale: AcceptedEntry = { ...entryFor(ran, 0), original: 'value > 0' };
    const elsewhere: AcceptedEntry = { ...stale, file: 'src/core/other.ts' };
    const decision = decide([ran], [], [stale, elsewhere], ACCEPTED_LIST_FILE);
    assert.equal(decision.exitCode, 1);
    assert.deepEqual(decision.stale, [stale]);
    assert.equal(decision.problems.length, 1);
    assert.match(decision.problems[0], /matches no mutant of this run\. Fix: /);
    assert.match(decision.problems[0], FIX_END);
  });

  it('counts NoCoverage as a survivor and Timeout as no survivor', () => {
    const ran = result(SOURCE, [mutant(2, 7, 16, { status: 'NoCoverage' }), mutant(3, 3, 15, { status: 'Timeout', mutatorName: 'BlockStatement', replacement: '{}' })]);
    const decision = decide([ran], [], [], ACCEPTED_LIST_FILE);
    assert.deepEqual(decision.survivors.map(survivor => survivor.status), ['NoCoverage']);
    assert.equal(countStatuses(ran.mutants).Timeout, 1);
    assert.equal(decide([result(SOURCE, [mutant(2, 7, 16, { status: 'Timeout' })])], [], [], ACCEPTED_LIST_FILE).exitCode, 0);
  });

  it('counts no survivor for Killed, CompileError, and RuntimeError', () => {
    const statuses = ['Killed', 'CompileError', 'RuntimeError'];
    const ran = result(SOURCE, statuses.map((status, index) => mutant(2, 7, 16, { status, replacement: `r${index}` })));
    assert.equal(decide([ran], [], [], ACCEPTED_LIST_FILE).survivors.length, 0);
  });

  it('counts Ignored as a survivor, with the same problem line and key', () => {
    const ran = result(SOURCE, [mutant(2, 7, 16, { status: 'Ignored' })]);
    const decision = decide([ran], [], [], ACCEPTED_LIST_FILE);
    assert.deepEqual(decision.survivors.map(survivor => survivor.status), ['Ignored'], 'Fix: add Ignored to the survivor statuses.');
    assert.equal(decision.exitCode, 1);
    assert.match(decision.problems[0], /^Ignored: src\/core\/clamp\.ts:2 EqualityOperator "value < 0" -> "value <= 0" \(occurrence 0\)\./);
    assert.match(decision.problems[0], FIX_END);
    assert.equal(decide([ran], [], [entryFor(ran, 0)], ACCEPTED_LIST_FILE).exitCode, 0);
  });

  it('fails on a target with mutants and no direct test, with a Fix: text that names the file', () => {
    const decision = decide([], [{ file: FILE, mutantCount: 4, kind: 'no-direct-test' }], [], ACCEPTED_LIST_FILE);
    assert.equal(decision.exitCode, 1);
    assert.match(decision.problems[0], /^src\/core\/clamp\.ts has 4 mutants and no direct test file/);
    assert.match(decision.problems[0], FIX_END);
  });

  it('fails on a Stryker run that did not end', () => {
    const decision = decide([], [{ file: FILE, mutantCount: 4, kind: 'run-failed', detail: 'exit code 1' }], [], ACCEPTED_LIST_FILE);
    assert.equal(decision.exitCode, 1);
    assert.match(decision.problems[0], FIX_END);
  });

  it('names a file that Stryker cannot parse and a report that is not valid JSON, with a Fix: text', () => {
    const parse = decide([], [{ file: FILE, mutantCount: 0, kind: 'parse-failed', detail: 'Unexpected token (2:0)' }], [], ACCEPTED_LIST_FILE);
    assert.match(parse.problems[0], /^Stryker cannot parse src\/core\/clamp\.ts \(Unexpected token \(2:0\)\)\. Fix: /);
    const report = decide([], [{ file: FILE, mutantCount: 4, kind: 'bad-report', detail: 'Unexpected end of JSON input', report: 'r/report.json', incremental: 'r/incremental.json' }], [], ACCEPTED_LIST_FILE);
    assert.match(report.problems[0], /^The Stryker report r\/report\.json for src\/core\/clamp\.ts is not valid JSON/);
    for (const problem of [...parse.problems, ...report.problems]) assert.match(problem, FIX_END);
  });

  it('refuses a held lock with a text that names the lock file and ends with Fix:', () => {
    for (const text of [lockRefusal('m.lock', undefined, false), lockRefusal('m.lock', { pid: 7, startedAt: 't' }, true), lockRefusal('m.lock', { pid: 7, startedAt: 't' }, false)]) {
      assert.match(text, /^mutate cannot start/);
      assert.ok(text.includes('remove m.lock'), text);
      assert.match(text, FIX_END);
    }
  });

  it('passes with 0 targets', () => {
    const decision = decide([], [], [], ACCEPTED_LIST_FILE);
    assert.equal(decision.exitCode, 0);
    assert.match(noTargetsLine('no file changed'), /0 target files.*The run passes\.$/);
  });

  it('shows 20 survivors and one summary line for the rest', () => {
    const source = Array.from({ length: 25 }, (_, index) => `const a${index} = value < 0;`).join('\n');
    const decision = decide([result(source, Array.from({ length: 25 }, (_, index) => mutant(index + 1, 12, 21)))], [], [], ACCEPTED_LIST_FILE);
    assert.equal(decision.problems.length, 21);
    assert.match(decision.problems[20], /^5 more survivors are not in the accepted list\. Fix: /);
  });

  it('skips stale entry checks for partially mutated files', () => {
    const ran = result(SOURCE, [mutant(2, 7, 16, { status: 'Killed' })]);
    const elsewhereOnSameFile: AcceptedEntry = { ...entryFor(ran, 0), original: 'value > 0' };
    const partialDecision = decide([ran], [], [elsewhereOnSameFile], ACCEPTED_LIST_FILE, new Set([FILE]));
    assert.equal(partialDecision.exitCode, 0);
    assert.deepEqual(partialDecision.stale, []);
  });
});

describe('diff-scoped line ranges and descriptors', () => {
  it('parses unified -U0 hunks into sorted merged ranges and skips pure deletions', () => {
    const diffText = [
      'diff --git a/src/core/a.ts b/src/core/a.ts',
      'index 111..222 100644',
      '--- a/src/core/a.ts',
      '+++ b/src/core/a.ts',
      '@@ -10,2 +10,0 @@ deleted only',
      '@@ -25 +25,2 @@',
      '@@ -20 +20 @@',
      '@@ -22 +21,2 @@',
      '@@ -40 +40,3 @@',
      'diff --git a/src/core/gone.ts b/src/core/gone.ts',
      'deleted file mode 100644',
      '--- a/src/core/gone.ts',
      '+++ /dev/null',
      '@@ -1,5 +0,0 @@'
    ].join('\n');
    const parsed = parseDiffLineRanges(diffText);
    assert.deepEqual(parsed.get('src/core/a.ts'), [
      { start: 20, end: 22 },
      { start: 25, end: 26 },
      { start: 40, end: 42 }
    ]);
    assert.equal(parsed.has('src/core/gone.ts'), false);
    assert.equal(BASELINE_FILE, 'tests/support/mutation-baseline.json');
  });

  it('formats mutate descriptors and checks mutant overlap against ranges', () => {
    assert.deepEqual(mutateDescriptors(FILE), [FILE]);
    assert.deepEqual(mutateDescriptors(FILE, []), [FILE]);
    const ranges = [{ start: 10, end: 12 }, { start: 20, end: 22 }];
    assert.deepEqual(mutateDescriptors(FILE, ranges), [`${FILE}:10-12`, `${FILE}:20-22`]);
    assert.equal(overlapsRanges(8, 10, ranges), true);
    assert.equal(overlapsRanges(12, 15, ranges), true);
    assert.equal(overlapsRanges(13, 19, ranges), false);
    assert.equal(overlapsRanges(22, 22, ranges), true);
    assert.equal(overlapsRanges(23, 30, ranges), false);
  });
});

describe('the output of a mutate run', () => {
  it('prints a file line and a total line that certify can read', () => {
    const ran = result(SOURCE, [mutant(2, 7, 16), mutant(3, 3, 15, { status: 'Killed', replacement: 'x' })]);
    const decision = decide([ran], [], [], ACCEPTED_LIST_FILE);
    assert.equal(formatFileLine(ran), 'mutate src/core/clamp.ts: 2 mutants; 1 killed, 1 survived, 0 no coverage, 0 timeout, 0 runtime error, 0 compile error, 0 ignored; 0 reused; 1.0s');
    const total = formatTotalLine([ran], [], 1, decision, 3);
    assert.deepEqual(parseMutationTotal(`noise\n${total}\nmore`), { files: 2, survivors: 1, unaccepted: 1 });
    assert.deepEqual(parseMutationTotal(`mutate: ${total}\n`), { files: 2, survivors: 1, unaccepted: 1 }, 'Fix: read the total line after the task prefix that turbo prints.');
    assert.equal(parseMutationTotal('no total line'), undefined);
  });

  it('shows the counts on the gate line of certify', () => {
    const line = formatGateLine({ name: 'mutate', hash: 'abc', status: 'fail', source: 'executed', durationMs: 1000, mutation: { files: 3, survivors: 7, unaccepted: 7 } });
    assert.match(line, /mutation: 3 files, 7 survivors, 7 not accepted$/);
  });

  it('reads the count of reused results from the Stryker log', () => {
    assert.equal(reusedCount('\tResult:\t\t\u001b[93m98\u001b[39m of 98 mutant result(s) are reused.'), 98);
    assert.equal(reusedCount('no incremental line'), 0);
  });
});

describe('the targets of mutate', () => {
  const coreFiles = ['src/core/a.ts', 'src/core/b.ts', 'src/core/c.ts'];
  const testSources = [
    { file: 'tests/unit/a.test.ts', text: "import { a } from '../../src/core/a';\nimport { check } from '../support/check';\n" },
    { file: 'tests/unit/b.test.ts', text: "import { b } from '../../src/core/b';\n" },
    { file: 'tests/property/b.test.ts', text: "import { b } from '../../src/core/b';\n" },
    { file: 'tests/unit/other.test.ts', text: "import { o } from '../../src/mcp/other';\n" }
  ];

  function targets(
    changed: string[],
    extra: { baseTestSources?: Array<{ file: string; text: string }>; acceptedFiles?: string[]; includeUnchangedTestTargets?: boolean } = {}
  ): string[] {
    return defaultTargets({
      coreFiles,
      changed,
      testSources,
      baseTestSources: extra.baseTestSources ?? [],
      acceptedFiles: extra.acceptedFiles ?? [],
      includeUnchangedTestTargets: extra.includeUnchangedTestTargets
    });
  }

  it('takes a changed source file', () => {
    assert.deepEqual(targets(['src/core/c.ts']), ['src/core/c.ts']);
  });

  it('takes a file whose direct test file changed', () => {
    assert.deepEqual(targets(['tests/property/b.test.ts']), ['src/core/b.ts']);
  });

  it('takes no file for a change outside src/core and its direct tests', () => {
    assert.deepEqual(targets(['src/mcp/server.ts', 'README.md', 'tests/unit/other.test.ts', 'tests/guards/x.test.ts']), []);
  });

  it('takes a module that a changed or deleted test file imported at the base commit', () => {
    assert.deepEqual(targets(['tests/unit/gone.test.ts'], { baseTestSources: [{ file: 'tests/unit/gone.test.ts', text: "import { c } from '../../src/core/c';\n" }] }), ['src/core/c.ts']);
    assert.deepEqual(targets(['tests/unit/other.test.ts'], { baseTestSources: [{ file: 'tests/unit/other.test.ts', text: "import { c } from '../../src/core/c';\n" }] }), ['src/core/c.ts']);
  });

  it('takes the modules of the direct test files that import a changed helper, one level deep', () => {
    assert.deepEqual(targets(['tests/support/check.ts']), ['src/core/a.ts']);
    assert.deepEqual(targets(['tests/support/deeper.ts']), []);
  });

  it('takes the files that the accepted list names', () => {
    assert.deepEqual(targets(['tests/support/mutation-accepted.json'], { acceptedFiles: ['src/core/b.ts', 'src/core/gone.ts'] }), ['src/core/b.ts']);
  });

  it('excludes unchanged core files pulled only by tests or helpers when includeUnchangedTestTargets is false', () => {
    assert.deepEqual(
      targets(['src/core/c.ts', 'tests/property/b.test.ts', 'tests/support/check.ts'], {
        acceptedFiles: ['src/core/a.ts'],
        includeUnchangedTestTargets: false
      }),
      ['src/core/a.ts', 'src/core/c.ts']
    );
  });

  it('marks direct test files and helpers', () => {
    assert.deepEqual(['tests/unit/a.test.ts', 'tests/property/b.test.ts', 'tests/guards/c.test.ts', 'tests/unit/d.ts'].filter(isDirectTestFile), ['tests/unit/a.test.ts', 'tests/property/b.test.ts']);
    assert.deepEqual(['tests/support/check.ts', 'tests/unit/a.test.ts', 'src/core/a.ts'].filter(isTestHelper), ['tests/support/check.ts']);
  });

  it('takes only .ts files under src/core, with no declaration file', () => {
    assert.deepEqual(['src/core/a.ts', 'src/core/x.d.ts', 'src/mcp/a.ts', 'src/core/schemas/b.ts'].filter(isCoreTarget), ['src/core/a.ts', 'src/core/schemas/b.ts']);
  });

  it('finds the test files that import a module directly, and skips a type-only import', () => {
    const sources = [
      { file: 'tests/unit/a.test.ts', text: "import { a } from '../../src/core/a';\n" },
      { file: 'tests/unit/multi.test.ts', text: "import {\n  a,\n  b\n} from '../../src/core/a.ts';\n" },
      { file: 'tests/property/a.test.ts', text: "const m = await import('../../src/core/a');\n" },
      { file: 'tests/unit/type-only.test.ts', text: "import type { A } from '../../src/core/a';\n" },
      { file: 'tests/unit/other.test.ts', text: "import { ab } from '../../src/core/ab';\n" },
      { file: 'tests/unit/index.test.ts', text: "import { s } from '../../src/core/schemas';\n" }
    ];
    assert.deepEqual(directTests('src/core/a.ts', sources), ['tests/property/a.test.ts', 'tests/unit/a.test.ts', 'tests/unit/multi.test.ts']);
    assert.deepEqual(directTests('src/core/schemas/index.ts', sources), ['tests/unit/index.test.ts']);
  });

  it('gives each target its own folder name', () => {
    const slugs = ['src/core/a-b.ts', 'src/core/a/b.ts', 'src/core/a_b.ts', 'src/core/a.b.ts'].map(fileSlug);
    assert.equal(new Set(slugs).size, slugs.length, `${slugs.join(', ')}. Fix: make fileSlug give a different name for each path.`);
    assert.ok(slugs.every(slug => /^[A-Za-z0-9._-]+$/.test(slug)), slugs.join(', '));
  });

  it('defaults the concurrency to half of the cores, and at least 1', () => {
    assert.equal(defaultConcurrency(14), 7);
    assert.equal(defaultConcurrency(1), 1);
  });
});

describe('the arguments and the accepted list of mutate', () => {
  it('reads the files, the flags, and their values', () => {
    assert.deepEqual(parseArguments([]), { options: { files: [], all: false } });
    assert.deepEqual(parseArguments(['--all', '--concurrency', '3']), { options: { files: [], all: true, concurrency: 3 } });
    assert.deepEqual(parseArguments(['src/core/a.ts', '--accepted', '/tmp/list.json']), { options: { files: ['src/core/a.ts'], all: false, accepted: '/tmp/list.json' } });
    assert.deepEqual(parseArguments(['--since', 'abc123']), { options: { files: [], all: false, since: 'abc123' } });
  });

  it('refuses an unknown flag, a missing value, and a bad combination with a Fix: text', () => {
    for (const args of [['--fast'], ['--since'], ['--concurrency', '0'], ['--all', 'src/core/a.ts'], ['--since', 'abc', '--all']]) {
      const parsed = parseArguments(args);
      assert.ok('problem' in parsed, `Fix: refuse ${args.join(' ')}.`);
      assert.match(parsed.problem, FIX_END);
    }
  });

  it('reads a valid list and refuses a list with a wrong field', () => {
    const entry = { file: FILE, mutator: 'EqualityOperator', original: 'a', replacement: 'b', line: 'a;', occurrence: 0, reason: 'It cannot change behavior.' };
    assert.deepEqual(parseAcceptedList(JSON.stringify({ accepted: [entry] }), ACCEPTED_LIST_FILE), { entries: [entry] });
    for (const text of ['not json', '{}', JSON.stringify({ accepted: [{ ...entry, occurrence: -1 }] }), JSON.stringify({ accepted: [{ ...entry, reason: 3 }] })]) {
      const parsed = parseAcceptedList(text, ACCEPTED_LIST_FILE);
      assert.ok('problem' in parsed);
      assert.match(parsed.problem, FIX_END);
    }
  });
});
