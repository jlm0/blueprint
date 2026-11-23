import { type BoundaryPreviewState, hoveredBoundaryPreview, onBoundaryPreviewChange } from './boundary-preview';
import { activeBoardId, boardState } from './canvas-state';
import { canvas, viewport, world } from './chrome';
import { el } from './dom';
import { mountedPrototypeSurface } from './frame-overlay';

export type OverlayKind = 'hover' | 'selection' | 'change' | 'finding' | 'agent';

export interface OverlayRing {
  readonly kind: OverlayKind;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly failed?: boolean;
  readonly label?: string;
}

let overlayStage: HTMLElement | undefined;
let hoverPill: HTMLElement | undefined;
let rafScheduled = false;
let suppressDomStrokes = false;
let lastRings: OverlayRing[] = [];
let wired = false;

/** Suppresses duplicate DOM ring strokes when WebGPU draws rings directly in the composite pass. */
export function setOverlayDomStrokeHidden(hidden: boolean): void {
  if (suppressDomStrokes === hidden) return;
  suppressDomStrokes = hidden;
  scheduleOverlaySync();
}

/** Returns the current frame's computed viewport-space overlay rings for GPU or DOM rendering. */
export function activeOverlayRings(): readonly OverlayRing[] {
  return lastRings;
}

/** Schedules a coalesced screen-space overlay refresh for the next animation frame. */
export function scheduleOverlaySync(): void {
  if (!overlayStage || rafScheduled) return;
  rafScheduled = true;
  window.requestAnimationFrame(() => {
    rafScheduled = false;
    syncOverlayStage();
  });
}

function projectHoverPreview(
  preview: BoundaryPreviewState,
  vpRect: DOMRect
): OverlayRing | undefined {
  if (!preview.host.isConnected || !mountedPrototypeSurface(preview.host)) return undefined;
  const hostRect = preview.host.getBoundingClientRect();
  const scale = preview.host.clientWidth > 0 && hostRect.width > 0 ? hostRect.width / preview.host.clientWidth : canvas.view.s;
  const width = (preview.region.extent.right - preview.region.extent.left) * scale;
  const height = (preview.region.extent.bottom - preview.region.extent.top) * scale;
  if (width < 1 || height < 1) return undefined;
  const left = hostRect.left - vpRect.left + preview.region.extent.left * scale;
  const top = hostRect.top - vpRect.top + preview.region.extent.top * scale;
  return {
    kind: 'hover',
    left,
    top,
    width,
    height,
    label: preview.badgeText
  };
}

function collectWorldBoxes(
  selector: string,
  kind: OverlayKind,
  vpRect: DOMRect,
  rings: OverlayRing[],
  isFailed?: (element: HTMLElement) => boolean
): void {
  for (const element of world.querySelectorAll<HTMLElement>(selector)) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    if (rect.right < vpRect.left || rect.left > vpRect.right || rect.bottom < vpRect.top || rect.top > vpRect.bottom) {
      continue;
    }
    rings.push({
      kind,
      left: rect.left - vpRect.left,
      top: rect.top - vpRect.top,
      width: rect.width,
      height: rect.height,
      ...(isFailed ? { failed: isFailed(element) } : {})
    });
  }
}

/** Synchronously recalculates and paints crisp zoom-invariant screen-space rings inside `#bp-overlay-stage`. */
export function syncOverlayStage(): void {
  if (!overlayStage || !viewport.isConnected || viewport.hidden || activeBoardId !== 'screens') {
    lastRings = [];
    overlayStage?.replaceChildren();
    return;
  }

  const vpRect = viewport.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) {
    lastRings = [];
    overlayStage.replaceChildren();
    return;
  }

  const rings: OverlayRing[] = [];
  const root = boardState.get('screens')?.root;
  if (root && !root.hidden) {
    collectWorldBoxes('.bp-chrome-finding-box', 'finding', vpRect, rings);
    collectWorldBoxes('.bp-chrome-change-box, .frame.bp-chrome-changed', 'change', vpRect, rings);
    collectWorldBoxes('.bp-chrome-agent-frame-focus-box, [data-boundary-id].bp-chrome-agent-focus', 'agent', vpRect, rings, box => (
      box.classList.contains('bp-chrome-agent-focus-failed')
      || Boolean(box.closest('.bp-chrome-agent-focus-failed'))
    ));
    collectWorldBoxes('.bp-chrome-selection-box, .frame[data-boundary-id].bp-chrome-selected', 'selection', vpRect, rings);
  }

  const hover = hoveredBoundaryPreview();
  const hoverRing = hover ? projectHoverPreview(hover, vpRect) : undefined;
  if (hoverRing) {
    rings.push(hoverRing);
  }
  lastRings = rings;

  const nodes: HTMLElement[] = [];
  if (!suppressDomStrokes) {
    for (const ring of rings) {
      const box = el('div', 'bp-chrome-overlay-box');
      box.dataset.overlayKind = ring.kind;
      if (ring.failed) box.dataset.overlayFailed = 'true';
      box.style.left = `${Math.round(ring.left)}px`;
      box.style.top = `${Math.round(ring.top)}px`;
      box.style.width = `${Math.max(2, Math.round(ring.width))}px`;
      box.style.height = `${Math.max(2, Math.round(ring.height))}px`;
      nodes.push(box);
    }
  }

  if (hoverRing?.label) {
    hoverPill ??= el('div', 'bp-chrome-hover-pill');
    hoverPill.textContent = hoverRing.label;
    const clampedLeft = Math.max(8, Math.min(vpRect.width - 220, Math.round(hoverRing.left)));
    const preferredTop = hoverRing.top >= 30 ? Math.round(hoverRing.top - 24) : Math.round(hoverRing.top + hoverRing.height + 6);
    const clampedTop = Math.max(8, Math.min(vpRect.height - 28, preferredTop));
    hoverPill.style.left = `${clampedLeft}px`;
    hoverPill.style.top = `${clampedTop}px`;
    nodes.push(hoverPill);
  }

  overlayStage.replaceChildren(...nodes);
}

/** Creates and mounts `#bp-overlay-stage` inside `#viewport`, kept synced on view changes and world mutations. */
export function wireOverlayStage(): HTMLElement {
  if (!overlayStage) {
    overlayStage = el('div', 'bp-chrome-overlay-stage');
    overlayStage.id = 'bp-overlay-stage';
    overlayStage.setAttribute('aria-hidden', 'true');
    viewport.append(overlayStage);
  }
  if (!wired) {
    wired = true;
    canvas.onViewChange(() => scheduleOverlaySync());
    onBoundaryPreviewChange(() => syncOverlayStage());
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => scheduleOverlaySync()).observe(viewport);
    }
    if (typeof MutationObserver === 'function') {
      new MutationObserver(() => scheduleOverlaySync()).observe(world, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'hidden', 'data-selection-boundary-id', 'data-focus-boundary-ids', 'data-change-boundary-ids', 'data-finding-boundary-ids']
      });
    }
  }
  return overlayStage;
}
