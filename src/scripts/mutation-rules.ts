import path from 'node:path';
import type { LockHolder } from './certify-rules';

export const MUTATE_COMMAND = 'npm run mutate';
export const ACCEPTED_LIST_FILE = 'tests/support/mutation-accepted.json';
export const BASELINE_FILE = 'tests/support/mutation-baseline.json';
export const MUTATION_ROOT = '.blueprint-artifacts/mutation';
export const SURVIVORS_FILE = `${MUTATION_ROOT}/survivors.json`;
export const LOCK_FILE = `${MUTATION_ROOT}/mutate.lock`;
export const CORE_ROOT = 'src/core';
export const DIRECT_TEST_ROOTS: readonly string[] = ['tests/unit', 'tests/property'];
export const ALL_FLAG = '--all';
export const SINCE_FLAG = '--since';
export const CONCURRENCY_FLAG = '--concurrency';
export const ACCEPTED_FLAG = '--accepted';
export const SHOWN_SURVIVOR_LIMIT = 20;

export const MUTANT_STATUSES = ['Killed', 'Survived', 'NoCoverage', 'Timeout', 'RuntimeError', 'CompileError', 'Ignored'] as const;
export type MutantStatus = (typeof MUTANT_STATUSES)[number];
export const SURVIVOR_STATUSES: ReadonlySet<string> = new Set<MutantStatus>(['Survived', 'NoCoverage', 'Ignored']);

const STATUS_LABELS: Readonly<Record<MutantStatus, string>> = {
  Killed: 'killed',
  Survived: 'survived',
  NoCoverage: 'no coverage',
  Timeout: 'timeout',
  RuntimeError: 'runtime error',
  CompileError: 'compile error',
  Ignored: 'ignored'
};

export type StatusCounts = Record<MutantStatus, number>;

export interface Position {
  line: number;
  column: number;
}

export interface ReportMutant {
  mutatorName: string;
  replacement?: string;
  status: string;
  location: { start: Position; end: Position };
}

export interface MutantKey {
  file: string;
  mutator: string;
  original: string;
  replacement: string;
  line: string;
  occurrence: number;
}

export interface KeyedMutant extends MutantKey {
  status: string;
  lineNumber: number;
}

export interface AcceptedEntry extends MutantKey {
  reason: string;
}

export interface MutateOptions {
  files: string[];
  all: boolean;
  since?: string;
  concurrency?: number;
  accepted?: string;
}

export type ParsedArguments = { options: MutateOptions } | { problem: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function offsetOf(lineStarts: readonly number[], position: Position): number {
  return (lineStarts[position.line - 1] ?? 0) + position.column - 1;
}

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) if (source[index] === '\n') starts.push(index + 1);
  return starts;
}

export function originalText(source: string, location: ReportMutant['location']): string {
  const starts = lineStartsOf(source);
  return source.slice(offsetOf(starts, location.start), offsetOf(starts, location.end));
}

function sourceLine(source: string, line: number): string {
  return (source.split('\n')[line - 1] ?? '').trim();
}

function byPosition(a: ReportMutant, b: ReportMutant): number {
  const { start: as, end: ae } = a.location;
  const { start: bs, end: be } = b.location;
  return as.line - bs.line || as.column - bs.column || ae.line - be.line || ae.column - be.column;
}

export function keyText(key: MutantKey): string {
  return JSON.stringify([key.file, key.mutator, key.original, key.replacement, key.line, key.occurrence]);
}

export function keyMutants(file: string, source: string, mutants: readonly ReportMutant[]): KeyedMutant[] {
  const seen = new Map<string, number>();
  return [...mutants].sort(byPosition).map(mutant => {
    const base = {
      file,
      mutator: mutant.mutatorName,
      original: originalText(source, mutant.location),
      replacement: mutant.replacement ?? mutant.mutatorName,
      line: sourceLine(source, mutant.location.start.line)
    };
    const group = JSON.stringify([base.file, base.mutator, base.original, base.replacement, base.line]);
    const occurrence = seen.get(group) ?? 0;
    seen.set(group, occurrence + 1);
    return { ...base, occurrence, status: mutant.status, lineNumber: mutant.location.start.line };
  });
}

