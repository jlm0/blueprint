import { type BlueprintAgentActivityFocus, activityFocusForBoundary, boundaryDisplayName } from '../core/activity';
import type { CanvasProjectBundle } from '../core/types';
import type { CompiledPrototypeShadow } from '../prototype/compiler';
import { setAgentStatus } from './agent-focus';
import { replaceMountedBoard } from './boards';
import {
  activeBoardId,
  boardState,
  changeBaseline,
  focusedReviewIsRequested,
  latestChanges,
  project,
  projectApplyQueue,
  setChangeBaseline,
  setLatestChanges,
  setProject,
  setProjectApplyQueue
} from './canvas-state';
import {
  changeMarkBeforeShadow,
  changeMarkTargetForSlot,
  clearFrameChangeMarks,
  isFrameMarkedChanged,
  renderFrameChangeMarks,
  reportFrameChangeMarks
} from './change-marks';
import { gpuBackend } from './chrome';
import { el, errorMessage } from './dom';
import { slotScreenFrame } from './frame-host';
import { createFrameOverlay, resetFrameOverlay, showFrameOverlay } from './frame-overlay';
import { keepFrameOutputSnapshots } from './frame-output-client';
import { prototypeHostsUsingBoundary } from './frame-uses';
import { refreshItemNav } from './navigation';
import { mountSplitWipeHandle, syncDomBeforeSurface } from './shadow-surface';
import { refreshSurround } from './surround';

export type ChangeViewMode = 'after' | 'before' | 'wipe';

export const changeOverlay = createFrameOverlay('bp-chrome-change-layer', 'bp-chrome-change-box', 'changeBoundaryIds');

export let viewingChangeBaseline = false;

let changeViewMode: ChangeViewMode = 'after';
let wipeRatio = 0.5;
let liveProjectDuringBaselineView: CanvasProjectBundle | undefined;
let lastRenderedBaseline: CanvasProjectBundle | undefined;
let beforeShadowUploadedByHost: WeakMap<HTMLElement, CompiledPrototypeShadow> | undefined;
let changeBar: HTMLElement;
let changeLabel: HTMLElement;
let changeToggle: HTMLButtonElement;
let changeWipeButton: HTMLButtonElement;

function uploadedBeforeMap(): WeakMap<HTMLElement, CompiledPrototypeShadow> {
  beforeShadowUploadedByHost ??= new WeakMap();
  return beforeShadowUploadedByHost;
}

export function createChangeBar(): HTMLElement {
  changeBar = el('div', 'bp-chrome-changes');
  changeBar.hidden = true;
  changeBar.setAttribute('role', 'group');
  changeBar.setAttribute('aria-label', 'Latest changes');
  changeLabel = el('span', 'bp-chrome-changes-label');
  changeToggle = el('button', 'bp-chrome-changes-toggle', 'Before') as HTMLButtonElement;
  changeToggle.type = 'button';
  changeToggle.title = 'Show the canvas before these changes';
  changeToggle.setAttribute('aria-pressed', 'false');
  changeToggle.addEventListener('click', () => queueChangeBaselineView(changeViewMode === 'before' ? 'after' : 'before'));
  changeWipeButton = el('button', 'bp-chrome-changes-wipe', 'Wipe') as HTMLButtonElement;
  changeWipeButton.type = 'button';
  changeWipeButton.title = 'Compare before and after with a split wipe';
  changeWipeButton.setAttribute('aria-pressed', 'false');
  changeWipeButton.addEventListener('click', () => queueChangeBaselineView(changeViewMode === 'wipe' ? 'after' : 'wipe'));
  const changeDismiss = el('button', 'bp-chrome-changes-dismiss', '×') as HTMLButtonElement;
  changeDismiss.type = 'button';
  changeDismiss.title = 'Dismiss change markers';
  changeDismiss.setAttribute('aria-label', 'Dismiss change markers');
  changeDismiss.addEventListener('click', dismissChanges);
  changeBar.append(el('span', 'bp-chrome-changes-mark'), changeLabel, changeToggle, changeWipeButton, changeDismiss);
  return changeBar;
}

