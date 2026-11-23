import {
  type BoardConfig,
  type BoardId,
  type MountedBoard,
  activeBoardId,
  boardState,
  currentCanvasViewKey,
  focusedReviewIsRequested,
  getSavedCanvasView,
  project,
  saveCanvasView,
  setActiveBoardId
} from './canvas-state';
import { canvas, documentView, explorationNavigator, gpuBackend, invalidateFrameHeaderCache, viewport, world } from './chrome';
import { el } from './dom';
import type { FrameMounter } from './frame-mounting';
import { mountedPrototypeSurface } from './frame-overlay';
import { fitIcon } from './icons';
import { refreshCanvasReviewState } from './review-state';
import { activeItem, activeSection } from './sections';
import { prototypeShadowSurfaceForHost } from './shadow-surface';

export const frameMounterByRoot = new WeakMap<HTMLElement, FrameMounter>();
let frameMountReadyByHost: WeakMap<HTMLElement, Promise<void>> | undefined;

/** Returns the lazy WeakMap tracking pending worker-backed screen mounts by host. */
export function frameMountReadyMap(): WeakMap<HTMLElement, Promise<void>> {
  frameMountReadyByHost ??= new WeakMap<HTMLElement, Promise<void>>();
  return frameMountReadyByHost;
}

export let boardConfigs: Record<BoardId, BoardConfig>;
let refreshNavigationState: () => void;
let renderCanvasAnnotations: () => void;

// A board mount and the annotations call navigation, and navigation shows boards, so main.ts passes them in to keep the imports acyclic.
export function wireBoards(wiring: {
  configs: Record<BoardId, BoardConfig>;
  refreshNavigationState: () => void;
  renderCanvasAnnotations: () => void;
}): void {
  boardConfigs = wiring.configs;
  refreshNavigationState = wiring.refreshNavigationState;
  renderCanvasAnnotations = wiring.renderCanvasAnnotations;
}

let fitButton: HTMLButtonElement;
let canvasControls: HTMLElement;
let zoomReadout: HTMLButtonElement;
let shortcutsWired = false;

/** Returns the bottom-right zoom & fit toolbar container mounted on canvas views. */
export function canvasControlsBar(): HTMLElement {
  return canvasControls;
}

export function createFitButton(): HTMLElement {
  canvasControls = el('div', 'bp-chrome-canvas-controls');
  canvasControls.setAttribute('role', 'group');
  canvasControls.setAttribute('aria-label', 'Canvas zoom controls');

  const zoomOut = el('button', 'bp-chrome-zoom-out bp-chrome-canvas-control-btn', '−') as HTMLButtonElement;
  zoomOut.type = 'button';
  zoomOut.title = 'Zoom out (-)';
  zoomOut.setAttribute('aria-label', 'Zoom out');
  zoomOut.addEventListener('click', () => {
    const size = canvas.viewportSize();
    canvas.zoomAt(size.width / 2, size.height / 2, 0.8);
  });

  zoomReadout = el('button', 'bp-chrome-zoom-readout bp-chrome-canvas-control-btn', '100%') as HTMLButtonElement;
  zoomReadout.type = 'button';
  zoomReadout.title = 'Reset zoom to 100% (Cmd/Ctrl+0)';
  zoomReadout.setAttribute('aria-label', 'Reset zoom to 100%');
  zoomReadout.addEventListener('click', () => canvas.zoomToScale(1, { durationMs: 180 }));

  const zoomIn = el('button', 'bp-chrome-zoom-in bp-chrome-canvas-control-btn', '+') as HTMLButtonElement;
  zoomIn.type = 'button';
  zoomIn.title = 'Zoom in (+)';
  zoomIn.setAttribute('aria-label', 'Zoom in');
  zoomIn.addEventListener('click', () => {
    const size = canvas.viewportSize();
    canvas.zoomAt(size.width / 2, size.height / 2, 1.25);
  });

  // Quiet chrome verb: jump back out to a fitted view of the active board.
  fitButton = el('button', 'bp-chrome-fit') as HTMLButtonElement;
  fitButton.type = 'button';
  fitButton.title = 'Zoom to fit the canvas (Shift+1)';
  fitButton.setAttribute('aria-label', 'Zoom to fit the canvas');
  fitButton.innerHTML = `${fitIcon()}<span>Fit</span>`;
  fitButton.addEventListener('click', () => {
    if (activeBoardId) {
      boardState.get(activeBoardId)?.mounted.fit();
    }
  });

  let lastZoomLabel = '100%';
  canvasControls.append(zoomOut, zoomReadout, zoomIn, fitButton);
  canvas.onViewChange(view => {
    const nextZoomLabel = `${Math.max(1, Math.round(view.s * 100))}%`;
    if (nextZoomLabel !== lastZoomLabel) {
      lastZoomLabel = nextZoomLabel;
      zoomReadout.textContent = nextZoomLabel;
    }
  });
  wireCanvasShortcuts();
  return canvasControls;
}

