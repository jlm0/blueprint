import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import path from 'node:path';
import type { Gate } from './certify-gates';
import {
  earlierResult,
  emptyRecord,
  exitCodeOf,
  formatGateLine,
  formatLock,
  formatRunEnd,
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
  runId,
  runReasons,
  shouldStop,
  stateOf,
  statusAfterRun,
  unreadableRecord,
  unfinishedRun,
  type CertifyRecord,
  type CertifyRun,
  type GateResult,
  type LockHolder,
  type TreeState
} from './certify-rules';
import { parseMutationTotal } from './mutation-rules';
import { ACCEPT_SIDECARS, joinHashes, parseSidecarLines } from './sidecar-rules';
import { sidecarPlanInputs, sidecarStore } from './sidecar-store';

export interface GatePlan {
  hash: string;
  cached: boolean;
  skip?: string;
}

export interface GateCommand {
  file: string;
  args: string[];
}

export interface CertifyHost {
  plan(gate: Gate): GatePlan;
  command(gate: Gate): GateCommand;
  tree(): TreeState;
  certified?(gates: readonly GateResult[]): Promise<string[]>;
}

export interface TurboHostOptions {
  acceptSidecars?: boolean;
}

export interface CertifyOptions {
  gates: readonly Gate[];
  host: CertifyHost;
  directory: string;
  cwd: string;
  keepGoing: boolean;
  print: (line: string) => void;
  now?: () => Date;
}

export interface CertifyOutcome {
  run: CertifyRun;
  exitCode: number;
  recordPath: string;
}

const OUTPUT_LIMIT = 512 * 1024 * 1024;

export function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TURBO_TELEMETRY_DISABLED: '1' };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runSync(cwd: string, file: string, args: readonly string[]): string {
  const result = spawnSync(file, args, { cwd, env: childEnv(), encoding: 'utf8', maxBuffer: OUTPUT_LIMIT });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`"${[path.basename(file), ...args].join(' ')}" failed: ${String(result.error ?? result.stderr).trim()} Fix: run that command in ${cwd} and correct its error.`);
  }
  return result.stdout;
}

export function turboHost(cwd: string, options: TurboHostOptions = {}): CertifyHost {
  const turbo = path.join(cwd, 'node_modules', '.bin', 'turbo');
  const passThrough = (gate: Gate): string[] => (gate.kind === 'sidecars' && options.acceptSidecars === true ? ['--', ACCEPT_SIDECARS] : []);
  return {
    plan(gate) {
      const summary = JSON.parse(runSync(cwd, turbo, ['run', gate.name, '--dry=json', ...passThrough(gate)])) as { tasks: Array<{ task: string; hash: string; cache: { status: string } }> };
      const task = summary.tasks.find(planned => planned.task === gate.name);
      if (task === undefined) throw new Error(`turbo planned no task "${gate.name}". Fix: declare the task "${gate.name}" in turbo.json.`);
      if (gate.kind === 'sidecars') {
        const inputs = sidecarPlanInputs(cwd);
        return { hash: joinHashes(task.hash, inputs.digest), cached: false, ...(inputs.skip === undefined ? {} : { skip: inputs.skip }) };
      }
      return { hash: task.hash, cached: gate.mode === 'cached' && task.cache.status === 'HIT' };
    },
    command(gate) {
      const force = gate.mode === 'always' ? ['--force'] : [];
      return { file: turbo, args: ['run', gate.name, '--concurrency=1', '--output-logs=full', ...force, ...passThrough(gate)] };
    },
    async certified(gates) {
      const refreshed = gates.filter(gate => gate.sidecars !== undefined && gate.status === 'pass');
      if (refreshed.length === 0) return [];
      const { checkSidecars } = await import('./sidecar-check');
      const lines: string[] = [];
      const { decision } = await checkSidecars({ root: cwd, store: sidecarStore(cwd), accept: true, print: line => lines.push(`refreshed ${line}`) });
      return decision.status === 'fail' ? [...lines, ...decision.problems.map(problem => `- ${problem}`)] : lines;
    },
    tree() {
      const commit = runSync(cwd, 'git', ['rev-parse', 'HEAD']).trim();
      const changes = runSync(cwd, 'git', ['status', '--porcelain=v1', '--untracked-files=normal']).split('\n').filter(Boolean).map(line => line.slice(3));
      return { commit, clean: changes.length === 0, changes };
    }
  };
}