export function narrowScreenChangesToSections(
  previous: CanvasProjectBundle,
  next: CanvasProjectBundle,
  focuses: BlueprintAgentActivityFocus[]
): BlueprintAgentActivityFocus[] {
  return focuses.flatMap(focus => {
    if (focus.kind !== 'screen') return [focus];
    const before = previous.screens.screens.find(screen => screen.id === focus.localId);
    const after = next.screens.screens.find(screen => screen.id === focus.localId);
    if (!before?.prototype || !after?.prototype || JSON.stringify(before) !== JSON.stringify(after)) return [focus];
    const ownedFiles = [...after.prototype.styles, ...after.prototype.assetRefs];
    if (ownedFiles.some(file => previous.prototypeSourceContents[file] !== next.prototypeSourceContents[file])) return [focus];
    const beforeMarkup = sectionMarkup(previous.prototypeSourceContents[before.prototype.source]);
    const afterMarkup = sectionMarkup(next.prototypeSourceContents[after.prototype.source]);
    if (!beforeMarkup || !afterMarkup || beforeMarkup.outside !== afterMarkup.outside) return [focus];
    const sectionIds = [...afterMarkup.sections.keys()].filter(id => afterMarkup.sections.get(id) !== beforeMarkup.sections.get(id));
    return sectionIds.length > 0
      ? sectionIds.map(id => activityFocusForBoundary(next, 'section', `${focus.localId}/${id}`))
      : [focus];
  });
}

function sectionMarkup(source: string | undefined): { outside: string; sections: Map<string, string> } | undefined {
  if (source === undefined) return undefined;
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  const markers = [...parsed.querySelectorAll('[data-blueprint-section]')];
  const sections = new Map(markers.map(marker => [marker.getAttribute('data-blueprint-section') ?? '', marker.outerHTML] as const));
  for (const marker of markers) marker.replaceWith(parsed.createComment(marker.getAttribute('data-blueprint-section') ?? ''));
  return { outside: parsed.documentElement.outerHTML, sections };
}

let changeMarksApplies = 0;

export function renderChangeAnnotations(): void {
  resetFrameOverlay(changeOverlay);
  refreshItemNav();
  for (const element of document.querySelectorAll('.bp-chrome-changed')) element.classList.remove('bp-chrome-changed');
  if (lastRenderedBaseline !== changeBaseline?.bundle) {
    lastRenderedBaseline = changeBaseline?.bundle;
    beforeShadowUploadedByHost = undefined;
    changeViewMode = 'after';
    viewingChangeBaseline = false;
    clearComparisonArtifacts(document, true);
  }
  renderChangeBar();
  const root = activeBoardId ? boardState.get(activeBoardId)?.root : undefined;
  if (root && activeBoardId === 'screens' && !focusedReviewIsRequested() && changeBaseline && latestChanges.length > 0) {
    renderFrameChangeMarks({
      root,
      before: changeBaseline.bundle,
      after: liveProjectDuringBaselineView ?? project,
      showOutlines: changeViewMode === 'after',
      report: state => {
        if (changeMarksApplies === 0) changeBar.dataset.marks = state;
      }
    });
    applyScreenChangeComparison(root);
    return;
  }
  clearBeforeCacheAndDom(root);
  clearFrameChangeMarks();
  if (changeMarksApplies === 0) delete changeBar.dataset.marks;
  if (!root || latestChanges.length === 0) return;
  const frameChanges = new Map<HTMLElement, Set<string>>();
  for (const change of latestChanges) {
    const hosts = activeBoardId === 'screens' && (change.kind === 'primitive' || change.kind === 'component' || change.kind === 'section')
      ? prototypeHostsUsingBoundary(root, change)
      : [];
    for (const host of hosts) frameChanges.set(host, new Set([...frameChanges.get(host) ?? [], change.boundaryId]));
    if (hosts.length > 0) continue;
    for (const element of root.querySelectorAll<HTMLElement>('[data-boundary-id]')) {
      if (element.dataset.boundaryId === change.boundaryId) element.classList.add('bp-chrome-changed');
    }
  }
  for (const [host, boundaryIds] of frameChanges) showFrameOverlay(changeOverlay, host, boundaryIds);
}