function wireCanvasShortcuts(): void {
  if (shortcutsWired) return;
  shortcutsWired = true;
  window.addEventListener('keydown', event => {
    if (viewport.hidden || activeBoardId !== 'screens') return;
    if (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable]')) return;

    if ((event.metaKey || event.ctrlKey) && event.key === '0') {
      event.preventDefault();
      canvas.zoomToScale(1, { durationMs: 180 });
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      const size = canvas.viewportSize();
      canvas.zoomAt(size.width / 2, size.height / 2, 1.25);
      return;
    }
    if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      const size = canvas.viewportSize();
      canvas.zoomAt(size.width / 2, size.height / 2, 0.8);
      return;
    }
    const root = boardState.get('screens')?.root;
    if (!root) return;
    if (event.shiftKey && (event.code === 'Digit1' || event.key === '!')) {
      event.preventDefault();
      const slots = [...root.querySelectorAll<HTMLElement>('.frame-slot')];
      canvas.fitTo(slots, { animate: true, overview: true });
      return;
    }
    if (event.shiftKey && (event.code === 'Digit2' || event.key === '@')) {
      event.preventDefault();
      const selected = root.querySelector<HTMLElement>('.frame-slot:has(.bp-chrome-selected, .bp-chrome-selection-layer)');
      const slots = selected ? [selected] : [...root.querySelectorAll<HTMLElement>('.frame-slot')];
      canvas.fitTo(slots, { animate: true, overview: true });
    }
  });
}

export function showBoard(id: BoardId): void {
  const config = boardConfigs[id];
  if (!config) {
    return;
  }

  if (activeBoardId) {
    const current = boardState.get(activeBoardId);
    if (current) {
      rememberBoardView(activeBoardId, current);
      current.root.hidden = true;
    }
  }

  const state = ensureBoard(id, config);
  invalidateFrameHeaderCache();
  state.root.hidden = false;
  const onCanvas = config.surface === 'canvas';
  viewport.hidden = !onCanvas;
  documentView.hidden = onCanvas;
  canvasControls.hidden = !onCanvas;
  fitButton.hidden = !onCanvas;
  state.mounted.configure();
  setActiveBoardId(id);

  const showingFocusedReview = id === 'screens' && focusedReviewIsRequested();
  explorationNavigator.hidden = !showingFocusedReview;
  refreshNavigationState();

  const url = new URL(window.location.href);
  url.searchParams.set('board', id);
  if (onCanvas) {
    url.searchParams.delete('section');
    url.searchParams.delete('item');
  } else {
    url.searchParams.set('section', activeSection);
    const item = activeItem(project, activeSection);
    if (item) url.searchParams.set('item', item.id);
    else url.searchParams.delete('item');
  }
  history.replaceState(null, '', url);

  const restoredView = onCanvas ? (state.view ?? getSavedCanvasView(currentCanvasViewKey(id))) : undefined;
  if (!onCanvas) {
    documentView.scrollTop = state.scrollTop ?? 0;
  } else if (restoredView) {
    canvas.setView(restoredView);
  } else {
    requestAnimationFrame(() => state.mounted.fit());
  }

  refreshCanvasReviewState(id);
  renderCanvasAnnotations();
}

function rememberBoardView(id: BoardId, state: MountedBoard): void {
  if (boardConfigs[id].surface === 'canvas') {
    const snapshot = canvas.snapshot();
    state.view = snapshot;
    saveCanvasView(currentCanvasViewKey(id), snapshot);
  } else {
    state.scrollTop = documentView.scrollTop;
  }
}

function boardContainer(id: BoardId): HTMLElement {
  return boardConfigs[id].surface === 'canvas' ? world : documentView;
}

function ensureBoard(id: BoardId, config: BoardConfig): MountedBoard {
  const existing = boardState.get(id);
  if (existing) {
    return existing;
  }

  const root = el('section', config.className);
  root.dataset.boardRoot = id;
  root.hidden = true;
  root.setAttribute('aria-label', config.label);
  boardContainer(id).append(root);

  const mounted = config.mount({ root, canvas, project });
  const state: MountedBoard = { root, mounted, view: null };
  boardState.set(id, state);
  return state;
}