export function isSurvivor(status: string): boolean {
  return SURVIVOR_STATUSES.has(status);
}

export function countStatuses(mutants: ReadonlyArray<{ status: string }>): StatusCounts {
  const counts = Object.fromEntries(MUTANT_STATUSES.map(status => [status, 0])) as StatusCounts;
  for (const mutant of mutants) if (mutant.status in counts) counts[mutant.status as MutantStatus] += 1;
  return counts;
}

function acceptedProblem(file: string, detail: string): string {
  return `The accepted list ${file} ${detail}. Fix: write ${file} in the shape {"accepted": [{"file", "mutator", "original", "replacement", "line", "occurrence", "reason"}]}, with strings and a whole number for occurrence.`;
}

export function parseAcceptedList(text: string, file: string): { entries: AcceptedEntry[] } | { problem: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { problem: acceptedProblem(file, `is not valid JSON (${error instanceof Error ? error.message : String(error)})`) };
  }
  if (!isObject(value) || !Array.isArray(value.accepted)) return { problem: acceptedProblem(file, 'has no "accepted" list') };
  const entries: AcceptedEntry[] = [];
  for (const [index, entry] of value.accepted.entries()) {
    const fields = ['file', 'mutator', 'original', 'replacement', 'line', 'reason'] as const;
    if (!isObject(entry) || fields.some(field => typeof entry[field] !== 'string') || !Number.isInteger(entry.occurrence) || (entry.occurrence as number) < 0) {
      return { problem: acceptedProblem(file, `has an entry ${index} with a missing or wrong field`) };
    }
    entries.push({
      file: entry.file as string,
      mutator: entry.mutator as string,
      original: entry.original as string,
      replacement: entry.replacement as string,
      line: entry.line as string,
      occurrence: entry.occurrence as number,
      reason: entry.reason as string
    });
  }
  return { entries };
}

export interface FileResult {
  file: string;
  mutants: KeyedMutant[];
  reused: number;
  seconds: number;
}

export interface FileFailure {
  file: string;
  mutantCount: number;
  kind: 'no-direct-test' | 'run-failed' | 'parse-failed' | 'bad-report';
  detail?: string;
  report?: string;
  incremental?: string;
}

export interface SurvivorRecord extends MutantKey {
  status: string;
  lineNumber: number;
  accepted: boolean;
}

export interface MutationDecision {
  survivors: SurvivorRecord[];
  unaccepted: SurvivorRecord[];
  stale: AcceptedEntry[];
  problems: string[];
  exitCode: number;
}

function shown(text: string): string {
  const flat = text.replace(/\s+/g, ' ');
  return flat.length > 80 ? `${flat.slice(0, 77)}...` : flat;
}

export function survivorProblem(survivor: MutantKey & { status: string; lineNumber: number }, acceptedFile: string): string {
  return `${survivor.status}: ${survivor.file}:${survivor.lineNumber} ${survivor.mutator} ${JSON.stringify(shown(survivor.original))} -> ${JSON.stringify(shown(survivor.replacement))} (occurrence ${survivor.occurrence}). Fix: add a test that fails on this mutant, or, when the mutant cannot change behavior, add an entry with a reason to ${acceptedFile}.`;
}

export function staleProblem(entry: AcceptedEntry, acceptedFile: string): string {
  return `The accepted entry for ${entry.file} ${entry.mutator} ${JSON.stringify(shown(entry.original))} -> ${JSON.stringify(shown(entry.replacement))} on the line ${JSON.stringify(shown(entry.line))} (occurrence ${entry.occurrence}) matches no mutant of this run. Fix: remove the entry from ${acceptedFile}, or correct its fields to the key in ${SURVIVORS_FILE}.`;
}

