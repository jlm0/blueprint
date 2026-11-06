import { createHash } from 'node:crypto';
import path from 'node:path';
import { ID_LENGTH_CAP } from './naming-rules';
import { storageRecordSegment } from './storage-records';
import type {
  BlueprintProjectBundle,
  ExplorationCandidate,
  ExplorationDefinition,
  ExplorationFile,
  ExplorationPrototypeSource,
  SavedScreen,
  ScreenDefinition,
  ScreenFile,
  ScreenHistoryEntry,
  ScreenHistoryFile,
  ScreenPrototypeSource
} from './types';

const SAFE_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export interface ExplorationSummary {
  id: string;
  title: string;
  intent: string;
  lifecycle: ExplorationDefinition['lifecycle'];
  target: Omit<ExplorationDefinition['target'], 'baseline'>;
  candidates: Array<{ id: string; label: string }>;
  selectedCandidateId?: string;
  promotedScreenId?: string;
}

export interface ExplorationInspection {
  exploration: ExplorationDefinition;
  currentDigest: string;
  candidateDigests: Record<string, string>;
}

export interface ScreenHistorySummary {
  screenId: string;
  version: number;
  state: string;
  framePresetId: string;
  replacedBy: ScreenHistoryEntry['replacedBy'];
  digest: string;
}

export interface ScreenHistoryInspection {
  entry: ScreenHistoryEntry;
  currentDigest: string;
  versionDigest: string;
}

export interface CreateExplorationInput {
  id?: string;
  screenId: string;
  state: string;
  framePresetId: string;
  title: string;
  intent: string;
  candidateLabels: string[];
}

export interface TextSourceWrite {
  path: string;
  content: string;
}

export interface ExplorationMutationResult {
  explorations: ExplorationFile;
  exploration: ExplorationDefinition;
  prototypeSourceContents: Record<string, string>;
  sourceWrites: TextSourceWrite[];
}

export interface PromoteExplorationInput {
  explorationId: string;
  candidateId: string;
  expectedBaseDigest: string;
  expectedCurrentDigest: string;
  expectedCandidateDigest: string;
}

export interface RebaseExplorationInput {
  explorationId: string;
  expectedBaseDigest: string;
  expectedCurrentDigest: string;
}

export interface PromotionResult extends ExplorationMutationResult {
  screens: ScreenFile;
  history: ScreenHistoryFile;
  promotedScreen: ScreenDefinition;
  historicalVersion: ScreenHistoryEntry;
}

export interface RestoreHistoryInput {
  screenId: string;
  version: number;
  expectedCurrentDigest: string;
  expectedVersionDigest: string;
}

export interface RestoreHistoryResult {
  screens: ScreenFile;
  history: ScreenHistoryFile;
  restoredScreen: ScreenDefinition;
  historicalVersion: ScreenHistoryEntry;
  prototypeSourceContents: Record<string, string>;
  sourceWrites: TextSourceWrite[];
}

/** Lists saved alternatives without exposing source text or treating them as screen boundaries. */
export function listExplorations(bundle: BlueprintProjectBundle): ExplorationSummary[] {
  return bundle.explorations.explorations.map(exploration => ({
    id: exploration.id,
    title: exploration.title,
    intent: exploration.intent,
    lifecycle: exploration.lifecycle,
    target: {
      screenId: exploration.target.screenId,
      state: exploration.target.state,
      framePresetId: exploration.target.framePresetId,
      baseDigest: exploration.target.baseDigest
    },
    candidates: exploration.candidates.map(candidate => ({ id: candidate.id, label: candidate.label })),
    ...(exploration.selectedCandidateId ? { selectedCandidateId: exploration.selectedCandidateId } : {}),
    ...(exploration.promotedScreenId ? { promotedScreenId: exploration.promotedScreenId } : {})
  }));
}

/** Returns one persistent exploration plus the digests callers need for compare-and-swap mutations. */
export function inspectExploration(bundle: BlueprintProjectBundle, explorationId: string): ExplorationInspection {
  const exploration = requireExploration(bundle, explorationId);
  const current = currentScreenForExploration(bundle, exploration);
  return {
    exploration: structuredClone(exploration),
    currentDigest: computeScreenDigest(bundle, current, screenPrototype(current)),
    candidateDigests: Object.fromEntries(exploration.candidates.map(candidate => [
      candidate.id,
      computeCandidateDigest(bundle, exploration, candidate)
    ]))
  };
}

