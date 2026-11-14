import type { Gate } from './certify-gates';
import type { MutationTotal } from './mutation-rules';
import type { SidecarSummary } from './sidecar-rules';

export const RUN_HISTORY_LIMIT = 50;
export const FAILURE_BUDGET = 3;
export const CERTIFY_COMMAND = 'npm run certify';

export type GateStatus = 'pass' | 'fail' | 'flaky' | 'skipped' | 'not-run';
export type GateSource = 'cached' | 'executed';
export type CertifyState = 'certified' | 'stopped';

export interface TestCounts {
  passed: number;
  failed: number;
  todo: number;
  todoNames: string[];
  todoNamesIncludeSuites?: boolean;
}

export interface GateResult {
  name: string;
  hash: string | null;
  status: GateStatus;
  source: GateSource | null;
  durationMs: number;
  tests?: TestCounts;
  log?: string;
  skipReason?: string;
  error?: string;
  sidecars?: SidecarSummary[];
  mutation?: MutationTotal;
}

export interface TreeState {
  commit: string;
  clean: boolean;
  changes: string[];
  commitAfter?: string;
}

export interface CertifyRun {
  startedAt: string;
  commit: string;
  tree: 'clean' | 'dirty';
  changes: string[];
  state: CertifyState;
  reasons: string[];
  gates: GateResult[];
  finished?: boolean;
}

export interface HashResult {
  pass: number;
  fail: number;
  lastRunAt: string;
}

export interface CertifyRecord {
  version: 1;
  runs: CertifyRun[];
  results: Record<string, Record<string, HashResult>>;
  lastCertified: CertifyRun | null;
}

export function emptyRecord(): CertifyRecord {
  return { version: 1, runs: [], results: {}, lastCertified: null };
}

const GATE_STATUSES: ReadonlySet<string> = new Set<GateStatus>(['pass', 'fail', 'flaky', 'skipped', 'not-run']);
const STATES: ReadonlySet<string> = new Set<CertifyState>(['certified', 'stopped']);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function gateProblem(gate: unknown, where: string): string | undefined {
  if (!isObject(gate)) return `${where} is not an object`;
  if (typeof gate.name !== 'string') return `${where} has no name`;
  if (typeof gate.status !== 'string' || !GATE_STATUSES.has(gate.status)) return `${where} has the unknown status ${JSON.stringify(gate.status)}`;
  if (gate.hash !== null && typeof gate.hash !== 'string') return `${where} has no hash and no null in its place`;
  return undefined;
}

function runProblem(run: unknown, where: string): string | undefined {
  if (!isObject(run)) return `${where} is not an object`;
  if (typeof run.startedAt !== 'string') return `${where} has no startedAt`;
  if (typeof run.commit !== 'string') return `${where} has no commit`;
  if (typeof run.state !== 'string' || !STATES.has(run.state)) return `${where} has the unknown state ${JSON.stringify(run.state)}`;
  if (!Array.isArray(run.reasons)) return `${where} has no reasons list`;
  if (!Array.isArray(run.gates)) return `${where} has no gates list`;
  if (run.finished !== undefined && typeof run.finished !== 'boolean') return `${where} has a finished field that is not true or false`;
  for (const [index, gate] of run.gates.entries()) {
    const problem = gateProblem(gate, `gate ${index} of ${where}`);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function resultsProblem(results: unknown): string | undefined {
  if (!isObject(results)) return 'it has no results object';
  for (const [gate, byHash] of Object.entries(results)) {
    if (!isObject(byHash)) return `the results of "${gate}" are not an object`;
    for (const [hash, entry] of Object.entries(byHash)) {
      if (!isObject(entry) || typeof entry.pass !== 'number' || typeof entry.fail !== 'number' || typeof entry.lastRunAt !== 'string') {
        return `the result of "${gate}" on the hash ${hash} has no pass count, fail count, and lastRunAt`;
      }
    }
  }
  return undefined;
}

export function recordProblem(value: unknown): string | undefined {
  if (!isObject(value)) return 'it is not a JSON object';
  if (value.version !== 1) return `it has the version ${JSON.stringify(value.version)}`;
  if (!Array.isArray(value.runs)) return 'it has no runs list';
  for (const [index, run] of value.runs.entries()) {
    const problem = runProblem(run, `run ${index}`);
    if (problem !== undefined) return problem;
  }
  const problem = resultsProblem(value.results);
  if (problem !== undefined) return problem;
  if (value.lastCertified !== null) return runProblem(value.lastCertified, 'lastCertified');
  return undefined;
}

export function unreadableRecord(file: string, problem: string): string {
  return `certify cannot read the record ${file}, because ${problem}. Fix: move ${file} to another path, such as ${file}.old, and run ${CERTIFY_COMMAND} again.`;
}

export function recordReadFailure(file: string, code: string): string {
  return `certify cannot read the record ${file}, because the read failed with the system error ${code}. Fix: make ${file} a file that your user can read and write, or move it to another path, such as ${file}.old, and run ${CERTIFY_COMMAND} again.`;
}

const RECORD_TEMP = /^record\.json\.\d+\.tmp$/;

export function isRecordTemp(name: string): boolean {
  return RECORD_TEMP.test(name);
}

export interface LockHolder {
  pid: number;
  startedAt: string;
}

export function formatLock(holder: LockHolder): string {
  return `${JSON.stringify(holder)}\n`;
}

export function parseLock(text: string): LockHolder | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (isObject(value) && Number.isInteger(value.pid) && (value.pid as number) > 0 && typeof value.startedAt === 'string') return { pid: value.pid as number, startedAt: value.startedAt };
  } catch {
    return undefined;
  }
  return undefined;
}

