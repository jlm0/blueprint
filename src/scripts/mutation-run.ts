import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { Instrumenter } from '@stryker-mutator/instrumenter';
import { childEnv, readRecord } from './certify-runner';
import {
  ACCEPTED_LIST_FILE,
  CORE_ROOT,
  DIRECT_TEST_ROOTS,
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
  keyMutants,
  noTargetsLine,
  parseAcceptedList,
  reusedCount,
  type AcceptedEntry,
  type FileFailure,
  type FileResult,
  type MutateOptions,
  type ReportMutant
} from './mutation-rules';

export const TIMEOUT_MS = 20000;
export const RECORD_FILE = '.blueprint-artifacts/certification/record.json';
const SANDBOX_IGNORES: readonly string[] = ['dist', '.claude', '.codex', '.turbo', '.blueprint-artifacts', '.agent-workstream', 'docs'];
const NODE_ARGS: readonly string[] = ['--import', 'tsx', '--import', './tests/support/no-external-work.ts', '--test-reporter=tap', '-r', '{{hookFile}}', '{{testFile}}'];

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
  const tracked = git(root, ['diff', '--name-only', base]).split('\n');
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']).split('\n');
  return [...new Set([...tracked, ...untracked].filter(Boolean))];
}

interface Targets {
  files: string[];
  emptyReason?: string;
}

function chooseTargets(options: MutateRunOptions, coreFiles: readonly string[], testsOf: (file: string) => string[]): Targets {
  if (options.all) return { files: [...coreFiles], ...(coreFiles.length === 0 ? { emptyReason: `${CORE_ROOT} holds no .ts file` } : {}) };
  if (options.files.length > 0) {
    const files = [...new Set(options.files.map(file => posix(path.normalize(file))))];
    const missing = files.filter(file => !existsSync(path.join(options.root, file)));
    if (missing.length > 0) throw new Error(`mutate cannot find the files ${missing.join(', ')}. Fix: give the path of each file from the repo root, such as ${CORE_ROOT}/markup.ts.`);
    return { files };
  }
  let base = options.since;
  if (base === undefined) {
    const lastCertified = readRecord(path.join(options.root, RECORD_FILE), options.root).lastCertified;
    if (lastCertified === null) return { files: [...coreFiles] };
    base = lastCertified.commit;
  }
  const files = defaultTargets(coreFiles, testsOf, changedFiles(options.root, base));
  return { files, ...(files.length === 0 ? { emptyReason: `no file under ${CORE_ROOT} and no direct test file changed after the commit ${base}` } : {}) };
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

async function countMutants(root: string, file: string): Promise<number> {
  const instrumenter = new Instrumenter(SILENT_LOG);
  const result = await instrumenter.instrument([{ name: file, content: readFileSync(path.join(root, file), 'utf8'), mutate: true }], { plugins: null, excludedMutations: [], ignorers: [], noHeader: false });
  return result.mutants.length;
}

function strykerConfig(target: string, tests: readonly string[], concurrency: number, directory: string): Record<string, unknown> {
  return {
    testRunner: 'tap',
    plugins: ['@stryker-mutator/tap-runner'],
    checkers: [],
    mutate: [target],
    tap: { testFiles: tests, nodeArgs: NODE_ARGS },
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
}

interface StrykerReport {
  files: Record<string, { source: string; mutants: ReportMutant[] }>;
}

async function mutateFile(root: string, target: string, tests: readonly string[], concurrency: number): Promise<FileResult | FileFailure> {
  const directory = `${MUTATION_ROOT}/${fileSlug(target)}`;
  mkdirSync(path.join(root, directory), { recursive: true });
  const configFile = `${directory}/stryker.config.json`;
  const logFile = `${directory}/stryker.log`;
  const reportFile = path.join(root, directory, 'report.json');
  writeFileSync(path.join(root, configFile), `${JSON.stringify(strykerConfig(target, tests, concurrency, directory), null, 2)}\n`);
  const started = Date.now();
  rmSync(reportFile, { force: true });
  const code = await runStryker(root, configFile, logFile);
  const seconds = (Date.now() - started) / 1000;
  const reportText = existsSync(reportFile) ? readFileSync(reportFile, 'utf8') : undefined;
  if (code !== 0 || reportText === undefined) {
    return { file: target, mutantCount: 0, kind: 'run-failed', detail: `exit code ${code}, log ${logFile}` };
  }
  const report = JSON.parse(reportText) as StrykerReport;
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

export async function runMutate(options: MutateRunOptions): Promise<MutateOutcome> {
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
  const targets = chooseTargets(options, coreFiles, testsOf);
  if (targets.files.length === 0) {
    print(noTargetsLine(targets.emptyReason ?? 'the run has no target'));
    return { exitCode: 0, lines };
  }
  const concurrency = options.concurrency ?? defaultConcurrency(options.cores ?? availableParallelism());
  print(`mutate: ${targets.files.length} target files, concurrency ${concurrency}, timeoutMS ${TIMEOUT_MS}`);
  const results: FileResult[] = [];
  const failures: FileFailure[] = [];
  let emptyFiles = 0;
  for (const target of targets.files) {
    const mutantCount = await countMutants(options.root, target);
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
    const outcome = await mutateFile(options.root, target, tests, concurrency);
    if ('kind' in outcome) {
      failures.push({ ...outcome, mutantCount });
      print(formatFailureLine({ ...outcome, mutantCount }));
    } else {
      results.push(outcome);
      print(formatFileLine(outcome));
    }
  }
  const decision = decide(results, failures, accepted, acceptedFile);
  mkdirSync(path.join(options.root, MUTATION_ROOT), { recursive: true });
  writeFileSync(path.join(options.root, SURVIVORS_FILE), `${JSON.stringify({ files: results.map(result => result.file), survivors: decision.survivors, stale: decision.stale }, null, 2)}\n`);
  print(formatTotalLine(results, failures, emptyFiles, decision, (Date.now() - started) / 1000));
  print(`survivors: ${SURVIVORS_FILE}`);
  for (const problem of decision.problems) print(`- ${problem}`);
  return { exitCode: decision.exitCode, lines };
}