export function failureProblem(failure: FileFailure): string {
  if (failure.kind === 'no-direct-test') {
    return `${failure.file} has ${failure.mutantCount} mutants and no direct test file under ${DIRECT_TEST_ROOTS.join(' or ')}. Fix: add a unit test file under tests/unit that imports ${failure.file}, and run ${MUTATE_COMMAND} -- ${failure.file} again.`;
  }
  if (failure.kind === 'parse-failed') {
    return `Stryker cannot parse ${failure.file}${failure.detail === undefined ? '' : ` (${failure.detail})`}. Fix: correct the syntax error at that position in ${failure.file}, and run ${MUTATE_COMMAND} -- ${failure.file} again.`;
  }
  if (failure.kind === 'bad-report') {
    const report = failure.report ?? 'the report';
    return `The Stryker report ${report} for ${failure.file} is not valid JSON in the shape {"files": {...}}${failure.detail === undefined ? '' : ` (${failure.detail})`}. Fix: remove ${report}${failure.incremental === undefined ? '' : ` and ${failure.incremental}`}, and run ${MUTATE_COMMAND} -- ${failure.file} again.`;
  }
  return `The Stryker run for ${failure.file} did not end${failure.detail === undefined ? '' : ` (${failure.detail})`}. Fix: read the log of the run, correct the error, and run ${MUTATE_COMMAND} -- ${failure.file} again.`;
}

export function decide(
  results: readonly FileResult[],
  failures: readonly FileFailure[],
  accepted: readonly AcceptedEntry[],
  acceptedFile: string,
  partialFiles?: ReadonlySet<string>
): MutationDecision {
  const ran = new Set(results.map(result => result.file));
  const all = results.flatMap(result => result.mutants);
  const keys = new Set(all.map(keyText));
  const acceptedKeys = new Set(accepted.map(keyText));
  const survivors = all.filter(mutant => isSurvivor(mutant.status)).map(({ status, lineNumber, ...key }) => ({ ...key, status, lineNumber, accepted: acceptedKeys.has(keyText(key)) }));
  const unaccepted = survivors.filter(survivor => !survivor.accepted);
  const stale = accepted.filter(entry => ran.has(entry.file) && !partialFiles?.has(entry.file) && !keys.has(keyText(entry)));
  const problems = [
    ...failures.map(failureProblem),
    ...unaccepted.slice(0, SHOWN_SURVIVOR_LIMIT).map(survivor => survivorProblem(survivor, acceptedFile)),
    ...(unaccepted.length > SHOWN_SURVIVOR_LIMIT
      ? [`${unaccepted.length - SHOWN_SURVIVOR_LIMIT} more survivors are not in the accepted list. Fix: read each survivor with "accepted": false in ${SURVIVORS_FILE}, and add a test that fails on it or an entry with a reason to ${acceptedFile}.`]
      : []),
    ...stale.map(entry => staleProblem(entry, acceptedFile))
  ];
  return { survivors, unaccepted, stale, problems, exitCode: failures.length === 0 && unaccepted.length === 0 && stale.length === 0 ? 0 : 1 };
}

function countsText(counts: StatusCounts): string {
  return MUTANT_STATUSES.map(status => `${counts[status]} ${STATUS_LABELS[status]}`).join(', ');
}

export function formatFileLine(result: FileResult): string {
  return `mutate ${result.file}: ${result.mutants.length} mutants; ${countsText(countStatuses(result.mutants))}; ${result.reused} reused; ${result.seconds.toFixed(1)}s`;
}

const FAILURE_LABELS: Readonly<Record<FileFailure['kind'], string>> = {
  'no-direct-test': 'no direct test file',
  'run-failed': 'the run did not end',
  'parse-failed': 'Stryker cannot parse the file',
  'bad-report': 'the report is not valid JSON'
};

export function formatFailureLine(failure: FileFailure): string {
  return `mutate ${failure.file}: ${failure.mutantCount} mutants; ${FAILURE_LABELS[failure.kind]}`;
}

export function formatEmptyLine(file: string): string {
  return `mutate ${file}: 0 mutants; no Stryker run`;
}

export interface MutationTotal {
  files: number;
  survivors: number;
  unaccepted: number;
}

export function formatTotalLine(results: readonly FileResult[], failures: readonly FileFailure[], emptyFiles: number, decision: MutationDecision, seconds: number): string {
  const mutants = results.flatMap(result => result.mutants);
  const reused = results.reduce((sum, result) => sum + result.reused, 0);
  const files = results.length + failures.length + emptyFiles;
  return `mutate total: ${files} files; ${mutants.length} mutants; ${countsText(countStatuses(mutants))}; ${reused} reused; ${decision.survivors.length} survivors, ${decision.unaccepted.length} not accepted, ${decision.stale.length} stale entries; ${seconds.toFixed(1)}s`;
}

