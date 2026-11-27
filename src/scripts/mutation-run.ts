import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Instrumenter } from '@stryker-mutator/instrumenter';
import { childEnv, readRecord } from './certify-runner';
import { hashInputs, targetDigest, DIGEST_ROOTS, type DigestInput } from './mutation-digest';
import { takeMutateLock } from './mutation-lock';
import {
  ACCEPTED_LIST_FILE,
  BASELINE_FILE,
  CORE_ROOT,
  DIRECT_TEST_ROOTS,
  LOCK_FILE,
  MUTATE_COMMAND,
  MUTATION_ROOT,
  SINCE_FLAG,
  SURVIVORS_FILE,
  ALL_FLAG,
  decide,
  defaultConcurrency,
  defaultTargets,
  directTests,
  fileSlug,
  formatEmptyLine,
  formatFailureLine,
  formatFileLine,
  formatTotalLine,
  isCoreTarget,
  isDirectTestFile,
  keyMutants,
  mutateDescriptors,
  noTargetsLine,
  overlapsRanges,
  parseAcceptedList,
  parseDiffLineRanges,
  reusedCount,
  type AcceptedEntry,
  type FileFailure,
  type FileResult,
  type LineRange,
  type MutateOptions,
  type ReportMutant,
  type TestSource
} from './mutation-rules';

export const TIMEOUT_MS = 20000;
export const RECORD_FILE = '.blueprint-artifacts/certification/record.json';
const SANDBOX_IGNORES: readonly string[] = ['dist', '.claude', '.codex', '.turbo', '.blueprint-artifacts', '.agent-workstream', 'docs'];
const RUNNER_PLUGIN = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'stryker-node-test-runner.mjs')).href;

export interface MutateRunOptions extends MutateOptions {
  root: string;
  print: (line: string) => void;
  cores?: number;
}

export interface MutateOutcome {
  exitCode: number;
  lines: string[];
}

function posix(file: string): string {
  return file.split(path.sep).join('/');
}

function listFiles(root: string, directory: string, accept: (file: string) => boolean): string[] {
  const full = path.join(root, directory);
  if (!existsSync(full)) return [];
  return readdirSync(full, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => posix(path.relative(root, path.join(entry.parentPath, entry.name))))
    .filter(accept)
    .sort();
}

function git(root: string, args: readonly string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`"git ${args.join(' ')}" failed: ${String(result.error ?? result.stderr).trim()} Fix: run that command in ${root} and correct its error, or run ${MUTATE_COMMAND} -- ${ALL_FLAG}.`);
  }
  return result.stdout;
}

function changedFiles(root: string, base: string): string[] {
  const commitCheck = spawnSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd: root, encoding: 'utf8' });
  if (commitCheck.status !== 0) {
    throw new Error(`mutate cannot find the commit ${base} in git. Fix: run ${MUTATE_COMMAND} -- ${SINCE_FLAG} <commit> with a commit that exists, or ${MUTATE_COMMAND} -- ${ALL_FLAG}.`);
  }
  const tracked = git(root, ['diff', '--name-only', '--relative', base]).split('\n');
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']).split('\n');
  return [...new Set([...tracked, ...untracked].filter(Boolean))];
}

