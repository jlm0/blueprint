import { screenRoutePath } from '../core/screen-naming';
import type { CanvasProjectBundle } from '../core/types';
import { canvasControlsBar } from './boards';
import { type CanvasView } from './canvas-controller';
import { activeBoardId, boardState, focusedReviewIsRequested, project } from './canvas-state';
import { canvas, viewport, world } from './chrome';
import { el } from './dom';
import { slotScreenFrame } from './frame-host';
import { mountedPrototypeSurface } from './frame-overlay';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface WorldRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface CachedFlowEdge {
  readonly sourceScreenId: string;
  readonly targetId: string;
  readonly fromWorld: WorldRect;
  readonly toWorld: WorldRect;
  readonly path: SVGPathElement;
}

let flowsActive = false;
let flowsButton: HTMLButtonElement | undefined;
let flowSvg: SVGSVGElement | undefined;
let flowPathsGroup: SVGGElement | undefined;
let flowObserver: MutationObserver | undefined;
let cachedEdges: CachedFlowEdge[] = [];
let edgesDirty = true;
let edgeCacheRoot: HTMLElement | undefined;
let edgeCacheProject: CanvasProjectBundle | undefined;
let rafScheduled = false;
let wired = false;

/** Returns whether screen-to-screen flow connectors are currently enabled. */
export function flowConnectorsEnabled(): boolean {
  return flowsActive;
}

function observeWorldMutations(): void {
  if (typeof MutationObserver !== 'function') return;
  flowObserver ??= new MutationObserver(() => {
    edgesDirty = true;
    scheduleFlowSync();
  });
  flowObserver.observe(world, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-blueprint-mounted'] });
}

/** Toggles screen-to-screen navigation flow connectors (`Shift+F`). */
export function toggleFlowConnectors(force?: boolean): void {
  const next = force ?? !flowsActive;
  if (flowsActive === next) return;
  flowsActive = next;
  if (flowsButton) flowsButton.setAttribute('aria-pressed', String(flowsActive));
  if (!flowsActive) {
    flowObserver?.disconnect();
    cachedEdges = [];
    edgesDirty = true;
    edgeCacheRoot = undefined;
    edgeCacheProject = undefined;
    if (flowPathsGroup) flowPathsGroup.replaceChildren();
    if (flowSvg) flowSvg.style.display = 'none';
    return;
  }
  edgesDirty = true;
  observeWorldMutations();
  if (flowSvg) flowSvg.style.display = '';
  renderFlowConnectors();
}

function scheduleFlowSync(): void {
  if (!flowsActive || rafScheduled) return;
  rafScheduled = true;
  requestAnimationFrame(() => {
    rafScheduled = false;
    if (flowsActive) renderFlowConnectors();
  });
}

function normalizeRouteTarget(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('mailto:')) {
    return undefined;
  }
  const pathOnly = trimmed.split(/[?#]/, 1)[0] ?? '';
  if (!pathOnly) return undefined;
  if (pathOnly.length > 1 && pathOnly.endsWith('/')) return pathOnly.slice(0, -1);
  return pathOnly;
}

function collectFrameHrefs(slot: HTMLElement): string[] {
  const frame = slotScreenFrame(slot);
  if (!frame) return [];
  const host = frame.host;
  const shadow = mountedPrototypeSurface(host);
  const hrefs: string[] = [];
  if (shadow) {
    for (const node of shadow.querySelectorAll<HTMLElement>('[data-blueprint-href], a[href]')) {
      const value = node.getAttribute('data-blueprint-href') ?? node.getAttribute('href');
      if (value) hrefs.push(value);
    }
    return hrefs;
  }
  const raw = project.prototypeSourceContents[frame.source.screen.prototype.source] ?? '';
  const pattern = /\b(?:data-blueprint-href|href)="([^"]+)"/g;
  for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
    if (match[1]) hrefs.push(match[1]);
  }
  return hrefs;
}

function slotWorldRect(slot: HTMLElement, frameEl: HTMLElement): WorldRect | undefined {
  const width = frameEl.offsetWidth || parseFloat(frameEl.style.getPropertyValue('--frame-width') || '0');
  const height = frameEl.offsetHeight || parseFloat(frameEl.style.getPropertyValue('--frame-height') || '0');
  if (width <= 0 || height <= 0) return undefined;
  return {
    x: parseFloat(slot.style.left || '0') + frameEl.offsetLeft,
    y: parseFloat(slot.style.top || '0') + frameEl.offsetTop,
    width,
    height
  };
}

