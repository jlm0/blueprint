import { type CanvasController, createCanvasController } from './canvas-controller';
import { el } from './dom';
import { GpuCanvasBackend } from './gpu/backend';

interface FrameHeaderEntry {
  readonly slot: HTMLElement;
  readonly head: HTMLElement | null;
  readonly logicalWidth: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldWidth: number;
  readonly worldHeight: number;
  density?: 'hidden' | 'compact' | 'full';
  culled?: boolean;
  appliedScaleText?: string;
}

const HEAD_TARGET_SCREEN_SCALE = 0.8;
const HEAD_MIN_WORLD_SCALE = 0.05;
const HEAD_MAX_WORLD_SCALE = 2.4;

/** Computes the world-space counter-scale and density tier for a screen frame header at canvas zoom `scale`. */
export function computeFrameHeadMetrics(
  scale: number,
  logicalWidth: number
): { headScale: number; density: 'hidden' | 'compact' | 'full' } {
  const headScale = Math.round(
    Math.min(HEAD_MAX_WORLD_SCALE, Math.max(HEAD_MIN_WORLD_SCALE, HEAD_TARGET_SCREEN_SCALE / Math.max(0.01, scale))) * 10000
  ) / 10000;
  const projected = logicalWidth * scale;
  const density: 'hidden' | 'compact' | 'full' = projected < 44 ? 'hidden' : projected < 190 ? 'compact' : 'full';
  return { headScale, density };
}

const SUBNAV_STORAGE_KEY = 'blueprint.subnav';

let shell: HTMLElement;
let subnav: HTMLElement;
let subnavToggle: HTMLButtonElement;
let narrowViewport: MediaQueryList;
let cachedHeaders: FrameHeaderEntry[] | undefined;
let cachedWorldLabels: HTMLElement[] | undefined;
let cachedHeaderScaleText: string | undefined;

/** Invalidates cached frame headers and world labels when board DOM changes. */
export function invalidateFrameHeaderCache(): void {
  cachedHeaders = undefined;
  cachedWorldLabels = undefined;
  cachedHeaderScaleText = undefined;
}

export let projectMark: HTMLElement;
export let switcher: HTMLElement;
export let projectName: HTMLElement;
export let sectionTitle: HTMLElement;
export let itemNav: HTMLElement;
export let explorationNavigator: HTMLElement;
export let explorationTitle: HTMLElement;
export let viewport: HTMLElement;
export let world: HTMLElement;
export let documentView: HTMLElement;
export let stage: HTMLElement;
export let canvas: CanvasController;
export let gpuBackend: GpuCanvasBackend | undefined;