/** Computes the current digest for a canonical screen using the same normalization as exploration baselines. */
export function computeCanonicalScreenDigest(bundle: BlueprintProjectBundle, screenId: string): string {
  const screen = bundle.screens.screens.find(candidate => candidate.id === screenId);
  if (!screen) {
    throw new Error(`Canonical screen "${screenId}" does not exist. Fix: pass one of these screen ids: ${declaredScreenIds(bundle)}.`);
  }
  return computeScreenDigest(bundle, screen, screenPrototype(screen));
}

export function computeExplorationCandidateDigest(
  bundle: BlueprintProjectBundle,
  explorationId: string,
  candidateId: string
): string {
  const exploration = requireExploration(bundle, explorationId);
  const candidate = requireCandidate(exploration, candidateId);
  return computeCandidateDigest(bundle, exploration, candidate);
}

export function computeExplorationBaselineDigest(
  bundle: BlueprintProjectBundle,
  explorationId: string
): string {
  const exploration = requireExploration(bundle, explorationId);
  return computeScreenDigest(
    bundle,
    exploration.target.baseline.screen,
    exploration.target.baseline.prototype
  );
}

/** Lists immutable prior canonical versions without exposing their source text. */
export function listScreenHistory(
  bundle: BlueprintProjectBundle,
  screenId?: string
): ScreenHistorySummary[] {
  return bundle.history.entries
    .filter(entry => screenId === undefined || entry.screenId === screenId)
    .map(entry => ({
      screenId: entry.screenId,
      version: entry.version,
      state: entry.state,
      framePresetId: entry.framePresetId,
      replacedBy: structuredClone(entry.replacedBy),
      digest: computeHistoryVersionDigest(bundle, entry.screenId, entry.version)
    }))
    .sort((left, right) => left.screenId.localeCompare(right.screenId) || right.version - left.version);
}

/** Returns one historical version plus compare-and-swap digests for restoration. */
export function inspectScreenHistory(
  bundle: BlueprintProjectBundle,
  screenId: string,
  version: number
): ScreenHistoryInspection {
  const entry = requireHistoryVersion(bundle, screenId, version);
  return {
    entry: structuredClone(entry),
    currentDigest: computeCanonicalScreenDigest(bundle, screenId),
    versionDigest: computeHistoryEntryDigest(bundle, entry)
  };
}

export function computeHistoryVersionDigest(
  bundle: BlueprintProjectBundle,
  screenId: string,
  version: number
): string {
  return computeHistoryEntryDigest(bundle, requireHistoryVersion(bundle, screenId, version));
}

/**
 * Creates valid persistent metadata and byte-for-byte starter copies for the baseline and every candidate.
 * It deliberately does not generate or choose design content.
 */