/** An edit that waits in the live queue must keep the state on pending, because the marks on the canvas do not answer for it yet. */
export function beginChangeMarksApply(): void {
  changeMarksApplies += 1;
  changeBar.dataset.marks = 'pending';
}

export function endChangeMarksApply(): void {
  changeMarksApplies -= 1;
  if (changeMarksApplies === 0 && !reportFrameChangeMarks()) delete changeBar.dataset.marks;
}

function renderChangeBar(): void {
  changeBar.hidden = latestChanges.length === 0;
  const liveProject = liveProjectDuringBaselineView ?? project;
  const names = latestChanges.map(change => boundaryDisplayName(liveProject, change.kind, change.localId));
  const listed = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  changeLabel.textContent = `${latestChanges.length === 1 ? '1 change' : `${latestChanges.length} changes`}: ${listed}`;
  changeLabel.title = names.join(', ');
  const isBefore = changeViewMode === 'before';
  const isWipe = changeViewMode === 'wipe';
  changeToggle.setAttribute('aria-pressed', String(isBefore));
  changeToggle.textContent = isBefore ? 'After' : 'Before';
  changeToggle.title = isBefore ? 'Show the canvas with these changes' : 'Show the canvas before these changes';
  changeWipeButton.hidden = activeBoardId !== 'screens' || focusedReviewIsRequested();
  changeWipeButton.setAttribute('aria-pressed', String(isWipe));
  changeBar.classList.toggle('bp-chrome-changes-before', isBefore);
  changeBar.classList.toggle('bp-chrome-changes-wipe-active', isWipe);
}

function clearComparisonArtifacts(scope: ParentNode, dropGpuBefore: boolean): void {
  for (const node of scope.querySelectorAll('.bp-chrome-before-surface, .bp-chrome-wipe-handle')) node.remove();
  for (const host of scope.querySelectorAll<HTMLElement>('.canonical-prototype-screen')) {
    delete host.dataset.changeView;
    if (gpuBackend) {
      gpuBackend.setComparison(host, 'none');
      if (dropGpuBefore) gpuBackend.setBeforeSurface(host, undefined, 0, 0);
    }
  }
}

function clearBeforeCacheAndDom(root?: HTMLElement): void {
  clearComparisonArtifacts(root ?? document, true);
  beforeShadowUploadedByHost = undefined;
}

function applyComparisonToHost(host: HTMLElement): void {
  if (activeBoardId !== 'screens' || focusedReviewIsRequested() || !changeBaseline || latestChanges.length === 0) return;
  const slot = host.closest<HTMLElement>('.frame-slot[data-live-frame-key]');
  const frame = slot ? slotScreenFrame(slot) : undefined;
  const target = slot ? changeMarkTargetForSlot(slot) : undefined;
  if (!frame?.mounted || !target) return;

  if (changeViewMode === 'after') {
    host.querySelector(':scope > .bp-chrome-before-surface')?.remove();
    host.querySelector(':scope > .bp-chrome-wipe-handle')?.remove();
    delete host.dataset.changeView;
    gpuBackend?.setComparison(host, 'after', wipeRatio);
    return;
  }

  const beforeShadow = changeMarkBeforeShadow(target);
  if (!beforeShadow) return;
  const mode = changeViewMode;
  const { width, height } = frame.source.preset;
  host.dataset.changeView = mode;

  if (gpuBackend?.mode === 'webgpu') {
    const uploaded = uploadedBeforeMap();
    if (uploaded.get(host) !== beforeShadow) {
      gpuBackend.setBeforeSurface(host, beforeShadow, width, height);
      uploaded.set(host, beforeShadow);
    }
    gpuBackend.setComparison(host, mode, wipeRatio);
  } else {
    syncDomBeforeSurface(host, beforeShadow, width, height, mode, wipeRatio);
  }

  const root = boardState.get('screens')?.root;
  const screenChanged = isFrameMarkedChanged(target.key) || latestChanges.some(change => (
    change.screenId === target.screenId
    || (change.kind === 'screen' && change.localId === target.screenId)
    || (root ? prototypeHostsUsingBoundary(root, change).includes(host) : false)
  ));
  if (mode === 'wipe' && screenChanged) {
    mountSplitWipeHandle(host, wipeRatio, ratio => {
      wipeRatio = ratio;
      syncAllWipeRatios(root);
    });
  } else {
    host.querySelector(':scope > .bp-chrome-wipe-handle')?.remove();
  }
}