export function createChrome(app: HTMLElement, exitFocusedReview: () => void): void {
  shell = el('div');
  shell.id = 'app-shell';
  shell.className = 'bp-chrome-shell';

  const rail = el('aside', 'bp-chrome-rail');
  projectMark = el('span', 'bp-chrome-project-mark');
  projectMark.setAttribute('aria-hidden', 'true');
  switcher = el('nav', 'board-switcher bp-chrome-board-switcher');
  switcher.setAttribute('aria-label', 'Blueprint sections');
  subnavToggle = el('button', 'bp-chrome-subnav-toggle') as HTMLButtonElement;
  subnavToggle.type = 'button';
  subnavToggle.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>';
  subnavToggle.addEventListener('click', () => setSubnavCollapsed(shell.dataset.subnav !== 'collapsed'));
  rail.append(projectMark, switcher, subnavToggle);

  subnav = el('aside', 'bp-chrome-subnav');
  const subnavHead = el('header', 'bp-chrome-subnav-head');
  projectName = el('span', 'bp-chrome-project-name');
  sectionTitle = el('h2', 'bp-chrome-section-title');
  subnavHead.append(projectName, sectionTitle);
  itemNav = el('nav', 'bp-chrome-item-nav');
  itemNav.setAttribute('aria-label', 'Section items');

  subnav.append(subnavHead, itemNav);
  narrowViewport = window.matchMedia('(max-width: 700px)');
  setSubnavCollapsed(narrowViewport.matches || readStoredSubnavCollapsed(), false);

  explorationNavigator = el('nav', 'bp-chrome-exploration-nav');
  explorationNavigator.setAttribute('aria-label', 'Exploration navigation');
  explorationNavigator.hidden = true;
  const explorationBackButton = el('button', 'bp-chrome-exploration-back', '← Screens') as HTMLButtonElement;
  explorationBackButton.type = 'button';
  explorationBackButton.addEventListener('click', exitFocusedReview);
  explorationTitle = el('span', 'bp-chrome-exploration-title');
  explorationNavigator.append(explorationBackButton, explorationTitle);

  viewport = el('main');
  viewport.id = 'viewport';
  viewport.className = 'bp-chrome-viewport';
  viewport.setAttribute('aria-label', 'Blueprint canvas');

  world = el('div');
  world.id = 'world';
  viewport.append(world);

  documentView = el('main', 'bp-chrome-document');
  documentView.id = 'document';
  documentView.setAttribute('aria-label', 'Blueprint pages');
  documentView.hidden = true;

  stage = el('div', 'bp-chrome-stage');
  stage.append(explorationNavigator, viewport, documentView);
  shell.append(rail, subnav, stage);
  app.append(shell);

  canvas = createCanvasController({
    viewport,
    world,
    minScale: 0.08,
    fallbackWidth: 320,
    fallbackHeight: 260
  });
  gpuBackend = new GpuCanvasBackend(viewport, canvas);
  void gpuBackend.init();

  const rebuildHeaderCache = (): void => {
    const headers: FrameHeaderEntry[] = [];
    for (const slot of world.querySelectorAll<HTMLElement>('.frame-slot')) {
      const frameEl = slot.querySelector<HTMLElement>(':scope > .frame');
      const head = slot.querySelector<HTMLElement>(':scope > .bp-chrome-frame-head');
      const rawWidth = frameEl ? parseFloat(frameEl.style.getPropertyValue('--frame-width')) : 0;
      const rawHeight = frameEl ? parseFloat(frameEl.style.getPropertyValue('--frame-height')) : 0;
      const logicalWidth = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 393;
      const isDesktop = frameEl?.dataset.frameType === 'desktop';
      const worldX = parseFloat(slot.style.left || '0') || 0;
      const worldY = parseFloat(slot.style.top || '0') || 0;
      const worldWidth = logicalWidth + (isDesktop ? 0 : 22);
      const worldHeight = (Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 852) + (isDesktop ? 48 : 22);
      headers.push({ slot, head, logicalWidth, worldX, worldY, worldWidth, worldHeight });
    }
    cachedHeaders = headers;
    cachedWorldLabels = [...world.querySelectorAll<HTMLElement>('.bp-chrome-world-label')];
    cachedHeaderScaleText = undefined;
  };

  const syncFrameHeaders = (view: { readonly x: number; readonly y: number; readonly s: number }): void => {
    if (!cachedHeaders || cachedHeaders.some(entry => !entry.slot.isConnected)) {
      rebuildHeaderCache();
    }
    const scale = view.s;
    const gpuActive = gpuBackend?.mode === 'webgpu';
    const vpSize = gpuActive ? canvas.viewportSize() : null;
    const margin = 400;
    const { headScale } = computeFrameHeadMetrics(scale, 1000);
    const nextScaleText = Math.abs(headScale - 1) > 0.0005 ? String(headScale) : '';
    if (nextScaleText !== cachedHeaderScaleText) {
      cachedHeaderScaleText = nextScaleText;
      for (const label of cachedWorldLabels ?? []) {
        label.style.scale = nextScaleText;
      }
    }
    for (const entry of cachedHeaders ?? []) {
      if (vpSize) {
        const sx = entry.worldX * scale + view.x;
        const sy = entry.worldY * scale + view.y;
        const sw = entry.worldWidth * scale;
        const sh = entry.worldHeight * scale;
        const culled = sx + sw < -margin || sy + sh < -margin || sx > vpSize.width + margin || sy > vpSize.height + margin;
        if (entry.culled !== culled) {
          entry.culled = culled;
          if (culled) entry.slot.dataset.gpuCulled = 'true';
          else delete entry.slot.dataset.gpuCulled;
        }
        if (culled) continue;
      } else if (entry.culled) {
        entry.culled = false;
        delete entry.slot.dataset.gpuCulled;
      }
      const { density } = computeFrameHeadMetrics(scale, entry.logicalWidth);
      if (entry.density !== density) {
        entry.density = density;
        entry.slot.dataset.headDensity = density;
        if (entry.head) entry.head.dataset.headDensity = density;
      }
      if (entry.head && density !== 'hidden' && entry.appliedScaleText !== nextScaleText) {
        entry.head.style.scale = nextScaleText;
        entry.appliedScaleText = nextScaleText;
      }
    }
  };

  canvas.onViewChange(view => syncFrameHeaders(view));
  canvas.onViewSettled(view => syncFrameHeaders(view));
  gpuBackend.onModeChange(() => syncFrameHeaders(canvas.view));
  window.addEventListener('resize', () => syncFrameHeaders(canvas.view));
}

function setSubnavCollapsed(collapsed: boolean, remember = !narrowViewport.matches): void {
  shell.dataset.subnav = collapsed ? 'collapsed' : 'open';
  subnav.inert = collapsed;
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  subnavToggle.title = label;
  subnavToggle.setAttribute('aria-label', label);
  subnavToggle.setAttribute('aria-expanded', String(!collapsed));
  if (!remember) return;
  try {
    localStorage.setItem(SUBNAV_STORAGE_KEY, collapsed ? 'collapsed' : 'open');
  } catch {
    // Storage can be unavailable in private or sandboxed contexts; the toggle still works for this page.
  }
}

export function closeOverlaySubnav(): void {
  if (narrowViewport.matches) setSubnavCollapsed(true);
}

function readStoredSubnavCollapsed(): boolean {
  try {
    return localStorage.getItem(SUBNAV_STORAGE_KEY) === 'collapsed';
  } catch {
    return false;
  }
}
