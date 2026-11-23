import { boundaryDisplayName } from '../core/activity';
import { type BoundaryRegion, hitTestBoundaryRegions } from './boundary-extent';
import { project } from './canvas-state';
import { canvas, viewport } from './chrome';
import { getCachedBoundaryRegions, mountedPrototypeSurface } from './frame-overlay';

export interface BoundaryPreviewState {
  readonly host: HTMLElement;
  readonly region: BoundaryRegion;
  readonly displayLabel: string;
  readonly badgeText: string;
}

type BoundaryPreviewListener = (preview: BoundaryPreviewState | undefined) => void;

let previewListeners: Set<BoundaryPreviewListener> | undefined;
let currentPreview: BoundaryPreviewState | undefined;
let pendingPointer: { clientX: number; clientY: number; target: EventTarget | null } | undefined;
let rafId: number | undefined;
let wired = false;

function listeners(): Set<BoundaryPreviewListener> {
  previewListeners ??= new Set();
  return previewListeners;
}

/** Subscribes to hover boundary target changes; returns an unsubscribe callback. */
export function onBoundaryPreviewChange(listener: BoundaryPreviewListener): () => void {
  const set = listeners();
  set.add(listener);
  return () => set.delete(listener);
}

/** Returns the currently hovered boundary target, if any. */
export function hoveredBoundaryPreview(): BoundaryPreviewState | undefined {
  return currentPreview;
}

function setPreview(next: BoundaryPreviewState | undefined): void {
  if (
    currentPreview?.host === next?.host &&
    currentPreview?.region.boundaryId === next?.region.boundaryId &&
    currentPreview?.region.instance === next?.region.instance
  ) {
    return;
  }
  currentPreview = next;
  for (const listener of listeners()) {
    listener(next);
  }
}

function screenHostAtClientPoint(target: EventTarget | null, clientX: number, clientY: number): HTMLElement | undefined {
  if (target instanceof Element) {
    if (target.closest('button, a, input, select, textarea, label, .bp-chrome-frame-head, .bp-chrome-toolbar, .bp-chrome-selection, .bp-chrome-changes, .bp-chrome-agent-status')) {
      return undefined;
    }
    const direct = target.closest<HTMLElement>('.canonical-prototype-screen');
    if (direct) return direct;
  }
  for (const candidate of document.querySelectorAll<HTMLElement>('.canonical-prototype-screen')) {
    if (!mountedPrototypeSurface(candidate)) continue;
    const rect = candidate.getBoundingClientRect();
    if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
      return candidate;
    }
  }
  return undefined;
}

function resolvePreviewAtPointer(clientX: number, clientY: number, target: EventTarget | null): void {
  if (canvas.gesturing()) {
    setPreview(undefined);
    return;
  }
  const host = screenHostAtClientPoint(target, clientX, clientY);
  if (!host || !mountedPrototypeSurface(host)) {
    setPreview(undefined);
    return;
  }
  const regions = getCachedBoundaryRegions(host);
  if (regions.length === 0) {
    setPreview(undefined);
    return;
  }
  const rect = host.getBoundingClientRect();
  const scale = host.clientWidth > 0 && rect.width > 0 ? rect.width / host.clientWidth : 1;
  const x = (clientX - rect.left) / scale;
  const y = (clientY - rect.top) / scale;
  const hits = hitTestBoundaryRegions(regions, x, y);
  const top = hits[0];
  if (!top) {
    setPreview(undefined);
    return;
  }
  const badgeText = `${top.kind}:${top.localId}`;
  const displayLabel = boundaryDisplayName(project, top.kind, top.localId);
  setPreview({ host, region: top, displayLabel, badgeText });
}

function flushPendingPointer(): void {
  rafId = undefined;
  const point = pendingPointer;
  pendingPointer = undefined;
  if (!point) return;
  resolvePreviewAtPointer(point.clientX, point.clientY, point.target);
}

/** Enables responsive hover boundary preview (`kind:localId`) across canonical prototype screens. */
export function wireBoundaryPreview(): void {
  if (wired) return;
  wired = true;
  viewport.addEventListener('pointermove', event => {
    if (event.buttons !== 0 || canvas.gesturing()) {
      setPreview(undefined);
      return;
    }
    pendingPointer = { clientX: event.clientX, clientY: event.clientY, target: event.target };
    if (rafId === undefined) {
      rafId = window.requestAnimationFrame(flushPendingPointer);
    }
  });
  viewport.addEventListener('pointerleave', () => {
    pendingPointer = undefined;
    setPreview(undefined);
  });
  canvas.onViewChange(() => {
    if (canvas.gesturing()) {
      pendingPointer = undefined;
      setPreview(undefined);
    }
  });
}