const TOTAL_PATTERN = /\bmutate total: (\d+) files; .*; (\d+) survivors, (\d+) not accepted, \d+ stale entries; [\d.]+s\s*$/m;

export function parseMutationTotal(output: string): MutationTotal | undefined {
  const match = TOTAL_PATTERN.exec(output);
  return match === null ? undefined : { files: Number(match[1]), survivors: Number(match[2]), unaccepted: Number(match[3]) };
}

export function noTargetsLine(reason: string): string {
  return `mutate: 0 target files, because ${reason}. The run passes.`;
}

const IMPORT_PATTERNS: readonly RegExp[] = [
  /^\s*import\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm,
  /^\s*export\s+(?!type\s)[^'";]*?\sfrom\s+['"]([^'"]+)['"]/gm,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
];

export function runtimeImports(text: string): string[] {
  return [...new Set(IMPORT_PATTERNS.flatMap(pattern => [...text.matchAll(pattern)].map(match => match[1])))];
}

export function withoutExtension(file: string): string {
  return file.replace(/\.(?:ts|js|mts|mjs)$/, '');
}

export function importTargets(testFile: string, text: string): string[] {
  return runtimeImports(text)
    .filter(specifier => specifier.startsWith('.'))
    .map(specifier => withoutExtension(path.posix.normalize(path.posix.join(path.posix.dirname(testFile), specifier))));
}

export function importsModule(testFile: string, text: string, target: string): boolean {
  const module = withoutExtension(target);
  const index = module.endsWith('/index') ? module.slice(0, -'/index'.length) : undefined;
  return importTargets(testFile, text).some(imported => imported === module || imported === index);
}

export function directTests(target: string, testSources: ReadonlyArray<{ file: string; text: string }>): string[] {
  return testSources.filter(source => importsModule(source.file, source.text, target)).map(source => source.file).sort();
}

export function isCoreTarget(file: string): boolean {
  return file.startsWith(`${CORE_ROOT}/`) && file.endsWith('.ts') && !file.endsWith('.d.ts');
}

export interface TestSource {
  file: string;
  text: string;
}

export interface TargetChanges {
  coreFiles: readonly string[];
  changed: readonly string[];
  testSources: readonly TestSource[];
  baseTestSources: readonly TestSource[];
  acceptedFiles: readonly string[];
  includeUnchangedTestTargets?: boolean;
}

export function isDirectTestFile(file: string): boolean {
  return file.endsWith('.test.ts') && DIRECT_TEST_ROOTS.some(root => file.startsWith(`${root}/`));
}

export function isTestHelper(file: string): boolean {
  return file.startsWith('tests/') && !file.endsWith('.test.ts');
}

export function defaultTargets({ coreFiles, changed, testSources, baseTestSources, acceptedFiles, includeUnchangedTestTargets = true }: TargetChanges): string[] {
  const changedSet = new Set(changed);
  const named = new Set(acceptedFiles);
  if (!includeUnchangedTestTargets) {
    return coreFiles.filter(file => changedSet.has(file) || named.has(file)).sort();
  }
  const helpers = new Set(changed.filter(isTestHelper).map(withoutExtension));
  const changedTests = new Set([
    ...changed.filter(isDirectTestFile),
    ...testSources.filter(source => importTargets(source.file, source.text).some(imported => helpers.has(imported))).map(source => source.file)
  ]);
  const sources = [...testSources, ...baseTestSources].filter(source => changedTests.has(source.file));
  return coreFiles.filter(file => changedSet.has(file) || named.has(file) || directTests(file, sources).length > 0).sort();
}

export function defaultConcurrency(cores: number): number {
  return Math.max(1, Math.floor(cores / 2));
}

function argumentProblem(detail: string): string {
  return `mutate ${detail}. Fix: run ${MUTATE_COMMAND} with no argument, with -- ${ALL_FLAG}, or with -- and one or more files under ${CORE_ROOT}; add ${SINCE_FLAG} <commit>, ${CONCURRENCY_FLAG} <n>, or ${ACCEPTED_FLAG} <file> as needed.`;
}