function syncAllWipeRatios(root: HTMLElement | undefined): void {
  if (!root || changeViewMode !== 'wipe') return;
  for (const host of root.querySelectorAll<HTMLElement>('.canonical-prototype-screen[data-change-view="wipe"]')) {
    const handle = host.querySelector<HTMLElement>(':scope > .bp-chrome-wipe-handle');
    if (handle) {
      handle.style.left = `${(wipeRatio * 100).toFixed(2)}%`;
      handle.setAttribute('aria-valuenow', String(Math.round(wipeRatio * 100)));
    }
    if (gpuBackend?.mode === 'webgpu') {
      gpuBackend.setComparison(host, 'wipe', wipeRatio);
    } else {
      const beforeHost = host.querySelector<HTMLElement>(':scope > .bp-chrome-before-surface');
      if (beforeHost) {
        beforeHost.style.clipPath = `inset(0 ${((1 - wipeRatio) * 100).toFixed(2)}% 0 0)`;
      }
    }
  }
}

function applyScreenChangeComparison(root: HTMLElement): void {
  for (const host of root.querySelectorAll<HTMLElement>('.canonical-prototype-screen')) {
    applyComparisonToHost(host);
  }
}

/** Syncs a newly mounted screen host to the active change comparison mode (`after` / `before` / `wipe`). */
export function syncMountedHostComparison(host: HTMLElement): void {
  applyComparisonToHost(host);
}

function queueChangeBaselineView(mode: ChangeViewMode): void {
  setProjectApplyQueue(projectApplyQueue.then(async () => {
    if (!changeBaseline || latestChanges.length === 0) return;
    if (activeBoardId === 'screens' && !focusedReviewIsRequested()) {
      const nextMode = changeViewMode === mode ? 'after' : mode;
      changeViewMode = nextMode;
      viewingChangeBaseline = nextMode === 'before';
      renderChangeAnnotations();
      return;
    }

    const show = mode === 'before';
    if (show === viewingChangeBaseline) return;
    if (show) {
      liveProjectDuringBaselineView = project;
      setProject(changeBaseline.bundle);
      changeViewMode = 'before';
      viewingChangeBaseline = true;
    } else {
      setProject(exitChangeBaselineView());
    }
    refreshSurround();
    await Promise.all([...boardState.keys()].map(id => replaceMountedBoard(id)));
    renderChangeBar();
  }).catch(error => {
    setAgentStatus('waiting', errorMessage(error));
  }));
}

export function exitChangeBaselineView(): CanvasProjectBundle {
  const liveProject = liveProjectDuringBaselineView ?? project;
  liveProjectDuringBaselineView = undefined;
  changeViewMode = 'after';
  viewingChangeBaseline = false;
  clearComparisonArtifacts(document, true);
  beforeShadowUploadedByHost = undefined;
  return liveProject;
}

function dismissChanges(): void {
  if (viewingChangeBaseline && liveProjectDuringBaselineView) queueChangeBaselineView('after');
  setProjectApplyQueue(projectApplyQueue.then(() => {
    changeViewMode = 'after';
    viewingChangeBaseline = false;
    lastRenderedBaseline = undefined;
    clearBeforeCacheAndDom(document.body);
    clearFrameChangeMarks();
    setChangeBaseline(undefined);
    setLatestChanges([]);
    renderChangeAnnotations();
    keepFrameOutputSnapshots(new Set([project]));
  }, () => undefined));
}