export function createExplorationMetadata(
  bundle: BlueprintProjectBundle,
  input: CreateExplorationInput
): ExplorationMutationResult {
  const screen = bundle.screens.screens.find(candidate => candidate.id === input.screenId);
  if (!screen) {
    throw new Error(`Canonical screen "${input.screenId}" does not exist. Fix: pass one of these screen ids: ${declaredScreenIds(bundle)}.`);
  }
  if (!screen.prototype) {
    throw new Error(`Canonical screen "${input.screenId}" does not have a governed prototype source. Fix: add prototype to screen "${input.screenId}" in screens.json, then call the tool again.`);
  }
  if (!screen.prototype.reviewConditions.some(condition => (
    condition.state === input.state && condition.framePresetId === input.framePresetId
  ))) {
    throw new Error(
      `Canonical screen "${input.screenId}" does not declare review state "${input.state}" at frame preset "${input.framePresetId}". Fix: ${screen.prototype.reviewConditions.length > 0 ? `pass a state and frame preset from this list: ${screen.prototype.reviewConditions.map(condition => `${condition.state} at ${condition.framePresetId}`).join(', ')}. Or add` : 'add'} the pair to prototype.reviewConditions of this screen.`
    );
  }
  const activeForTarget = bundle.explorations.explorations.find(exploration => (
    exploration.lifecycle === 'active' &&
    exploration.target.screenId === input.screenId &&
    exploration.target.state === input.state &&
    exploration.target.framePresetId === input.framePresetId
  ));
  if (activeForTarget) {
    throw new Error(
      `Canonical screen "${input.screenId}" already has active exploration "${activeForTarget.id}" for state "${input.state}" at frame preset "${input.framePresetId}". Fix: promote or archive exploration "${activeForTarget.id}", or pass another state or frame preset.`
    );
  }
  assertHumanText('Exploration title', input.title);
  assertHumanText('Exploration intent', input.intent);
  if (input.candidateLabels.length < 2 || input.candidateLabels.length > 5) {
    throw new Error('An exploration must contain between 2 and 5 candidates. Fix: pass 2 to 5 candidate labels.');
  }
  assertUniqueLabels(input.candidateLabels);

  const existingIds = new Set(bundle.explorations.explorations.map(exploration => exploration.id));
  const requestedId = input.id;
  if (requestedId !== undefined) {
    assertSafeId('Exploration id', requestedId);
    if (existingIds.has(requestedId)) {
      throw new Error(`Exploration id "${requestedId}" already exists. Fix: pass another descriptive id.`);
    }
  }
  const explorationId = requestedId ?? descriptiveId(
    'Exploration id',
    `${slugOf(screen.id)}-${requireSlug('Exploration title', input.title)}`,
    existingIds,
    'title, or pass id'
  );
  const baseDigest = computeScreenDigest(bundle, screen, screenPrototype(screen));
  const baselinePrototype = snapshotPrototype(
    screen.prototype,
    `exploration-${explorationId}-baseline`
  );
  const candidateIds = new Set<string>();
  const candidates = input.candidateLabels.map(label => {
    const id = descriptiveId('Candidate id', requireSlug('Candidate label', label), candidateIds, 'candidate label');
    candidateIds.add(id);
    return {
      id,
      label,
      prototype: snapshotPrototype(
        screen.prototype!,
        `exploration-${explorationId}-${id}`
      )
    } satisfies ExplorationCandidate;
  });
  const exploration: ExplorationDefinition = {
    id: explorationId,
    title: input.title,
    intent: input.intent,
    lifecycle: 'active',
    target: {
      screenId: screen.id,
      state: input.state,
      framePresetId: input.framePresetId,
      baseDigest,
      baseline: {
        screen: structuredClone(screen),
        prototype: baselinePrototype
      }
    },
    candidates
  };

  const prototypeSourceContents = { ...bundle.prototypeSourceContents };
  const sourceWrites: TextSourceWrite[] = [];
  copyPrototypeSources(bundle, screenPrototype(screen), baselinePrototype, prototypeSourceContents, sourceWrites);
  for (const candidate of candidates) {
    copyPrototypeSources(bundle, screenPrototype(screen), candidate.prototype, prototypeSourceContents, sourceWrites);
  }

  return {
    explorations: {
      ...structuredClone(bundle.explorations),
      explorations: [...structuredClone(bundle.explorations.explorations), exploration]
    },
    exploration: structuredClone(exploration),
    prototypeSourceContents,
    sourceWrites
  };
}

/** Archives an exploration without removing any candidate or baseline source. */
export function archiveExploration(bundle: BlueprintProjectBundle, explorationId: string): ExplorationMutationResult {
  const exploration = requireExploration(bundle, explorationId);
  if (exploration.lifecycle === 'promoted') {
    throw new Error(`Promoted exploration "${explorationId}" cannot be archived. Fix: remove this archive call, because a promoted exploration stays on record.`);
  }
  const archived: ExplorationDefinition = { ...structuredClone(exploration), lifecycle: 'archived' };
  return {
    explorations: replaceExploration(bundle.explorations, archived),
    exploration: archived,
    prototypeSourceContents: { ...bundle.prototypeSourceContents },
    sourceWrites: []
  };
}

