import { createHash } from 'node:crypto';

export const SIDECAR_LIST_FILE = 'certify.local.json';
export const SIDECAR_LIST_EXAMPLE = 'certify.local.example.json';
export const ACCEPT_SIDECARS = '--accept-sidecars';
export const CHECK_SIDECARS_COMMAND = 'npm run check:sidecars';
export const PROJECT_PATH_TOKEN = '<sidecar>';

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export interface SidecarEntry {
  name: string;
  path: string;
}

export type SidecarBaselineOutcome = 'compared' | 'made' | 'accepted';

export interface SidecarSummary {
  name: string;
  schemaVersion: string;
  frozenErrors: number;
  newErrors: number;
  liveChanges: number | null;
  liveErrors: number | null;
  baseline: SidecarBaselineOutcome;
}

export interface SidecarBaseline {
  version: 1;
  schemaVersion: string;
  errors: number;
  digests: string[];
}

export interface DryRunCounts {
  schemaVersion: string;
  changes: number;
  errors: readonly string[];
}

export type SidecarListResult = { sidecars: SidecarEntry[] } | { problem: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function listProblem(detail: string): string {
  return `The sidecar list ${SIDECAR_LIST_FILE} ${detail}. Fix: write ${SIDECAR_LIST_FILE} in the shape of ${SIDECAR_LIST_EXAMPLE}, with a unique kebab-case name and a folder path for each sidecar.`;
}

export function parseSidecarList(text: string): SidecarListResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { problem: listProblem(`is not valid JSON (${error instanceof Error ? error.message : String(error)})`) };
  }
  if (!isObject(value) || !Array.isArray(value.sidecars)) return { problem: listProblem('has no "sidecars" list') };
  const sidecars: SidecarEntry[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.sidecars.entries()) {
    if (!isObject(entry) || typeof entry.name !== 'string' || typeof entry.path !== 'string' || entry.path.trim() === '') {
      return { problem: listProblem(`has an entry ${index} with no name or no path`) };
    }
    if (!NAME_PATTERN.test(entry.name)) return { problem: listProblem(`has the name "${entry.name}", which is not kebab-case`) };
    if (seen.has(entry.name)) return { problem: listProblem(`has the name "${entry.name}" two times`) };
    seen.add(entry.name);
    sidecars.push({ name: entry.name, path: entry.path });
  }
  if (sidecars.length === 0) return { problem: listProblem('lists no sidecar') };
  return { sidecars };
}

export function missingListReason(): string {
  return `${SIDECAR_LIST_FILE} does not exist, so the gate checks no sidecar. Fix: copy ${SIDECAR_LIST_EXAMPLE} to ${SIDECAR_LIST_FILE} and list each sidecar folder to check.`;
}

export function missingSidecarProblem(entry: SidecarEntry): string {
  return `The sidecar "${entry.name}" has no manifest.json at the path ${entry.path}. Fix: set the path of "${entry.name}" in ${SIDECAR_LIST_FILE} to the sidecar folder that holds manifest.json, relative to the repo root.`;
}

export function refusedSidecarProblem(name: string, message: string): string {
  return `The dry run of migrate refused the frozen copy of the sidecar "${name}": ${message.split('\n')[0]} Fix: change Blueprint so that migrate reads "${name}" again, or run ${CHECK_SIDECARS_COMMAND} -- ${ACCEPT_SIDECARS} to take a new baseline from the live sidecar.`;
}

export function unbaselinedSidecarProblem(name: string, message: string): string {
  return `The dry run of migrate refused the live sidecar "${name}", so the gate cannot make a baseline: ${message.split('\n')[0]} Fix: make migrate read "${name}", or remove "${name}" from ${SIDECAR_LIST_FILE}.`;
}

export function newErrorsProblem(name: string, count: number): string {
  return `The current Blueprint source gives ${count} new errors on the frozen copy of the sidecar "${name}". Fix: change Blueprint so that it adds no error to "${name}", add a migrate step that corrects the errors, or run ${CHECK_SIDECARS_COMMAND} -- ${ACCEPT_SIDECARS} to accept them as the new baseline.`;
}

export function baselineProblem(value: unknown): string | undefined {
  if (!isObject(value)) return 'it is not a JSON object';
  if (value.version !== 1) return `it has the version ${JSON.stringify(value.version)}`;
  if (typeof value.schemaVersion !== 'string') return 'it has no schemaVersion';
  if (typeof value.errors !== 'number') return 'it has no errors count';
  if (!Array.isArray(value.digests) || !value.digests.every(digest => typeof digest === 'string' && DIGEST_PATTERN.test(digest))) return 'it has no list of sha256 digests';
  return undefined;
}