export function parseArguments(args: readonly string[]): ParsedArguments {
  const options: MutateOptions = { files: [], all: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const next = args[index + 1];
    if (arg === ALL_FLAG) {
      options.all = true;
    } else if (arg === SINCE_FLAG || arg === CONCURRENCY_FLAG || arg === ACCEPTED_FLAG) {
      if (next === undefined || next.startsWith('--')) return { problem: argumentProblem(`needs a value after ${arg}`) };
      index += 1;
      if (arg === SINCE_FLAG) options.since = next;
      if (arg === ACCEPTED_FLAG) options.accepted = next;
      if (arg === CONCURRENCY_FLAG) {
        const value = Number(next);
        if (!Number.isInteger(value) || value < 1) return { problem: argumentProblem(`needs a whole number of 1 or more after ${CONCURRENCY_FLAG}, and received "${next}"`) };
        options.concurrency = value;
      }
    } else if (arg.startsWith('--')) {
      return { problem: argumentProblem(`does not know the argument ${arg}`) };
    } else {
      options.files.push(arg);
    }
  }
  if (options.all && options.files.length > 0) return { problem: argumentProblem(`received ${ALL_FLAG} and file paths together`) };
  if (options.since !== undefined && (options.all || options.files.length > 0)) return { problem: argumentProblem(`received ${SINCE_FLAG} with ${ALL_FLAG} or file paths, and ${SINCE_FLAG} applies only to the default targets`) };
  return { options };
}

export function fileSlug(file: string): string {
  return file.replace(/[^a-zA-Z0-9.-]/g, character => `_${(character.codePointAt(0) ?? 0).toString(16)}_`);
}

export function lockRefusal(file: string, holder: LockHolder | undefined, alive: boolean): string {
  if (holder === undefined) {
    return `mutate cannot start, because the lock ${file} exists and holds no valid process id and start time. Fix: make sure that no other mutate run is in progress, remove ${file}, and run ${MUTATE_COMMAND} again.`;
  }
  if (alive) {
    return `mutate cannot start, because the process ${holder.pid}, which started at ${holder.startedAt}, holds the lock ${file}. Fix: wait for the process ${holder.pid} to end, or, if no mutate run is in progress, remove ${file}, and run ${MUTATE_COMMAND} again.`;
  }
  return `mutate cannot start, because the lock ${file} names the process ${holder.pid}, which started at ${holder.startedAt}, and that process does not exist, so its run ended without a release of the lock. Fix: remove ${file}, and run ${MUTATE_COMMAND} again.`;
}

export interface LineRange {
  start: number;
  end: number;
}

const HUNK_PATTERN = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: LineRange[] = [{ ...sorted[0] }];
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index];
    const last = merged[merged.length - 1];
    if (current.start <= last.end + 1) {
      last.end = Math.max(last.end, current.end);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

export function parseDiffLineRanges(diffText: string): Map<string, LineRange[]> {
  const byFile = new Map<string, LineRange[]>();
  let currentFile: string | undefined;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      currentFile = target === '/dev/null' ? undefined : (target.startsWith('b/') ? target.slice(2) : target);
      continue;
    }
    if (currentFile === undefined || !line.startsWith('@@ ')) continue;
    const match = HUNK_PATTERN.exec(line);
    if (match === null) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count === 0) continue;
    const list = byFile.get(currentFile) ?? [];
    list.push({ start, end: start + count - 1 });
    byFile.set(currentFile, list);
  }
  const merged = new Map<string, LineRange[]>();
  for (const [file, ranges] of byFile) merged.set(file, mergeRanges(ranges));
  return merged;
}

export function mutateDescriptors(file: string, ranges?: readonly LineRange[]): string[] {
  if (ranges === undefined || ranges.length === 0) return [file];
  return ranges.map(range => `${file}:${range.start}-${range.end}`);
}

export function overlapsRanges(startLine: number, endLine: number, ranges: readonly LineRange[]): boolean {
  return ranges.some(range => startLine <= range.end && endLine >= range.start);
}

const REUSED_PATTERN = /(\d+) of (\d+) mutant result\(s\) are reused/;

export function reusedCount(log: string): number {
  const match = REUSED_PATTERN.exec(log.replace(/\u001b\[[0-9;]*m/g, ''));
  return match === null ? 0 : Number(match[1]);
}