export function lockRefusal(file: string, holder: LockHolder | undefined, alive: boolean): string {
  if (holder === undefined) return `certify cannot start, because the lock ${file} holds no valid process id and start time. Fix: remove ${file}, and run ${CERTIFY_COMMAND} again.`;
  if (alive) {
    return `certify cannot start, because the process ${holder.pid}, which started at ${holder.startedAt}, holds the lock ${file}. Fix: wait for the process ${holder.pid} to end, or, if no certify run is in progress, remove ${file}, and run ${CERTIFY_COMMAND} again.`;
  }
  return `certify cannot start, because the lock ${file} names the process ${holder.pid}, which started at ${holder.startedAt}, and that process does not exist, so its run ended without a release of the lock. Fix: remove ${file}, and run ${CERTIFY_COMMAND} again.`;
}

export function lockContention(file: string): string {
  return `certify could not take the lock ${file}, because another certify run changed it at the same time. Fix: wait for the other certify run to end, and run ${CERTIFY_COMMAND} again.`;
}

export function gateListProblems(gates: readonly Gate[]): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const gate of gates) {
    if (gate.name.trim() === '') problems.push('A gate of certify has no name. Fix: give each entry of GATES in src/scripts/certify-gates.ts a name.');
    if (seen.has(gate.name)) problems.push(`The gate "${gate.name}" occurs two times. Fix: remove one entry "${gate.name}" from GATES in src/scripts/certify-gates.ts.`);
    seen.add(gate.name);
    if (gate.skip !== undefined && gate.skip.trim() === '') {
      problems.push(`The gate "${gate.name}" is skipped with no reason. Fix: write the reason in the skip of "${gate.name}" in src/scripts/certify-gates.ts, or remove the skip.`);
    }
  }
  return problems;
}