function projectWorldRect(rect: WorldRect, view: Readonly<CanvasView>): ViewportRect {
  const left = view.x + rect.x * view.s;
  const top = view.y + rect.y * view.s;
  return {
    left,
    top,
    right: left + rect.width * view.s,
    bottom: top + rect.height * view.s
  };
}

function anchorPair(from: ViewportRect, to: ViewportRect): { x1: number; y1: number; x2: number; y2: number; cx1: number; cy1: number; cx2: number; cy2: number } {
  const fromCx = (from.left + from.right) / 2;
  const fromCy = (from.top + from.bottom) / 2;
  const toCx = (to.left + to.right) / 2;
  const toCy = (to.top + to.bottom) / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;

  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;
  let horizontal = Math.abs(dx) >= Math.abs(dy);

  if (horizontal) {
    const right = dx >= 0;
    x1 = right ? from.right : from.left;
    y1 = fromCy;
    x2 = right ? to.left : to.right;
    y2 = toCy;
  } else {
    const down = dy >= 0;
    x1 = fromCx;
    y1 = down ? from.bottom : from.top;
    x2 = toCx;
    y2 = down ? to.top : to.bottom;
    horizontal = false;
  }

  const dist = Math.hypot(x2 - x1, y2 - y1);
  const offset = Math.max(36, Math.min(180, dist * 0.35));
  if (horizontal) {
    const sign = dx >= 0 ? 1 : -1;
    const arch = Math.abs(y2 - y1) < 24 ? -28 : 0;
    return { x1, y1, x2, y2, cx1: x1 + offset * sign, cy1: y1 + arch, cx2: x2 - offset * sign, cy2: y2 + arch };
  }
  const sign = dy >= 0 ? 1 : -1;
  const arch = Math.abs(x2 - x1) < 24 ? 28 : 0;
  return { x1, y1, x2, y2, cx1: x1 + arch, cy1: y1 + offset * sign, cx2: x2 + arch, cy2: y2 - offset * sign };
}

function rebuildFlowEdgeCache(root: HTMLElement, group: SVGGElement): void {
  const screenById = new Map(project.screens.screens.map(screen => [screen.id, screen] as const));
  const slots = [...root.querySelectorAll<HTMLElement>('.frame-slot')];
  const slotsByRoute = new Map<string, HTMLElement[]>();
  const slotByScreenId = new Map<string, HTMLElement>();
  const worldRectBySlot = new Map<HTMLElement, WorldRect>();
  const screenIdBySlot = new Map<HTMLElement, string>();

  for (const slot of slots) {
    const frameEl = slot.querySelector<HTMLElement>('.frame');
    const screenId = frameEl?.dataset.screenId;
    if (!frameEl || !screenId) continue;
    const rect = slotWorldRect(slot, frameEl);
    if (!rect) continue;
    worldRectBySlot.set(slot, rect);
    screenIdBySlot.set(slot, screenId);
    slotByScreenId.set(screenId, slotByScreenId.get(screenId) ?? slot);
    const screen = screenById.get(screenId);
    if (!screen) continue;
    const route = normalizeRouteTarget(screenRoutePath(screen));
    if (route) {
      const existing = slotsByRoute.get(route);
      if (existing) existing.push(slot);
      else slotsByRoute.set(route, [slot]);
    }
  }

  const seenEdges = new Set<string>();
  const edges: CachedFlowEdge[] = [];
  const pathNodes: SVGPathElement[] = [];

  for (const sourceSlot of slots) {
    const sourceScreenId = screenIdBySlot.get(sourceSlot);
    const fromWorld = worldRectBySlot.get(sourceSlot);
    if (!sourceScreenId || !fromWorld) continue;

    for (const rawHref of collectFrameHrefs(sourceSlot)) {
      const targetScreenId = rawHref.startsWith('#screen:') ? rawHref.slice('#screen:'.length) : undefined;
      const route = normalizeRouteTarget(rawHref);
      const targets = targetScreenId
        ? (slotByScreenId.has(targetScreenId) ? [slotByScreenId.get(targetScreenId)!] : [])
        : (route ? (slotsByRoute.get(route) ?? []) : []);

      for (const targetSlot of targets) {
        const targetId = screenIdBySlot.get(targetSlot);
        const toWorld = worldRectBySlot.get(targetSlot);
        if (!targetId || !toWorld || targetId === sourceScreenId) continue;
        const edgeKey = `${sourceScreenId}->${targetId}`;
        if (seenEdges.has(edgeKey)) continue;
        seenEdges.add(edgeKey);

        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('class', 'bp-chrome-flow-path');
        path.dataset.flowFrom = sourceScreenId;
        path.dataset.flowTo = targetId;
        path.setAttribute('marker-end', 'url(#bp-flow-arrow)');
        edges.push({ sourceScreenId, targetId, fromWorld, toWorld, path });
        pathNodes.push(path);
      }
    }
  }

  group.replaceChildren(...pathNodes);
  cachedEdges = edges;
  edgesDirty = false;
  edgeCacheRoot = root;
  edgeCacheProject = project;
}