export function rebaseExploration(bundle: BlueprintProjectBundle, input: RebaseExplorationInput): ExplorationMutationResult {
  const exploration = requireExploration(bundle, input.explorationId);
  const { screenId, state, framePresetId } = exploration.target;
  if (exploration.lifecycle !== 'active') {
    throw new Error(`Exploration "${exploration.id}" is ${exploration.lifecycle}, and only an active exploration takes a rebase. Fix: create a new exploration of screen "${screenId}" for state "${state}" at frame preset "${framePresetId}".`);
  }
  assertDigest('expectedBaseDigest', input.expectedBaseDigest, exploration.target.baseDigest);
  const current = currentScreenForExploration(bundle, exploration);
  const currentPrototype = screenPrototype(current);
  const currentDigest = computeScreenDigest(bundle, current, currentPrototype);
  assertDigest('expectedCurrentDigest', input.expectedCurrentDigest, currentDigest);
  if (!currentPrototype.reviewConditions.some(condition => condition.state === state && condition.framePresetId === framePresetId)) {
    throw new Error(`Canonical screen "${screenId}" does not declare review state "${state}" at frame preset "${framePresetId}", so exploration "${exploration.id}" cannot take its current state. Fix: add the pair to prototype.reviewConditions of screen "${screenId}" in screens.json, or archive exploration "${exploration.id}".`);
  }

  const baselinePrototype = snapshotPrototype(currentPrototype, `exploration-${exploration.id}-baseline`);
  const rebased: ExplorationDefinition = {
    ...structuredClone(exploration),
    target: {
      ...structuredClone(exploration.target),
      baseDigest: currentDigest,
      baseline: {
        screen: structuredClone(current),
        prototype: baselinePrototype
      }
    }
  };
  const prototypeSourceContents = { ...bundle.prototypeSourceContents };
  const sourceWrites: TextSourceWrite[] = [];
  copyPrototypeSources(bundle, currentPrototype, baselinePrototype, prototypeSourceContents, sourceWrites);
  return {
    explorations: replaceExploration(bundle.explorations, rebased),
    exploration: rebased,
    prototypeSourceContents,
    sourceWrites
  };
}

/**
 * Promotes an explicitly selected candidate while preserving the stable current screen ID.
 * The previous current render is appended to independent immutable Vn history and no input object is mutated.
 */
export function promoteExploration(
  bundle: BlueprintProjectBundle,
  input: PromoteExplorationInput
): PromotionResult {
  const exploration = requireExploration(bundle, input.explorationId);
  if (exploration.lifecycle !== 'active') {
    throw new Error(`Exploration "${exploration.id}" must be active before promotion. Fix: create a new exploration of this screen, then promote one of its candidates.`);
  }
  const candidate = requireCandidate(exploration, input.candidateId);
  assertDigest('expectedBaseDigest', input.expectedBaseDigest, exploration.target.baseDigest);
  const baselineDigest = computeScreenDigest(
    bundle,
    exploration.target.baseline.screen,
    exploration.target.baseline.prototype
  );
  assertDigest('stored baseline digest', exploration.target.baseDigest, baselineDigest);

  const current = currentScreenForExploration(bundle, exploration);
  const currentDigest = computeScreenDigest(bundle, current, screenPrototype(current));
  assertDigest('expectedCurrentDigest', input.expectedCurrentDigest, currentDigest);
  const candidateDigest = computeCandidateDigest(bundle, exploration, candidate);
  assertDigest('expectedCandidateDigest', input.expectedCandidateDigest, candidateDigest);

  const currentVersion = nextHistoryVersion(bundle.history, current.id);
  const historicalPrototype = snapshotPrototype(
    screenPrototype(current),
    `history-${storageRecordSegment(current.id)}-v${currentVersion}`
  );
  const historicalScreen = withPrototypeRefs(structuredClone(current), historicalPrototype);
  const historicalVersion: ScreenHistoryEntry = {
    screenId: current.id,
    version: currentVersion,
    state: exploration.target.state,
    framePresetId: exploration.target.framePresetId,
    screen: historicalScreen,
    replacedBy: {
      type: 'exploration-candidate',
      explorationId: exploration.id,
      candidateId: candidate.id
    }
  };

  const promotedScreen = structuredClone(current);
  const promotedPrototype: ScreenPrototypeSource = {
    ...structuredClone(screenPrototype(current)),
    source: screenPrototype(current).source,
    styles: canonicalStyleTargets(screenPrototype(current), candidate.prototype.styles),
    assetRefs: [...candidate.prototype.assetRefs]
  };
  promotedScreen.prototype = promotedPrototype;
  promotedScreen.styleRefs = replaceRefs(
    promotedScreen.styleRefs,
    screenPrototype(current).styles,
    promotedPrototype.styles
  );

  const prototypeSourceContents = { ...bundle.prototypeSourceContents };
  const sourceWrites: TextSourceWrite[] = [];
  copyPrototypeSources(bundle, screenPrototype(current), historicalPrototype, prototypeSourceContents, sourceWrites);
  copyPrototypeIntoCanonical(
    candidate.prototype,
    screenPrototype(promotedScreen),
    bundle,
    prototypeSourceContents,
    sourceWrites
  );

  const screens = structuredClone(bundle.screens);
  screens.screens = screens.screens.map(screen => screen.id === current.id ? promotedScreen : screen);
  const history: ScreenHistoryFile = {
    ...structuredClone(bundle.history),
    entries: [...structuredClone(bundle.history.entries), historicalVersion]
  };

  const promotedExploration: ExplorationDefinition = {
    ...structuredClone(exploration),
    lifecycle: 'promoted',
    selectedCandidateId: candidate.id,
    promotedScreenId: promotedScreen.id
  };
  return {
    screens,
    history,
    explorations: replaceExploration(bundle.explorations, promotedExploration),
    exploration: promotedExploration,
    promotedScreen,
    historicalVersion,
    prototypeSourceContents,
    sourceWrites
  };
}