const LOCK_ATTEMPTS = 3;
const RELEASE_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function readIfPresent(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

export function takeLock(lockPath: string, holder: LockHolder, file: string): () => void {
  const content = formatLock(holder);
  const temporary = `${lockPath}.${randomUUID()}.tmp`;
  writeFileSync(temporary, content);
  try {
    for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
      try {
        linkSync(temporary, lockPath);
        return () => {
          if (readIfPresent(lockPath) === content) rmSync(lockPath, { force: true });
        };
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
      const seen = readIfPresent(lockPath);
      if (seen === undefined) continue;
      const current = parseLock(seen);
      throw new Error(lockRefusal(file, current, current !== undefined && processExists(current.pid)));
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  throw new Error(lockContention(file));
}

function runCommand(command: GateCommand, cwd: string, onSpawn: (child: ChildProcess | undefined) => void): Promise<{ code: number; output: string }> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    const child = spawn(command.file, command.args, { cwd, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    onSpawn(child);
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', error => {
      chunks.push(Buffer.from(`\n${String(error)}\n`));
    });
    child.on('close', code => {
      onSpawn(undefined);
      resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

export function readRecord(recordPath: string, cwd: string): CertifyRecord {
  const file = path.relative(cwd, recordPath);
  let text: string | undefined;
  try {
    text = readIfPresent(recordPath);
  } catch (error) {
    throw new Error(recordReadFailure(file, errorCode(error) ?? 'UNKNOWN'));
  }
  if (text === undefined) return emptyRecord();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(unreadableRecord(file, `it is not valid JSON (${error instanceof Error ? error.message : String(error)})`));
  }
  const problem = recordProblem(value);
  if (problem !== undefined) throw new Error(unreadableRecord(file, problem));
  return value as CertifyRecord;
}

function writeRecord(recordPath: string, record: CertifyRecord): void {
  const temporary = `${recordPath}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(temporary, recordPath);
}

function pruneLogs(logRoot: string, record: CertifyRecord): void {
  const kept = new Set(record.runs.map(run => runId(run.startedAt)));
  for (const entry of readdirSync(logRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !kept.has(entry.name)) rmSync(path.join(logRoot, entry.name), { recursive: true, force: true });
  }
}

async function runGate(gate: Gate, options: CertifyOptions, record: CertifyRecord, logDirectory: string, onSpawn: (child: ChildProcess | undefined) => void): Promise<GateResult> {
  if (gate.skip !== undefined) return { name: gate.name, hash: null, status: 'skipped', source: null, durationMs: 0, skipReason: gate.skip };
  const started = Date.now();
  let plan;
  try {
    plan = options.host.plan(gate);
  } catch (error) {
    return { name: gate.name, hash: null, status: 'fail', source: null, durationMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) };
  }
  if (plan.skip !== undefined) return { name: gate.name, hash: plan.hash, status: 'skipped', source: null, durationMs: Date.now() - started, skipReason: plan.skip };
  const { code, output } = await runCommand(options.host.command(gate), options.cwd, onSpawn);
  const logPath = path.join(logDirectory, `${gate.name.replace(/[^a-z0-9-]/gi, '-')}.log`);
  writeFileSync(logPath, output);
  const tests = gate.tests ? parseTestCounts(output) : undefined;
  const sidecars = gate.kind === 'sidecars' ? parseSidecarLines(output) : undefined;
  const mutation = gate.kind === 'mutation' ? parseMutationTotal(output) : undefined;
  return {
    name: gate.name,
    hash: plan.hash,
    status: statusAfterRun(code === 0, earlierResult(record, gate.name, plan.hash)),
    source: plan.cached ? 'cached' : 'executed',
    durationMs: Date.now() - started,
    ...(tests === undefined ? {} : { tests }),
    ...(sidecars === undefined ? {} : { sidecars }),
    ...(mutation === undefined ? {} : { mutation }),
    log: path.relative(options.cwd, logPath)
  };
}

export async function runCertify(options: CertifyOptions): Promise<CertifyOutcome> {
  const startedAt = (options.now ?? (() => new Date()))().toISOString();
  const lockPath = path.join(options.directory, 'certify.lock');
  mkdirSync(options.directory, { recursive: true });
  const release = takeLock(lockPath, { pid: process.pid, startedAt }, path.relative(options.cwd, lockPath));
  let active: ChildProcess | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (active !== undefined) killGroup(active, signal);
    release();
    process.exit(128 + constants.signals[signal]);
  };
  for (const signal of RELEASE_SIGNALS) process.on(signal, onSignal);
  try {
    return await runLocked(options, startedAt, child => {
      active = child;
    });
  } finally {
    for (const signal of RELEASE_SIGNALS) process.off(signal, onSignal);
    release();
  }
}

export async function certifyCommand(options: CertifyOptions, printError: (line: string) => void): Promise<number> {
  try {
    return (await runCertify(options)).exitCode;
  } catch (error) {
    printError(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function runLocked(options: CertifyOptions, startedAt: string, onSpawn: (child: ChildProcess | undefined) => void): Promise<CertifyOutcome> {
  const recordPath = path.join(options.directory, 'record.json');
  const logRoot = path.join(options.directory, 'logs');
  const record = readRecord(recordPath, options.cwd);
  for (const name of readdirSync(options.directory).filter(isRecordTemp)) rmSync(path.join(options.directory, name), { force: true });
  const logDirectory = path.join(logRoot, runId(startedAt));
  mkdirSync(logDirectory, { recursive: true });
  const problems = gateListProblems(options.gates);
  const before = options.host.tree();
  const gates: GateResult[] = [];
  writeRecord(recordPath, recordRun(record, unfinishedRun(startedAt, before, gates)));
  let stopped = problems.length > 0;
  for (const gate of options.gates) {
    const result: GateResult = stopped
      ? { name: gate.name, hash: null, status: 'not-run', source: null, durationMs: 0 }
      : await runGate(gate, options, record, logDirectory, onSpawn);
    gates.push(result);
    writeRecord(recordPath, recordRun(record, unfinishedRun(startedAt, before, gates)));
    options.print(formatGateLine(result));
    if (shouldStop(result.status, options.keepGoing)) stopped = true;
  }
  const tree = mergeTrees(before, options.host.tree());
  const reasons = [...problems, ...runReasons({ gates, testGates: new Set(options.gates.filter(gate => gate.tests).map(gate => gate.name)), tree, earlierRuns: record.runs })];
  const state = stateOf(reasons);
  const run: CertifyRun = { startedAt, commit: tree.commit, tree: tree.clean ? 'clean' : 'dirty', changes: tree.changes, state, reasons, gates, finished: true };
  const next = recordRun(record, run);
  writeRecord(recordPath, next);
  pruneLogs(logRoot, next);
  for (const line of formatRunEnd(run, path.relative(options.cwd, recordPath))) options.print(line);
  if (state === 'certified' && options.host.certified !== undefined) {
    try {
      for (const line of await options.host.certified(gates)) options.print(line);
    } catch (error) {
      options.print(error instanceof Error ? error.message : String(error));
    }
  }
  return { run, exitCode: exitCodeOf(state), recordPath };
}