function textAtCommit(root: string, base: string, file: string): string | undefined {
  const result = spawnSync('git', ['show', `${base}:./${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return result.error === undefined && result.status === 0 ? result.stdout : undefined;
}

function relativeToRoot(root: string, file: string): string {
  return posix(path.relative(root, path.resolve(root, file)));
}

function namedFiles(root: string, list: string, text: string | undefined): string[] {
  if (text === undefined) return [];
  const parsed = parseAcceptedList(text, list);
  return 'problem' in parsed ? [] : parsed.entries.map(entry => entry.file);
}

interface Targets {
  files: string[];
  base?: string;
  changed: readonly string[];
  acceptedFiles: readonly string[];
  emptyReason?: string;
}

interface TargetContext {
  options: MutateRunOptions;
  coreFiles: readonly string[];
  testSources: readonly TestSource[];
  acceptedFile: string;
  accepted: readonly AcceptedEntry[];
}

function argumentFiles(root: string, files: readonly string[]): string[] {
  const relative = [...new Set(files.map(file => relativeToRoot(root, file)))];
  const outside = relative.filter(file => file === '' || file.startsWith('../') || file === '..' || path.isAbsolute(file));
  if (outside.length > 0) throw new Error(`mutate cannot take the files ${outside.join(', ')}, because they are outside the folder of the run ${root}. Fix: run ${MUTATE_COMMAND} in the repo root, and give the path of each file under ${CORE_ROOT}, such as ${CORE_ROOT}/markup.ts.`);
  const missing = relative.filter(file => !existsSync(path.join(root, file)));
  if (missing.length > 0) throw new Error(`mutate cannot find the files ${missing.join(', ')}. Fix: give the path of each file from the repo root, such as ${CORE_ROOT}/markup.ts.`);
  return relative;
}

function readBaselineCommit(root: string): string | undefined {
  const file = path.join(root, BASELINE_FILE);
  if (!existsSync(file)) return undefined;
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { commit?: unknown };
  return typeof parsed.commit === 'string' && parsed.commit.length > 0 ? parsed.commit : undefined;
}

function isAncestorCommit(root: string, ancestor: string, descendant: string): boolean {
  const check = spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd: root, encoding: 'utf8' });
  return check.error === undefined && check.status === 0;
}

function chooseTargets({ options, coreFiles, testSources, acceptedFile, accepted }: TargetContext): Targets {
  if (options.all) return { files: [...coreFiles], changed: [], acceptedFiles: [], ...(coreFiles.length === 0 ? { emptyReason: `${CORE_ROOT} holds no .ts file` } : {}) };
  if (options.files.length > 0) return { files: argumentFiles(options.root, options.files), changed: [], acceptedFiles: [] };
  let base = options.since;
  let baseSource: 'explicit' | 'certified' | 'baseline' = 'explicit';
  if (base === undefined) {
    const lastCertified = readRecord(path.join(options.root, RECORD_FILE), options.root).lastCertified?.commit;
    const baseline = readBaselineCommit(options.root);
    if (lastCertified !== undefined && baseline !== undefined) {
      if (isAncestorCommit(options.root, baseline, lastCertified)) {
        base = lastCertified;
        baseSource = 'certified';
      } else {
        base = baseline;
        baseSource = 'baseline';
      }
    } else if (baseline !== undefined) {
      base = baseline;
      baseSource = 'baseline';
    } else {
      base = lastCertified;
      baseSource = 'certified';
    }
    if (base === undefined) return { files: [...coreFiles], changed: [], acceptedFiles: [] };
  }
  const changed = changedFiles(options.root, base);
  const baseTestSources = changed.filter(isDirectTestFile).flatMap(file => {
    const text = textAtCommit(options.root, base, file);
    return text === undefined ? [] : [{ file, text }];
  });
  const list = relativeToRoot(options.root, acceptedFile);
  const acceptedFiles = changed.includes(list) ? [...accepted.map(entry => entry.file), ...namedFiles(options.root, list, textAtCommit(options.root, base, list))] : [];
  const files = defaultTargets({ coreFiles, changed, testSources, baseTestSources, acceptedFiles, includeUnchangedTestTargets: baseSource !== 'baseline' });
  return { files, base, changed, acceptedFiles, ...(files.length === 0 ? { emptyReason: `no file under ${CORE_ROOT}, no direct test file, no helper of a direct test file, and no file in the accepted list changed after the commit ${base}` } : {}) };
}

function targetLineRanges(root: string, targets: Targets, target: string): readonly LineRange[] | undefined {
  if (targets.base === undefined) return undefined;
  if (!targets.changed.includes(target)) return undefined;
  if (targets.acceptedFiles.includes(target)) return undefined;
  if (textAtCommit(root, targets.base, target) === undefined) return undefined;
  const diffText = git(root, ['diff', '-U0', '--relative', targets.base, '--', target]);
  const ranges = parseDiffLineRanges(diffText).get(target);
  return ranges === undefined || ranges.length === 0 ? undefined : ranges;
}

function digestInputs(root: string): DigestInput[] {
  return hashInputs(root, git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...DIGEST_ROOTS]).split('\0').filter(Boolean));
}

const SILENT_LOG = {
  isDebugEnabled: () => false,
  isTraceEnabled: () => false,
  isInfoEnabled: () => false,
  isWarnEnabled: () => false,
  isErrorEnabled: () => false,
  isFatalEnabled: () => false,
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {}
};

async function countMutants(root: string, file: string, ranges?: readonly LineRange[]): Promise<number> {
  const instrumenter = new Instrumenter(SILENT_LOG);
  const result = await instrumenter.instrument([{ name: file, content: readFileSync(path.join(root, file), 'utf8'), mutate: true }], { plugins: null, excludedMutations: [], ignorers: [], noHeader: false });
  if (ranges === undefined) return result.mutants.length;
  return result.mutants.filter(mutant => overlapsRanges(mutant.location.start.line, mutant.location.end.line, ranges)).length;
}

function strykerConfig(descriptors: readonly string[], tests: readonly string[], concurrency: number, directory: string): Record<string, unknown> {
  return {
    testRunner: 'node-test',
    plugins: [RUNNER_PLUGIN],
    checkers: [],
    mutate: descriptors,
    testRunnerNodeArgs: ['--import', 'tsx'],
    nodeTest: { testFiles: tests },
    coverageAnalysis: 'perTest',
    concurrency,
    timeoutMS: TIMEOUT_MS,
    reporters: ['json', 'progress-append-only'],
    jsonReporter: { fileName: `${directory}/report.json` },
    incremental: true,
    incrementalFile: `${directory}/incremental.json`,
    tempDirName: `${MUTATION_ROOT}/tmp`,
    cleanTempDir: 'always',
    ignorePatterns: SANDBOX_IGNORES,
    thresholds: { high: 80, low: 60, break: null }
  };
}

let activeChild: ChildProcess | undefined;
let activeRelease: (() => void) | undefined;

function runStryker(root: string, configFile: string, logFile: string): Promise<number> {
  const strykerBin = path.join(root, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js');
  const log = openSync(path.join(root, logFile), 'w');
  return new Promise(resolve => {
    const child = spawn(process.execPath, [strykerBin, 'run', configFile], { cwd: root, env: childEnv(), stdio: ['ignore', log, log] });
    activeChild = child;
    child.on('error', () => resolve(1));
    child.on('close', code => {
      activeChild = undefined;
      closeSync(log);
      resolve(code ?? 1);
    });
  });
}

export function stopActiveRun(signal: NodeJS.Signals): void {
  activeChild?.kill(signal);
  activeRelease?.();
}

interface StrykerReport {
  files: Record<string, { source: string; mutants: ReportMutant[] }>;
}

function isReport(value: unknown): value is StrykerReport {
  return typeof value === 'object' && value !== null && typeof (value as { files?: unknown }).files === 'object' && (value as { files?: unknown }).files !== null;
}

function resetStaleIncremental(root: string, directory: string, digest: string): void {
  const digestFile = path.join(root, directory, 'incremental.digest');
  const stored = existsSync(digestFile) ? readFileSync(digestFile, 'utf8').trim() : undefined;
  if (stored === digest) return;
  rmSync(path.join(root, directory, 'incremental.json'), { force: true });
  writeFileSync(digestFile, `${digest}\n`);
}

async function mutateFile(root: string, target: string, descriptors: readonly string[], tests: readonly string[], concurrency: number, digest: string): Promise<FileResult | FileFailure> {
  const directory = `${MUTATION_ROOT}/${fileSlug(target)}`;
  mkdirSync(path.join(root, directory), { recursive: true });
  resetStaleIncremental(root, directory, digest);
  const configFile = `${directory}/stryker.config.json`;
  const logFile = `${directory}/stryker.log`;
  const reportFile = path.join(root, directory, 'report.json');
  writeFileSync(path.join(root, configFile), `${JSON.stringify(strykerConfig(descriptors, tests, concurrency, directory), null, 2)}\n`);
  const started = Date.now();
  rmSync(reportFile, { force: true });
  const code = await runStryker(root, configFile, logFile);
  const seconds = (Date.now() - started) / 1000;
  const reportText = existsSync(reportFile) ? readFileSync(reportFile, 'utf8') : undefined;
  if (code !== 0 || reportText === undefined) {
    return { file: target, mutantCount: 0, kind: 'run-failed', detail: `exit code ${code}, log ${logFile}` };
  }
  let report: unknown;
  try {
    report = JSON.parse(reportText);
  } catch (error) {
    return { file: target, mutantCount: 0, kind: 'bad-report', detail: error instanceof Error ? error.message : String(error), report: `${directory}/report.json`, incremental: `${directory}/incremental.json` };
  }
  if (!isReport(report)) return { file: target, mutantCount: 0, kind: 'bad-report', detail: 'it holds no "files" object', report: `${directory}/report.json`, incremental: `${directory}/incremental.json` };
  const entry = report.files[target] ?? Object.entries(report.files).find(([name]) => posix(name).endsWith(target))?.[1];
  if (entry === undefined) return { file: target, mutantCount: 0, kind: 'run-failed', detail: `the report ${directory}/report.json holds no entry for the file, log ${logFile}` };
  return { file: target, mutants: keyMutants(target, entry.source, entry.mutants), reused: reusedCount(readFileSync(path.join(root, logFile), 'utf8')), seconds };
}

function readAccepted(root: string, file: string): AcceptedEntry[] {
  const full = path.resolve(root, file);
  if (!existsSync(full)) throw new Error(`The accepted list ${file} does not exist. Fix: write ${file} with the content {"accepted": []}.`);
  const parsed = parseAcceptedList(readFileSync(full, 'utf8'), file);
  if ('problem' in parsed) throw new Error(parsed.problem);
  return parsed.entries;
}

async function countOrFailure(root: string, file: string, ranges?: readonly LineRange[]): Promise<number | FileFailure> {
  try {
    return await countMutants(root, file, ranges);
  } catch (error) {
    const first = (error instanceof Error ? error.message : String(error)).split('\n')[0].trim();
    const marker = `${file}: `;
    const detail = first.includes(marker) ? first.slice(first.lastIndexOf(marker) + marker.length) : first;
    return { file, mutantCount: 0, kind: 'parse-failed', detail };
  }
}

export async function runMutate(options: MutateRunOptions): Promise<MutateOutcome> {
  mkdirSync(path.join(options.root, MUTATION_ROOT), { recursive: true });
  const release = takeMutateLock(path.join(options.root, LOCK_FILE), { pid: process.pid, startedAt: new Date().toISOString() }, LOCK_FILE);
  activeRelease = release;
  try {
    return await runLocked(options);
  } finally {
    activeRelease = undefined;
    release();
  }
}

async function runLocked(options: MutateRunOptions): Promise<MutateOutcome> {
  const lines: string[] = [];
  const print = (line: string): void => {
    lines.push(line);
    options.print(line);
  };
  const started = Date.now();
  const acceptedFile = options.accepted ?? ACCEPTED_LIST_FILE;
  const accepted = readAccepted(options.root, acceptedFile);
  const testSources = DIRECT_TEST_ROOTS.flatMap(directory => listFiles(options.root, directory, file => file.endsWith('.test.ts')))
    .map(file => ({ file, text: readFileSync(path.join(options.root, file), 'utf8') }));
  const testsOf = (file: string): string[] => directTests(file, testSources);
  const coreFiles = listFiles(options.root, CORE_ROOT, isCoreTarget);
  const targets = chooseTargets({ options, coreFiles, testSources, acceptedFile, accepted });
  const results: FileResult[] = [];
  const failures: FileFailure[] = [];
  const partialFiles = new Set<string>();
  let emptyFiles = 0;
  if (targets.files.length === 0) {
    print(noTargetsLine(targets.emptyReason ?? 'the run has no target'));
  } else {
    const concurrency = options.concurrency ?? defaultConcurrency(options.cores ?? availableParallelism());
    print(`mutate: ${targets.files.length} target files, concurrency ${concurrency}, timeoutMS ${TIMEOUT_MS}`);
    const inputs = digestInputs(options.root);
    for (const target of targets.files) {
      const ranges = targetLineRanges(options.root, targets, target);
      if (ranges !== undefined) partialFiles.add(target);
      const mutantCount = await countOrFailure(options.root, target, ranges);
      if (typeof mutantCount !== 'number') {
        failures.push(mutantCount);
        print(formatFailureLine(mutantCount));
        continue;
      }
      if (mutantCount === 0) {
        emptyFiles += 1;
        print(formatEmptyLine(target));
        continue;
      }
      const tests = testsOf(target);
      if (tests.length === 0) {
        const failure: FileFailure = { file: target, mutantCount, kind: 'no-direct-test' };
        failures.push(failure);
        print(formatFailureLine(failure));
        continue;
      }
      const descriptors = mutateDescriptors(target, ranges);
      const digest = `${targetDigest(inputs, target)}\n${descriptors.join(',')}`;
      const outcome = await mutateFile(options.root, target, descriptors, tests, concurrency, digest);
      if ('kind' in outcome) {
        failures.push({ ...outcome, mutantCount });
        print(formatFailureLine({ ...outcome, mutantCount }));
      } else {
        results.push(outcome);
        print(formatFileLine(outcome));
      }
    }
  }
  const decision = decide(results, failures, accepted, acceptedFile, partialFiles);
  writeFileSync(path.join(options.root, SURVIVORS_FILE), `${JSON.stringify({ files: results.map(result => result.file), survivors: decision.survivors, stale: decision.stale }, null, 2)}\n`);
  print(formatTotalLine(results, failures, emptyFiles, decision, (Date.now() - started) / 1000));
  print(`survivors: ${SURVIVORS_FILE}`);
  for (const problem of decision.problems) print(`- ${problem}`);
  return { exitCode: decision.exitCode, lines };
}