/** Promotion copies candidate files over canonical files, so a refusal must name the candidate file that holds the failing content. */
export function candidateFileNames(bundle: BlueprintProjectBundle, explorationId: string, candidateId: string): (error: string) => string {
  const exploration = requireExploration(bundle, explorationId);
  return fileNames(prototypeOfScreen(bundle, exploration.target.screenId), requireCandidate(exploration, candidateId).prototype);
}

/** Restore copies history files over canonical files, so a refusal must name the history file that holds the failing content. */
export function historyFileNames(bundle: BlueprintProjectBundle, screenId: string, version: number): (error: string) => string {
  return fileNames(prototypeOfScreen(bundle, screenId), screenPrototype(requireHistoryVersion(bundle, screenId, version).screen));
}

function prototypeOfScreen(bundle: BlueprintProjectBundle, screenId: string): ExplorationPrototypeSource {
  return screenPrototype(bundle.screens.screens.find(screen => screen.id === screenId)!);
}

function fileNames(current: ExplorationPrototypeSource, prototype: ExplorationPrototypeSource): (error: string) => string {
  const copies = prototypeFileCopies(current, prototype);
  return error => nameCopiedFiles(copies, error);
}

/**
 * Restores a prior canonical version as a new current revision. The outgoing current
 * screen is preserved as the next immutable history entry before any canonical bytes change.
 */
export function restoreScreenHistory(
  bundle: BlueprintProjectBundle,
  input: RestoreHistoryInput
): RestoreHistoryResult {
  const current = bundle.screens.screens.find(screen => screen.id === input.screenId);
  if (!current) {
    throw new Error(`Canonical screen "${input.screenId}" does not exist. Fix: pass one of these screen ids: ${declaredScreenIds(bundle)}.`);
  }
  const selectedVersion = requireHistoryVersion(bundle, input.screenId, input.version);
  assertDigest(
    'expectedCurrentDigest',
    input.expectedCurrentDigest,
    computeScreenDigest(bundle, current, screenPrototype(current))
  );
  assertDigest(
    'expectedVersionDigest',
    input.expectedVersionDigest,
    computeHistoryEntryDigest(bundle, selectedVersion)
  );

  const outgoingVersion = nextHistoryVersion(bundle.history, current.id);
  const outgoingPrototype = snapshotPrototype(
    screenPrototype(current),
    `history-${storageRecordSegment(current.id)}-v${outgoingVersion}`
  );
  const historicalVersion: ScreenHistoryEntry = {
    screenId: current.id,
    version: outgoingVersion,
    state: selectedVersion.state,
    framePresetId: selectedVersion.framePresetId,
    screen: withPrototypeRefs(structuredClone(current), outgoingPrototype),
    replacedBy: { type: 'history-restore', version: selectedVersion.version }
  };

  const selectedPrototype = screenPrototype(selectedVersion.screen);
  const currentPrototype = screenPrototype(current);
  const canonicalPrototype: ScreenPrototypeSource = {
    ...structuredClone(selectedPrototype),
    source: currentPrototype.source,
    styles: canonicalStyleTargets(currentPrototype, selectedPrototype.styles),
    assetRefs: [...selectedPrototype.assetRefs]
  };
  const snapshot = withPrototypeRefs(structuredClone(selectedVersion.screen), canonicalPrototype);
  const restoredScreen: ScreenDefinition = { ...snapshot, id: current.id, page: current.page };
  if (current.version === undefined) {
    delete restoredScreen.version;
  } else {
    restoredScreen.version = current.version;
  }

  const prototypeSourceContents = { ...bundle.prototypeSourceContents };
  const sourceWrites: TextSourceWrite[] = [];
  copyPrototypeSources(bundle, currentPrototype, outgoingPrototype, prototypeSourceContents, sourceWrites);
  copyPrototypeIntoCanonical(
    selectedPrototype,
    canonicalPrototype,
    bundle,
    prototypeSourceContents,
    sourceWrites
  );

  const screens = structuredClone(bundle.screens);
  screens.screens = screens.screens.map(screen => screen.id === current.id ? restoredScreen : screen);
  const history: ScreenHistoryFile = {
    ...structuredClone(bundle.history),
    entries: [...structuredClone(bundle.history.entries), historicalVersion]
  };
  return {
    screens,
    history,
    restoredScreen,
    historicalVersion,
    prototypeSourceContents,
    sourceWrites
  };
}

