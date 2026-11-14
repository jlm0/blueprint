import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { baselinePath, frozenCopyPath } from './sidecar-store';
import {
  baselineProblem,
  errorDigests,
  formatSidecarLine,
  gateDecision,
  makeBaseline,
  missingSidecarProblem,
  newDigests,
  newErrorTexts,
  parseSidecarList,
  refusedSidecarProblem,
  SIDECAR_LIST_FILE,
  unbaselinedSidecarProblem,
  unreadableBaselineProblem,
  type DryRunCounts,
  type GateDecision,
  type SidecarBaseline,
  type SidecarEntry,
  type SidecarSummary
} from './sidecar-rules';

export type MigrateDryRun = (project: string) => Promise<DryRunCounts>;

export interface SidecarCheckOptions {
  root: string;
  store: string;
  accept: boolean;
  print: (line: string) => void;
  dryRun?: MigrateDryRun;
}

export interface SidecarCheckOutcome {
  decision: GateDecision;
  summaries: SidecarSummary[];
}

type Attempt = { ok: true; run: DryRunCounts } | { ok: false; message: string };

export const migrateDryRun: MigrateDryRun = async project => {
  const { migrateBlueprint } = await import('../mcp/operations');
  const output = await migrateBlueprint({ project, dryRun: true });
  return { schemaVersion: output.fromVersion, changes: output.changes.length, errors: output.validation.errors };
};

async function attempt(dryRun: MigrateDryRun, project: string): Promise<Attempt> {
  try {
    return { ok: true, run: await dryRun(project) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

async function copyOf(source: string, destination: string): Promise<string[]> {
  await cp(source, destination, { recursive: true, dereference: true, errorOnExist: true, force: false });
  return [destination, await realpath(destination)];
}

async function readBaseline(file: string, name: string): Promise<{ baseline: SidecarBaseline } | { problem: string }> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    return { problem: unreadableBaselineProblem(name, `it is not valid JSON (${error instanceof Error ? error.message : String(error)})`) };
  }
  const problem = baselineProblem(value);
  return problem === undefined ? { baseline: value as SidecarBaseline } : { problem: unreadableBaselineProblem(name, problem) };
}

async function freeze(store: string, name: string, liveCopy: string, baseline: SidecarBaseline): Promise<void> {
  await mkdir(store, { recursive: true });
  const frozen = frozenCopyPath(store, name);
  const staged = `${frozen}.${randomUUID()}.tmp`;
  await cp(liveCopy, staged, { recursive: true });
  await rm(frozen, { recursive: true, force: true });
  await rename(staged, frozen);
  const file = baselinePath(store, name);
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(baseline, null, 2)}\n`);
  await rename(temporary, file);
}

interface SidecarOutcome {
  summary?: SidecarSummary;
  problem?: string;
  newTexts: string[];
}

async function checkOne(entry: SidecarEntry, live: string, temp: string, options: SidecarCheckOptions, dryRun: MigrateDryRun): Promise<SidecarOutcome> {
  const livePaths = await copyOf(live, path.join(temp, 'live'));
  const liveRun = await attempt(dryRun, livePaths[0]);
  const liveCounts = liveRun.ok ? { liveChanges: liveRun.run.changes, liveErrors: liveRun.run.errors.length } : { liveChanges: null, liveErrors: null };
  const frozen = frozenCopyPath(options.store, entry.name);
  const baselineFile = baselinePath(options.store, entry.name);
  const hasFrozen = existsSync(frozen) && existsSync(baselineFile);
  if (options.accept || !hasFrozen) {
    if (!liveRun.ok) return { problem: unbaselinedSidecarProblem(entry.name, liveRun.message), newTexts: [] };
    const baseline = makeBaseline(liveRun.run, livePaths);
    await freeze(options.store, entry.name, livePaths[0], baseline);
    return {
      summary: { name: entry.name, schemaVersion: baseline.schemaVersion, frozenErrors: baseline.errors, newErrors: 0, ...liveCounts, baseline: hasFrozen ? 'accepted' : 'made' },
      newTexts: []
    };
  }
  const read = await readBaseline(baselineFile, entry.name);
  if ('problem' in read) return { problem: read.problem, newTexts: [] };
  const frozenPaths = await copyOf(frozen, path.join(temp, 'frozen'));
  const frozenRun = await attempt(dryRun, frozenPaths[0]);
  if (!frozenRun.ok) return { problem: refusedSidecarProblem(entry.name, frozenRun.message), newTexts: [] };
  const fresh = newDigests(read.baseline.digests, errorDigests(frozenRun.run.errors, frozenPaths));
  return {
    summary: { name: entry.name, schemaVersion: liveRun.ok ? liveRun.run.schemaVersion : frozenRun.run.schemaVersion, frozenErrors: frozenRun.run.errors.length, newErrors: fresh.length, ...liveCounts, baseline: 'compared' },
    newTexts: fresh.length === 0 ? [] : newErrorTexts(frozenRun.run.errors, read.baseline.digests, frozenPaths)
  };
}

export async function checkSidecars(options: SidecarCheckOptions): Promise<SidecarCheckOutcome> {
  const listPath = path.join(options.root, SIDECAR_LIST_FILE);
  if (!existsSync(listPath)) {
    const decision = gateDecision(false, [], []);
    return { decision, summaries: [] };
  }
  const list = parseSidecarList(await readFile(listPath, 'utf8'));
  if ('problem' in list) return { decision: gateDecision(true, [list.problem], []), summaries: [] };
  const dryRun = options.dryRun ?? migrateDryRun;
  const problems: string[] = [];
  const summaries: SidecarSummary[] = [];
  for (const entry of list.sidecars) {
    const live = path.resolve(options.root, entry.path);
    if (!existsSync(path.join(live, 'manifest.json'))) {
      problems.push(missingSidecarProblem(entry));
      continue;
    }
    const started = Date.now();
    const temp = await mkdtemp(path.join(tmpdir(), 'blueprint-sidecar-'));
    try {
      const outcome = await checkOne(entry, live, temp, options, dryRun);
      if (outcome.problem !== undefined) problems.push(outcome.problem);
      if (outcome.summary !== undefined) {
        summaries.push(outcome.summary);
        options.print(formatSidecarLine(outcome.summary, Date.now() - started));
      }
      for (const text of outcome.newTexts) options.print(`new error in ${entry.name}: ${text}`);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  return { decision: gateDecision(true, problems, summaries), summaries };
}