/** Computes and renders camera-tracked Bezier arrows between linked screens on `#viewport`. */
export function renderFlowConnectors(): void {
  if (!flowsActive || !flowPathsGroup || !flowSvg || viewport.hidden || activeBoardId !== 'screens' || focusedReviewIsRequested()) {
    cachedEdges = [];
    edgesDirty = true;
    flowPathsGroup?.replaceChildren();
    return;
  }
  const root = boardState.get('screens')?.root;
  if (!root || root.hidden) {
    cachedEdges = [];
    edgesDirty = true;
    flowPathsGroup.replaceChildren();
    return;
  }

  const vpSize = canvas.viewportSize();
  if (vpSize.width <= 0 || vpSize.height <= 0) {
    cachedEdges = [];
    edgesDirty = true;
    flowPathsGroup.replaceChildren();
    return;
  }

  if (edgesDirty || edgeCacheRoot !== root || edgeCacheProject !== project) {
    rebuildFlowEdgeCache(root, flowPathsGroup);
  }

  const view = canvas.view;
  for (const edge of cachedEdges) {
    const fromRect = projectWorldRect(edge.fromWorld, view);
    const toRect = projectWorldRect(edge.toWorld, view);
    const { x1, y1, x2, y2, cx1, cy1, cx2, cy2 } = anchorPair(fromRect, toRect);
    edge.path.setAttribute('d', `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`);
  }
}

/** Wires the flow toggle control, `Shift+F` shortcut, and SVG overlay inside `#viewport`. */
export function wireFlowConnectors(): void {
  if (wired) return;
  wired = true;

  flowsButton = el('button', 'bp-chrome-flows-toggle bp-chrome-canvas-control-btn', 'Flows') as HTMLButtonElement;
  flowsButton.type = 'button';
  flowsButton.title = 'Toggle screen flow connectors (Shift+F)';
  flowsButton.setAttribute('aria-pressed', 'false');
  flowsButton.addEventListener('click', () => toggleFlowConnectors());
  const controls = canvasControlsBar();
  const fitBtn = controls.querySelector('.bp-chrome-fit');
  if (fitBtn) fitBtn.before(flowsButton);
  else controls.append(flowsButton);

  flowSvg = document.createElementNS(SVG_NS, 'svg');
  flowSvg.setAttribute('class', 'bp-chrome-flow-layer');
  flowSvg.setAttribute('aria-hidden', 'true');
  flowSvg.style.display = 'none';
  const defs = document.createElementNS(SVG_NS, 'defs');
  const marker = document.createElementNS(SVG_NS, 'marker');
  marker.setAttribute('id', 'bp-flow-arrow');
  marker.setAttribute('viewBox', '0 0 10 10');
  marker.setAttribute('refX', '8');
  marker.setAttribute('refY', '5');
  marker.setAttribute('markerWidth', '6');
  marker.setAttribute('markerHeight', '6');
  marker.setAttribute('orient', 'auto-start-reverse');
  const arrowPath = document.createElementNS(SVG_NS, 'path');
  arrowPath.setAttribute('d', 'M 0 1 L 8 5 L 0 9 z');
  arrowPath.setAttribute('class', 'bp-chrome-flow-arrow');
  marker.append(arrowPath);
  defs.append(marker);
  flowPathsGroup = document.createElementNS(SVG_NS, 'g');
  flowSvg.append(defs, flowPathsGroup);
  viewport.append(flowSvg);

  canvas.onViewChange(() => scheduleFlowSync());
  window.addEventListener('resize', () => scheduleFlowSync());
  window.addEventListener('keydown', event => {
    if (viewport.hidden || activeBoardId !== 'screens' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable]')) return;
    if (event.shiftKey && event.code === 'KeyF') {
      event.preventDefault();
      toggleFlowConnectors();
    }
  });
}