function currentScreenForExploration(bundle: BlueprintProjectBundle, exploration: ExplorationDefinition): ScreenDefinition {
  const current = bundle.screens.screens.find(screen => screen.id === exploration.target.screenId);
  if (!current) {
    throw new Error(`Exploration "${exploration.id}" no longer has a canonical screen target. Fix: restore screen "${exploration.target.screenId}" in screens.json, or delete this exploration record and its prototype files.`);
  }
  return current;
}

function computeCandidateDigest(
  bundle: BlueprintProjectBundle,
  exploration: ExplorationDefinition,
  candidate: ExplorationCandidate
): string {
  return digest({
    explorationId: exploration.id,
    candidate,
    sourceContents: prototypeText(candidate.prototype, bundle.prototypeSourceContents),
    assets: prototypeAssets(candidate.prototype, bundle)
  });
}

function computeScreenDigest(
  bundle: BlueprintProjectBundle,
  screen: SavedScreen,
  prototype: ExplorationPrototypeSource
): string {
  return digest({
    screen,
    sourceContents: prototypeText(prototype, bundle.prototypeSourceContents),
    assets: prototypeAssets(prototype, bundle)
  });
}

function computeHistoryEntryDigest(bundle: BlueprintProjectBundle, entry: ScreenHistoryEntry): string {
  const prototype = screenPrototype(entry.screen);
  return digest({
    entry,
    sourceContents: prototypeText(prototype, bundle.prototypeSourceContents),
    assets: prototypeAssets(prototype, bundle)
  });
}

function prototypeText(prototype: ExplorationPrototypeSource, contents: Record<string, string>): string[] {
  return [prototype.source, ...prototype.styles].map(sourceRef => {
    const content = contents[sourceRef];
    if (typeof content !== 'string' || content.length === 0) {
      throw new Error(`Governed prototype source "${sourceRef}" is missing or empty. Fix: restore "${sourceRef}" from git, or write its content, then call the tool again.`);
    }
    return content;
  });
}

function prototypeAssets(prototype: ExplorationPrototypeSource, bundle: BlueprintProjectBundle): unknown[] {
  return prototype.assetRefs.map(assetRef => {
    const asset = bundle.prototypeAssetContents[assetRef];
    if (!asset) {
      throw new Error(`Governed prototype asset "${assetRef}" is missing. Fix: restore "${assetRef}" from git, or remove it from prototype.assetRefs.`);
    }
    return asset;
  });
}