export function unreadableBaselineProblem(name: string, problem: string): string {
  return `The gate cannot read the baseline of the sidecar "${name}", because ${problem}. Fix: run ${CHECK_SIDECARS_COMMAND} -- ${ACCEPT_SIDECARS} to make a new baseline.`;
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeError(text: string, projectPaths: readonly string[]): string {
  const paths = [...new Set(projectPaths.filter(Boolean))].sort((a, b) => b.length - a.length);
  return paths.reduce((result, projectPath) => result.replace(new RegExp(escaped(projectPath), 'g'), PROJECT_PATH_TOKEN), text);
}

export function errorDigest(text: string, projectPaths: readonly string[]): string {
  return createHash('sha256').update(normalizeError(text, projectPaths)).digest('hex');
}

export function errorDigests(errors: readonly string[], projectPaths: readonly string[]): string[] {
  return [...new Set(errors.map(error => errorDigest(error, projectPaths)))].sort();
}

export function makeBaseline(run: DryRunCounts, projectPaths: readonly string[]): SidecarBaseline {
  return { version: 1, schemaVersion: run.schemaVersion, errors: run.errors.length, digests: errorDigests(run.errors, projectPaths) };
}

export function newDigests(baseline: readonly string[], current: readonly string[]): string[] {
  const known = new Set(baseline);
  return [...new Set(current)].filter(digest => !known.has(digest)).sort();
}

export function newErrorTexts(errors: readonly string[], baseline: readonly string[], projectPaths: readonly string[]): string[] {
  const known = new Set(baseline);
  const shown = new Set<string>();
  return errors.map(error => normalizeError(error, projectPaths)).filter(text => {
    const digest = createHash('sha256').update(text).digest('hex');
    if (known.has(digest) || shown.has(text)) return false;
    shown.add(text);
    return true;
  });
}

export type GateDecision = { status: 'skipped'; reason: string } | { status: 'pass' } | { status: 'fail'; problems: string[] };

export function gateDecision(listPresent: boolean, problems: readonly string[], summaries: readonly SidecarSummary[]): GateDecision {
  if (!listPresent) return { status: 'skipped', reason: missingListReason() };
  const all = [...problems, ...summaries.filter(summary => summary.newErrors > 0).map(summary => newErrorsProblem(summary.name, summary.newErrors))];
  return all.length === 0 ? { status: 'pass' } : { status: 'fail', problems: all };
}

const LINE_PATTERN = /sidecar ([a-z0-9-]+): schema ([^;]+); frozen (\d+) errors, (\d+) new; live (?:(\d+) changes, (\d+) errors|refused); ([\d.]+)s; baseline (compared|made|accepted)\s*$/;

export function formatSidecarLine(summary: SidecarSummary, durationMs: number): string {
  const live = summary.liveChanges === null || summary.liveErrors === null ? 'refused' : `${summary.liveChanges} changes, ${summary.liveErrors} errors`;
  return `sidecar ${summary.name}: schema ${summary.schemaVersion}; frozen ${summary.frozenErrors} errors, ${summary.newErrors} new; live ${live}; ${(durationMs / 1000).toFixed(1)}s; baseline ${summary.baseline}`;
}

export function parseSidecarLines(output: string): SidecarSummary[] {
  return output.split(/\r?\n/).flatMap(line => {
    const match = LINE_PATTERN.exec(line);
    if (!match) return [];
    return [{
      name: match[1],
      schemaVersion: match[2],
      frozenErrors: Number(match[3]),
      newErrors: Number(match[4]),
      liveChanges: match[5] === undefined ? null : Number(match[5]),
      liveErrors: match[6] === undefined ? null : Number(match[6]),
      baseline: match[8] as SidecarBaselineOutcome
    }];
  });
}

export function sidecarInputDigest(listText: string | undefined, frozenFiles: ReadonlyArray<{ file: string; digest: string }>): string {
  const hash = createHash('sha256');
  hash.update(listText === undefined ? 'no-list\n' : `list\n${listText}\n`);
  for (const { file, digest } of [...frozenFiles].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))) hash.update(`${file}\u0000${digest}\n`);
  return hash.digest('hex');
}

export function joinHashes(turboHash: string, inputDigest: string): string {
  return createHash('sha256').update(`${turboHash}\n${inputDigest}`).digest('hex').slice(0, 16);
}
