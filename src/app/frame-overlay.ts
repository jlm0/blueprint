import {
  type BoundaryRegion,
  extractBoundaryRegions,
  measureBoundaryExtents
} from './boundary-extent';
import { el } from './dom';

/** A request that never ends must not hold the marks of each later frame. */
const TWIN_LOAD_TIMEOUT_MS = 10_000;

type BoundaryMeasureHook = (host: HTMLElement, measure: () => BoundaryRegion[]) => BoundaryRegion[];

let regionCacheByHost: WeakMap<HTMLElement, BoundaryRegion[]> | undefined;
let surfaceMapByHost: WeakMap<HTMLElement, ShadowRoot> | undefined;
let boundaryMeasureHook: BoundaryMeasureHook | undefined;

/** Registers an optional wrapper around synchronous Shadow DOM boundary measurement (e.g., to unpark hidden GPU pages lazily). */
export function setBoundaryMeasureHook(hook: BoundaryMeasureHook | undefined): void {
  boundaryMeasureHook = hook;
}

function getRegionCache(): WeakMap<HTMLElement, BoundaryRegion[]> {
  regionCacheByHost ??= new WeakMap();
  return regionCacheByHost;
}

function getSurfaceMap(): WeakMap<HTMLElement, ShadowRoot> {
  surfaceMapByHost ??= new WeakMap();
  return surfaceMapByHost;
}

/** Registers or clears a mounted ShadowRoot for a `.canonical-prototype-screen` host. */
export function registerMountedSurface(host: HTMLElement, shadow: ShadowRoot | undefined): void {
  if (shadow) {
    getSurfaceMap().set(host, shadow);
  } else {
    getSurfaceMap().delete(host);
  }
  invalidateBoundaryRegions(host);
}

/** Returns the live ShadowRoot belonging to a `.canonical-prototype-screen` host. */
export function mountedPrototypeSurface(host: HTMLElement): ShadowRoot | undefined {
  return getSurfaceMap().get(host)
    ?? host.querySelector<HTMLElement>(':scope > .canonical-prototype-surface')?.shadowRoot
    ?? undefined;
}

/** Clears cached boundary regions for a screen host when it unmounts or re-renders. */
export function invalidateBoundaryRegions(host: HTMLElement): void {
  getRegionCache().delete(host);
}

/** Returns cached `BoundaryRegion[]` for a screen host, extracting synchronously from its ShadowRoot if uncached. */
export function getCachedBoundaryRegions(host: HTMLElement): readonly BoundaryRegion[] {
  const cache = getRegionCache();
  const cached = cache.get(host);
  if (cached) return cached;
  const shadow = mountedPrototypeSurface(host);
  if (!shadow) return [];
  const measure = (): BoundaryRegion[] => {
    const root = shadow.querySelector<HTMLElement>('.bp-shadow-root');
    if (root && root.getBoundingClientRect().width <= 0) {
      return [];
    }
    return extractBoundaryRegions(shadow);
  };
  const regions = boundaryMeasureHook ? boundaryMeasureHook(host, measure) : measure();
  if (regions.length > 0) {
    cache.set(host, regions);
  }
  return regions;
}

/** Stores pre-computed boundary regions directly before parking a live GPU macro-page. */
export function setCachedBoundaryRegions(host: HTMLElement, regions: BoundaryRegion[]): void {
  getRegionCache().set(host, regions);
}

interface FrameOverlay {
  layerClass: string;
  boxClass: string;
  datasetKey: string;
  generation: number;
  targets: Map<HTMLElement, ReadonlySet<string>>;
  drawn: WeakMap<HTMLElement, number>;
  decorate?: (layer: HTMLElement) => void;
}

export function createFrameOverlay(layerClass: string, boxClass: string, datasetKey: string, decorate?: (layer: HTMLElement) => void): FrameOverlay {
  return { layerClass, boxClass, datasetKey, generation: 0, targets: new Map(), drawn: new WeakMap(), decorate };
}

export function resetFrameOverlay(overlay: FrameOverlay): void {
  overlay.generation += 1;
  overlay.targets.clear();
  for (const layer of document.querySelectorAll(`.${overlay.layerClass}`)) layer.remove();
}

export function showFrameOverlay(overlay: FrameOverlay, host: HTMLElement, boundaryIds: ReadonlySet<string>): void {
  overlay.targets.set(host, boundaryIds);
  drawFrameOverlay(overlay, host);
}

// Frames off screen are not mounted, so each overlay draws synchronously on mount from the targets of its last render.
export function drawFrameOverlay(overlay: FrameOverlay, host: HTMLElement): void {
  const boundaryIds = overlay.targets.get(host);
  const surface = mountedPrototypeSurface(host);
  if (!boundaryIds || !surface || overlay.drawn.get(host) === overlay.generation) return;
  overlay.drawn.set(host, overlay.generation);
  const cached = getCachedBoundaryRegions(host);
  const extents = cached.length > 0
    ? cached.filter(region => boundaryIds.has(region.boundaryId)).map(region => region.extent)
    : measureBoundaryExtents(surface, boundaryIds);
  if (!host.isConnected) return;
  host.querySelector(`:scope > .${overlay.layerClass}`)?.remove();
  const layer = el('div', overlay.layerClass);
  layer.setAttribute('aria-hidden', 'true');
  layer.dataset[overlay.datasetKey] = [...boundaryIds].join(' ');
  overlay.decorate?.(layer);
  for (const extent of extents) {
    const box = el('div', overlay.boxClass);
    box.style.left = `${extent.left}px`;
    box.style.top = `${extent.top}px`;
    box.style.width = `${extent.right - extent.left}px`;
    box.style.height = `${extent.bottom - extent.top}px`;
    layer.append(box);
  }
  host.append(layer);
}

/**
 * The visible frame keeps its empty-permission sandbox, so boundary geometry is
 * read from a short-lived same-origin twin rendering the same no-script document.
 */
export function readPrototypeTwin<T>(
  html: string,
  width: number,
  height: number,
  read: (twinDocument: Document) => T | Promise<T>,
  fallback: T
): Promise<T> {
  if (width <= 0 || height <= 0) return Promise.resolve(fallback);
  return new Promise(resolve => {
    const twin = document.createElement('iframe');
    twin.style.cssText = `position:fixed;left:-${width + 100}px;top:0;width:${width}px;height:${height}px;border:0;pointer-events:none;`;
    twin.tabIndex = -1;
    twin.setAttribute('aria-hidden', 'true');
    twin.setAttribute('sandbox', 'allow-same-origin');
    const settle = (result: T): void => {
      window.clearTimeout(timer);
      twin.remove();
      resolve(result);
    };
    const timer = window.setTimeout(() => settle(fallback), TWIN_LOAD_TIMEOUT_MS);
    twin.addEventListener('load', () => {
      const twinDocument = twin.contentDocument;
      const measured = twinDocument
        ? twinDocument.fonts.ready.then(() => {
          window.clearTimeout(timer);
          return read(twinDocument);
        })
        : Promise.resolve(fallback);
      void measured.catch(() => fallback).then(settle);
    }, { once: true });
    twin.srcdoc = html;
    document.body.append(twin);
  });
}