export function discardBoard(id: BoardId): void {
  const root = boardState.get(id)?.root;
  if (root) {
    gpuBackend?.unregisterWithin(root);
    root.remove();
  }
  boardState.delete(id);
  invalidateFrameHeaderCache();
}

// Rebuilds a board from scratch (used when the screens page or the
// document item changes); the fresh mount refits instead of restoring a stale view.
export function remountBoard(id: BoardId): void {
  discardBoard(id);
  if (activeBoardId === id) {
    setActiveBoardId(null);
    showBoard(id);
  }
}

/** Resolves true when new frames replace a board with none and the board fits them, because a view saved on the unavailable panel leaves them out of view. */
export async function replaceMountedBoard(id: BoardId): Promise<boolean> {
  const current = boardState.get(id);
  if (!current) return false;
  const config = boardConfigs[id];
  const isActive = activeBoardId === id;
  const onCanvas = config.surface === 'canvas';
  const view = isActive && onCanvas ? canvas.snapshot() : current.view;
  const scrollTop = isActive && !onCanvas ? documentView.scrollTop : current.scrollTop;
  const nextRoot = el('section', `${config.className} bp-chrome-live-board-next`);
  nextRoot.dataset.boardRoot = id;
  nextRoot.hidden = !isActive;
  nextRoot.setAttribute('aria-label', config.label);
  nextRoot.setAttribute('aria-busy', 'true');
  nextRoot.style.visibility = 'hidden';
  if (!onCanvas) nextRoot.style.position = 'absolute';
  boardContainer(id).append(nextRoot);
  const mounted = config.mount({ root: nextRoot, canvas, project });
  if (isActive) await waitForBoardFrames(nextRoot);
  if (boardState.get(id) !== current) {
    nextRoot.remove();
    return false;
  }

  const fitsNewFrames = onCanvas && !current.root.querySelector('.frame-slot') && nextRoot.querySelector('.frame-slot') !== null;
  gpuBackend?.unregisterWithin(current.root);
  current.root.remove();
  nextRoot.style.removeProperty('visibility');
  nextRoot.style.removeProperty('position');
  nextRoot.removeAttribute('aria-busy');
  nextRoot.classList.remove('bp-chrome-live-board-next');
  nextRoot.classList.add('bp-chrome-live-board-enter');
  const nextState: MountedBoard = { root: nextRoot, mounted, view: fitsNewFrames ? null : view, ...(scrollTop === undefined ? {} : { scrollTop }) };
  boardState.set(id, nextState);
  invalidateFrameHeaderCache();
  if (isActive) {
    mounted.configure();
    if (fitsNewFrames) mounted.fit();
    else if (onCanvas && view) canvas.setView(view);
    if (!onCanvas) documentView.scrollTop = scrollTop ?? 0;
    refreshNavigationState();
    refreshCanvasReviewState(id);
    renderCanvasAnnotations();
  }
  return fitsNewFrames;
}

async function waitForBoardFrames(root: HTMLElement): Promise<void> {
  await frameMounterByRoot.get(root)?.visibleMounted();
  await waitForPrototypeFrames(root);
}

export async function waitForPrototypeFrames(root: HTMLElement): Promise<void> {
  const readyByHost = frameMountReadyByHost;
  const mountWaits: Promise<void>[] = [];
  if (readyByHost) {
    for (const screenHost of root.querySelectorAll<HTMLElement>('.canonical-prototype-screen')) {
      const pendingMount = readyByHost.get(screenHost);
      if (pendingMount) mountWaits.push(pendingMount);
    }
  }
  if (mountWaits.length > 0) await Promise.all(mountWaits);

  const readyStates = new Set<Promise<void>>();
  for (const host of root.querySelectorAll<HTMLElement>('.canonical-prototype-surface, .canonical-primitive-surface')) {
    const surface = prototypeShadowSurfaceForHost(host);
    if (surface) readyStates.add(surface.ready);
  }
  for (const screenHost of root.querySelectorAll<HTMLElement>('.canonical-prototype-screen')) {
    const shadow = mountedPrototypeSurface(screenHost);
    const surfaceHost = shadow?.host;
    if (surfaceHost instanceof HTMLElement) {
      const surface = prototypeShadowSurfaceForHost(surfaceHost);
      if (surface) readyStates.add(surface.ready);
    }
  }
  await Promise.all(readyStates);
}