const SUMMARY_LINE = /ℹ (pass|fail|todo) (\d+)\s*$/;
const GROUP_START = /^(.*?)▶ (.+)$/;
const END_LINE = /^(.*?)[✔✖⚠] (.+) \([\d.]+m?s\)( # .+)?$/;
const SUMMARY_START = /ℹ tests \d+\s*$/;

function todoNamesOf(lines: readonly string[], todo: number): Pick<TestCounts, 'todoNames' | 'todoNamesIncludeSuites'> {
  const open: Array<{ lead: string; name: string }> = [];
  const leaves: string[] = [];
  const groups: string[] = [];
  for (const line of lines) {
    const start = GROUP_START.exec(line);
    if (start) {
      open.push({ lead: start[1], name: start[2] });
      continue;
    }
    const end = END_LINE.exec(line);
    if (!end) continue;
    const top = open.at(-1);
    const closesGroup = top !== undefined && top.lead === end[1] && top.name === end[2];
    if (closesGroup) open.pop();
    if (end[3] === undefined) continue;
    (closesGroup ? groups : leaves).push(end[2]);
  }
  return leaves.length === todo || groups.length === 0
    ? { todoNames: leaves, todoNamesIncludeSuites: false }
    : { todoNames: [...leaves, ...groups], todoNamesIncludeSuites: true };
}

export function parseTestCounts(output: string): TestCounts | undefined {
  const lines = output.split(/\r?\n/);
  const summaryStart = lines.findIndex(line => SUMMARY_START.test(line));
  if (summaryStart < 0) return undefined;
  const counts = new Map<string, number>();
  for (const line of lines.slice(summaryStart)) {
    const match = SUMMARY_LINE.exec(line);
    if (match && !counts.has(match[1])) counts.set(match[1], Number(match[2]));
  }
  if (!counts.has('pass') || !counts.has('fail') || !counts.has('todo')) return undefined;
  const todo = counts.get('todo') ?? 0;
  return { passed: counts.get('pass') ?? 0, failed: counts.get('fail') ?? 0, todo, ...todoNamesOf(lines.slice(0, summaryStart), todo) };
}

export function statusAfterRun(passed: boolean, earlier: HashResult | undefined): 'pass' | 'fail' | 'flaky' {
  if (!passed) return 'fail';
  return earlier !== undefined && earlier.fail > 0 ? 'flaky' : 'pass';
}

export function failureStreak(statuses: ReadonlyArray<GateStatus | undefined>): number {
  let streak = 0;
  for (const status of [...statuses].reverse()) {
    if (status === 'fail' || status === 'flaky') streak += 1;
    else if (status === 'pass' || status === 'skipped') break;
  }
  return streak;
}

export interface ReasonInput {
  gates: readonly GateResult[];
  testGates: ReadonlySet<string>;
  tree: TreeState;
  earlierRuns: readonly CertifyRun[];
}

function retry(log: string | undefined, change: string): string {
  return log === undefined ? `${change}, and run ${CERTIFY_COMMAND} again` : `read ${log}, ${change}, and run ${CERTIFY_COMMAND} again`;
}

function gateReasons(gate: GateResult, input: ReasonInput): string[] {
  const reasons: string[] = [];
  if (gate.status === 'fail') {
    const cause = gate.error === undefined ? '' : ` ${gate.error}`;
    reasons.push(`The gate "${gate.name}" failed on the hash ${gate.hash ?? 'with no hash'}.${cause} Fix: ${retry(gate.log, 'correct the failure')}.`);
  }
  if (gate.status === 'flaky') {
    reasons.push(`The gate "${gate.name}" passed on the hash ${gate.hash}, and the record holds a failure of "${gate.name}" on the same hash, so the gate is flaky. Fix: find the cause of the earlier failure in the logs of the record, correct it, and run ${CERTIFY_COMMAND} again.`);
  }
  if (gate.status === 'skipped' && (gate.skipReason ?? '').trim() === '') {
    reasons.push(`The gate "${gate.name}" is skipped with no reason. Fix: write the reason in the skip of "${gate.name}" in src/scripts/certify-gates.ts, or remove the skip.`);
  }
  if (input.testGates.has(gate.name) && (gate.status === 'pass' || gate.status === 'flaky') && gate.tests === undefined) {
    reasons.push(`The test gate "${gate.name}" printed no node:test summary, so certify cannot count its todo tests. Fix: ${retry(gate.log, `make "${gate.name}" print the node:test summary lines "ℹ pass", "ℹ fail", and "ℹ todo"`)}.`);
  }
  if (gate.tests !== undefined && gate.tests.todo > 0) {
    const listed = gate.tests.todoNames.map(name => `"${name}"`).join(', ');
    const names = listed === '' ? '' : gate.tests.todoNamesIncludeSuites === true ? `. The todo tests and suites are ${listed}` : `: ${listed}`;
    reasons.push(`The gate "${gate.name}" holds ${gate.tests.todo} todo tests${names}. Fix: finish each todo test, remove its todo option, and run ${CERTIFY_COMMAND} again.`);
  }
  const streak = failureStreak([...input.earlierRuns.map(run => run.gates.find(earlier => earlier.name === gate.name)?.status), gate.status]);
  if (streak >= FAILURE_BUDGET) {
    reasons.push(`The gate "${gate.name}" failed in ${streak} runs in sequence, so its failure budget of ${FAILURE_BUDGET} runs is spent. Fix: stop the work on "${gate.name}" and ask a person to decide the next step.`);
  }
  return reasons;
}

export function runReasons(input: ReasonInput): string[] {
  const reasons: string[] = [];
  if (input.gates.length === 0) reasons.push('certify ran no gate. Fix: add the gates to GATES in src/scripts/certify-gates.ts.');
  reasons.push(...input.gates.flatMap(gate => gateReasons(gate, input)));
  const notRun = input.gates.filter(gate => gate.status === 'not-run').map(gate => gate.name);
  if (notRun.length > 0) {
    reasons.push(`The gates ${notRun.map(name => `"${name}"`).join(', ')} did not run, because an earlier gate did not pass. Fix: correct the first gate that did not pass, or run ${CERTIFY_COMMAND} -- --keep-going to run each gate.`);
  }
  if (input.tree.commitAfter !== undefined) {
    reasons.push(`The commit changed in the run, from ${input.tree.commit} to ${input.tree.commitAfter}, so the gate results do not belong to one commit. Fix: make no commit while certify runs, and run ${CERTIFY_COMMAND} again.`);
  }
  if (!input.tree.clean && (input.tree.changes.length > 0 || input.tree.commitAfter === undefined)) {
    const shown = input.tree.changes.slice(0, 10).join(', ');
    const more = input.tree.changes.length > 10 ? `, and ${input.tree.changes.length - 10} more` : '';
    reasons.push(`The git tree is not clean (${shown}${more}). Fix: commit or remove each changed file and each untracked file that git does not ignore, and run ${CERTIFY_COMMAND} again.`);
  }
  return reasons;
}

export function mergeTrees(before: TreeState, after: TreeState): TreeState {
  const changes = [...new Set([...before.changes, ...after.changes])];
  const commitChanged = before.commit !== after.commit;
  return { commit: before.commit, clean: before.clean && after.clean && !commitChanged, changes, ...(commitChanged ? { commitAfter: after.commit } : {}) };
}

export const UNFINISHED_REASON = `certify did not finish this run, because the process ended before the last gate. Fix: run ${CERTIFY_COMMAND} again, and let it end.`;

export function unfinishedRun(startedAt: string, tree: TreeState, gates: readonly GateResult[]): CertifyRun {
  return { startedAt, commit: tree.commit, tree: tree.clean ? 'clean' : 'dirty', changes: tree.changes, state: 'stopped', reasons: [UNFINISHED_REASON], gates: [...gates], finished: false };
}

export function stateOf(reasons: readonly string[]): CertifyState {
  return reasons.length === 0 ? 'certified' : 'stopped';
}

export function exitCodeOf(state: CertifyState): number {
  return state === 'certified' ? 0 : 1;
}

export function shouldStop(status: GateStatus, keepGoing: boolean): boolean {
  return !keepGoing && status !== 'pass' && status !== 'skipped';
}

function resultKey(gate: string, hash: string): string {
  return `${gate}\u0000${hash}`;
}

export function recordRun(record: CertifyRecord, run: CertifyRun, limit = RUN_HISTORY_LIMIT): CertifyRecord {
  const results: CertifyRecord['results'] = structuredClone(record.results);
  for (const gate of run.gates) {
    if (gate.hash === null || (gate.status !== 'pass' && gate.status !== 'fail' && gate.status !== 'flaky')) continue;
    const byHash = results[gate.name] ?? (results[gate.name] = {});
    const entry = byHash[gate.hash] ?? { pass: 0, fail: 0, lastRunAt: run.startedAt };
    byHash[gate.hash] = {
      pass: entry.pass + (gate.status === 'fail' ? 0 : 1),
      fail: entry.fail + (gate.status === 'fail' ? 1 : 0),
      lastRunAt: run.startedAt
    };
  }
  const runs = [...record.runs, run].slice(-limit);
  const kept = new Set(runs.flatMap(kept => kept.gates.flatMap(gate => (gate.hash === null ? [] : [resultKey(gate.name, gate.hash)]))));
  const pruned: CertifyRecord['results'] = {};
  for (const [gate, byHash] of Object.entries(results)) {
    const hashes = Object.entries(byHash).filter(([hash]) => kept.has(resultKey(gate, hash)));
    if (hashes.length > 0) pruned[gate] = Object.fromEntries(hashes);
  }
  return { version: 1, runs, results: pruned, lastCertified: run.state === 'certified' ? run : record.lastCertified };
}

export function earlierResult(record: CertifyRecord, gate: string, hash: string): HashResult | undefined {
  return record.results[gate]?.[hash];
}

export function runId(startedAt: string): string {
  return startedAt.replace(/[:.]/g, '-');
}

export function formatGateLine(gate: GateResult): string {
  const seconds = `${(gate.durationMs / 1000).toFixed(1)}s`;
  const parts = [gate.status.padEnd(7), gate.name.padEnd(18), (gate.source ?? '-').padEnd(8), seconds.padStart(7)];
  if (gate.tests !== undefined) parts.push(`  tests: ${gate.tests.passed} passed, ${gate.tests.failed} failed, ${gate.tests.todo} todo`);
  if (gate.sidecars !== undefined) parts.push(`  sidecars: ${gate.sidecars.length} checked, ${gate.sidecars.reduce((sum, sidecar) => sum + sidecar.newErrors, 0)} new errors`);
  if (gate.mutation !== undefined) parts.push(`  mutation: ${gate.mutation.files} files, ${gate.mutation.survivors} survivors, ${gate.mutation.unaccepted} not accepted`);
  if (gate.skipReason !== undefined) parts.push(`  skipped: ${gate.skipReason}`);
  return parts.join(' ').trimEnd();
}

export function formatRunEnd(run: CertifyRun, recordPath: string): string[] {
  return [
    `State: ${run.state}`,
    ...run.reasons.map(reason => `- ${reason}`),
    `Record: ${recordPath}`
  ];
}