function digest(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

/** Sorts keys by code unit, because a digest must not change with the locale of the process. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function screenPrototype(screen: SavedScreen): ScreenPrototypeSource {
  if (!screen.prototype) {
    throw new Error(`Canonical screen "${screen.id}" does not have a governed prototype source. Fix: add prototype to screen "${screen.id}" in screens.json, then call the tool again.`);
  }
  return screen.prototype;
}

function snapshotPrototype(
  prototype: ExplorationPrototypeSource,
  marker: string
): ExplorationPrototypeSource {
  return {
    source: insertFileSuffix(prototype.source, marker),
    styles: prototype.styles.map(styleRef => insertFileSuffix(styleRef, marker)),
    assetRefs: [...prototype.assetRefs]
  };
}

function insertFileSuffix(fileRef: string, suffix: string): string {
  const extension = path.posix.extname(fileRef);
  const base = extension.length > 0 ? fileRef.slice(0, -extension.length) : fileRef;
  return `${base}.${suffix}${extension}`;
}

function copyPrototypeSources(
  bundle: BlueprintProjectBundle,
  from: ExplorationPrototypeSource,
  to: ExplorationPrototypeSource,
  contents: Record<string, string>,
  writes: TextSourceWrite[]
): void {
  const fromRefs = [from.source, ...from.styles];
  const toRefs = [to.source, ...to.styles];
  if (fromRefs.length !== toRefs.length) {
    throw new Error('Prototype source snapshots must preserve the source/style shape. Fix: give both prototypes the same number of styles in their records, then call the tool again.');
  }
  fromRefs.forEach((sourceRef, index) => {
    const content = bundle.prototypeSourceContents[sourceRef];
    if (typeof content !== 'string' || content.length === 0) {
      throw new Error(`Governed prototype source "${sourceRef}" is missing or empty. Fix: restore "${sourceRef}" from git, or write its content, then call the tool again.`);
    }
    const targetRef = toRefs[index]!;
    contents[targetRef] = content;
    writes.push({ path: targetRef, content });
  });
}

function copyPrototypeIntoCanonical(
  sourcePrototype: ExplorationPrototypeSource,
  targetPrototype: ExplorationPrototypeSource,
  bundle: BlueprintProjectBundle,
  contents: Record<string, string>,
  writes: TextSourceWrite[]
): void {
  const sourceRefs = [sourcePrototype.source, ...sourcePrototype.styles];
  const targetRefs = [targetPrototype.source, ...targetPrototype.styles];
  sourceRefs.forEach((sourceRef, index) => {
    const content = bundle.prototypeSourceContents[sourceRef];
    if (typeof content !== 'string' || content.length === 0) {
      throw new Error(`Governed prototype source "${sourceRef}" is missing or empty. Fix: restore "${sourceRef}" from git, or write its content, then call the tool again.`);
    }
    const targetRef = targetRefs[index];
    if (!targetRef) {
      throw new Error('Candidate styles could not be mapped to canonical screen source paths. Fix: give the candidate the same number of styles as the screen, then call the tool again.');
    }
    contents[targetRef] = content;
    writes.push({ path: targetRef, content });
  });
}

export function canonicalStyleTargets(current: Pick<ExplorationPrototypeSource, 'source' | 'styles'>, candidateStyles: string[]): string[] {
  return candidateStyles.map((_, index) => current.styles[index] ?? insertFileSuffix(current.source, `style-${index + 1}`));
}

/** Each canonical file that this prototype overwrites, with the file that holds its content. */
export function prototypeFileCopies(current: Pick<ExplorationPrototypeSource, 'source' | 'styles'>, prototype: Pick<ExplorationPrototypeSource, 'source' | 'styles'>): Array<[target: string, written: string]> {
  const styles = canonicalStyleTargets(current, prototype.styles);
  return [[current.source, prototype.source], ...styles.map((target, index): [string, string] => [target, prototype.styles[index]])];
}

export function nameCopiedFiles(copies: ReadonlyArray<[target: string, written: string]>, error: string): string {
  return copies.reduce((text, [target, written]) => text.replaceAll(target, written), error);
}

function withPrototypeRefs<T extends SavedScreen>(screen: T, prototype: ExplorationPrototypeSource): T {
  const current = screenPrototype(screen);
  screen.prototype = {
    ...screen.prototype!,
    source: prototype.source,
    styles: [...prototype.styles],
    assetRefs: [...prototype.assetRefs]
  };
  screen.styleRefs = replaceRefs(screen.styleRefs, current.styles, prototype.styles);
  screen.styleEvidence = screen.styleEvidence?.map(evidence => ({
    ...evidence,
    styleRef: replaceRef(evidence.styleRef, current.styles, prototype.styles),
    ...(evidence.sourceAnchor
      ? { sourceAnchor: replaceRef(evidence.sourceAnchor, current.styles, prototype.styles) }
      : {})
  }));
  return screen;
}

function replaceRefs(refs: string[], from: string[], to: string[]): string[] {
  return refs.map(ref => replaceRef(ref, from, to));
}

function replaceRef(ref: string, from: string[], to: string[]): string {
  const index = from.indexOf(ref);
  return index >= 0 ? (to[index] ?? ref) : ref;
}

function nextHistoryVersion(history: ScreenHistoryFile, screenId: string): number {
  const versions = history.entries
    .filter(entry => entry.screenId === screenId)
    .map(entry => entry.version);
  return versions.length === 0 ? 1 : Math.max(...versions) + 1;
}

function requireHistoryVersion(
  bundle: BlueprintProjectBundle,
  screenId: string,
  version: number
): ScreenHistoryEntry {
  const entry = bundle.history.entries.find(candidate => (
    candidate.screenId === screenId && candidate.version === version
  ));
  if (!entry) {
    throw new Error(`History for canonical screen "${screenId}" does not contain V${version}. Fix: pass one of these versions: ${bundle.history.entries.filter(candidate => candidate.screenId === screenId).map(candidate => candidate.version).join(', ') || 'none, because this screen has no history'}.`);
  }
  return entry;
}

function replaceExploration(file: ExplorationFile, replacement: ExplorationDefinition): ExplorationFile {
  return {
    ...structuredClone(file),
    explorations: file.explorations.map(exploration => (
      exploration.id === replacement.id ? structuredClone(replacement) : structuredClone(exploration)
    ))
  };
}

function declaredScreenIds(bundle: BlueprintProjectBundle): string {
  return bundle.screens.screens.map(screen => screen.id).join(', ') || 'none, so add a screen first';
}

function requireExploration(bundle: BlueprintProjectBundle, explorationId: string): ExplorationDefinition {
  const exploration = bundle.explorations.explorations.find(candidate => candidate.id === explorationId);
  if (!exploration) {
    throw new Error(`Exploration "${explorationId}" does not exist. Fix: pass one of these exploration ids: ${bundle.explorations.explorations.map(candidate => candidate.id).join(', ') || 'none, so create one with the explore tool'}.`);
  }
  return exploration;
}

function requireCandidate(exploration: ExplorationDefinition, candidateId: string): ExplorationCandidate {
  const candidate = exploration.candidates.find(item => item.id === candidateId);
  if (!candidate) {
    throw new Error(`Exploration "${exploration.id}" does not contain candidate "${candidateId}". Fix: pass one of these candidate ids: ${exploration.candidates.map(item => item.id).join(', ')}.`);
  }
  return candidate;
}

function slugOf(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Blueprint makes an id only from a name that the agent passes, because a number or a hash does not say what the id holds. */
function descriptiveId(label: string, id: string, taken: ReadonlySet<string>, nameField: string): string {
  if (id.length > ID_LENGTH_CAP) {
    throw new Error(`${label} "${id}" is ${id.length} characters, over the limit of ${ID_LENGTH_CAP}. Fix: pass a shorter ${nameField}.`);
  }
  if (taken.has(id)) {
    throw new Error(`${label} "${id}" already exists. Fix: pass another descriptive ${nameField}.`);
  }
  return id;
}

function requireSlug(label: string, value: string): string {
  const slug = slugOf(value);
  if (!slug) {
    throw new Error(`${label} "${value}" has no letter or digit, so Blueprint cannot make an id from it. Fix: pass a name with words that say what it holds.`);
  }
  return slug;
}

function assertSafeId(label: string, value: string): void {
  if (!SAFE_ID.test(value)) {
    throw new Error(`${label} "${value}" must use 1-64 lowercase letters, numbers, or internal hyphens. Fix: rewrite it in that form, such as "option-a".`);
  }
}

function assertHumanText(label: string, value: string): void {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${label} must be non-empty, at most 160 characters, and contain no control characters. Fix: pass one line of text with 1 to 160 characters.`);
  }
}

function assertUniqueLabels(labels: string[]): void {
  const seen = new Set<string>();
  for (const label of labels) {
    assertHumanText('Candidate label', label);
    const key = label.trim().toLocaleLowerCase();
    if (seen.has(key)) {
      throw new Error(`Duplicate candidate label "${label}". Fix: give each candidate its own label.`);
    }
    seen.add(key);
  }
}

function assertDigest(label: string, expected: string, actual: string): void {
  if (expected !== actual) {
    throw new Error(`${label} is stale; expected "${expected}" but current digest is "${actual}". Fix: read the current state again, confirm that this change still applies, then pass digest "${actual}" as ${label}.`);
  }
}
