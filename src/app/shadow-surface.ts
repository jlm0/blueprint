import type { CompiledPrototypeShadow } from '../prototype/compiler';
import { registerShadowFontFaces } from './surround';

export const SHADOW_HOST_RESET_CSS =
  ':host{display:block;contain:layout style;overflow:hidden;pointer-events:none;user-select:none;}' +
  ':where(.bp-shadow-root){position:relative;width:100%;min-height:100%;contain:layout;}' +
  ':where(.bp-shadow-body){margin:0;width:100%;min-height:100%;}';

export interface PrototypeShadowSurfaceOptions {
  readonly className: string;
  readonly title: string;
  readonly width?: number;
  readonly height?: number;
}

export interface PrototypeShadowSurface {
  readonly host: HTMLElement;
  readonly shadow: ShadowRoot;
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  compiled: CompiledPrototypeShadow;
  ready: Promise<void>;
}

let readyByHost: WeakMap<HTMLElement, Promise<void>> | undefined;
let surfaceByHost: WeakMap<HTMLElement, PrototypeShadowSurface> | undefined;

function getReadyMap(): WeakMap<HTMLElement, Promise<void>> {
  readyByHost ??= new WeakMap();
  return readyByHost;
}

function getSurfaceMap(): WeakMap<HTMLElement, PrototypeShadowSurface> {
  surfaceByHost ??= new WeakMap();
  return surfaceByHost;
}

/** Creates an isolated open Shadow DOM host containing compiled prototype markup and scoped CSS. */
export function createPrototypeShadowSurface(
  compiled: CompiledPrototypeShadow,
  options: PrototypeShadowSurfaceOptions
): PrototypeShadowSurface {
  const host = document.createElement('div');
  host.className = options.className;
  host.setAttribute('role', 'img');
  host.setAttribute('aria-label', options.title);
  if (options.width !== undefined) host.style.width = `${options.width}px`;
  if (options.height !== undefined) host.style.height = `${options.height}px`;

  const shadow = host.attachShadow({ mode: 'open' });
  const resetStyle = document.createElement('style');
  resetStyle.setAttribute('data-blueprint-shadow-reset', '');
  resetStyle.textContent = SHADOW_HOST_RESET_CSS;

  const appStyle = document.createElement('style');
  appStyle.setAttribute('data-blueprint-app-styles', '');

  const tokenStyle = document.createElement('style');
  tokenStyle.setAttribute('data-blueprint-token-overrides', '');

  const root = document.createElement('div');
  root.className = 'bp-shadow-root';
  const body = document.createElement('div');
  body.className = 'bp-shadow-body';
  root.append(body);
  shadow.append(resetStyle, appStyle, tokenStyle, root);

  const surface: PrototypeShadowSurface = {
    host,
    shadow,
    root,
    body,
    compiled,
    ready: Promise.resolve()
  };
  applyShadowSurfaceContent(surface, compiled);
  getSurfaceMap().set(host, surface);
  return surface;
}

/** Updates an existing Shadow DOM prototype surface in place without tearing down its host element. */
export function applyShadowSurfaceContent(surface: PrototypeShadowSurface, compiled: CompiledPrototypeShadow): Promise<void> {
  surface.compiled = compiled;
  surface.host.dataset.blueprintTarget = compiled.targetBoundaryId;
  surface.host.dataset.prototypeTargetBoundary = compiled.targetBoundaryId;
  surface.host.dataset.blueprintState = compiled.state;
  surface.host.dataset.blueprintReady = 'false';
  surface.root.dataset.blueprintState = compiled.state;

  registerShadowFontFaces(compiled.fontFaces);

  const appStyle = surface.shadow.querySelector<HTMLStyleElement>('style[data-blueprint-app-styles]');
  const tokenStyle = surface.shadow.querySelector<HTMLStyleElement>('style[data-blueprint-token-overrides]');
  if (appStyle) appStyle.textContent = compiled.css;
  if (tokenStyle) tokenStyle.textContent = compiled.tokenCss;
  surface.body.innerHTML = compiled.bodyHtml;

  const ready = waitForShadowSurfaceReady(surface.shadow).then(() => {
    surface.host.dataset.blueprintReady = 'true';
  });
  surface.ready = ready;
  getReadyMap().set(surface.host, ready);
  return ready;
}

/** Returns the cached `PrototypeShadowSurface` for a `.canonical-prototype-surface` or specimen host. */
export function prototypeShadowSurfaceForHost(host: HTMLElement): PrototypeShadowSurface | undefined {
  return getSurfaceMap().get(host);
}

/** Awaits images, fonts, and the next animation frame for a mounted Shadow DOM prototype surface. */
export async function waitForShadowSurfaceReady(shadow: ShadowRoot): Promise<void> {
  const ready = shadow.host instanceof HTMLElement ? getReadyMap().get(shadow.host) : undefined;
  if (ready && shadow.host instanceof HTMLElement && shadow.host.dataset.blueprintReady === 'true') {
    return;
  }
  const images = Array.from(shadow.querySelectorAll<HTMLImageElement>('img'));
  if (images.length > 0) {
    await Promise.race([
      Promise.all(
        images.map(img => (
          img.complete
            ? Promise.resolve()
            : new Promise<void>(resolve => {
                img.addEventListener('load', () => resolve(), { once: true });
                img.addEventListener('error', () => resolve(), { once: true });
              })
        ))
      ),
      new Promise<void>(resolve => { setTimeout(resolve, 1500); })
    ]);
  }
  try {
    await document.fonts?.ready;
  } catch {
    // Font readiness rejection does not block surface layout or readiness.
  }
  if (typeof requestAnimationFrame === 'function') {
    await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
  }
}

/** Mounts an interactive vertical split-wipe divider over a prototype screen host (`Before` left, `After` right). */
export function mountSplitWipeHandle(
  host: HTMLElement,
  initialRatio: number,
  onChange: (ratio: number) => void
): HTMLElement {
  host.querySelector(':scope > .bp-chrome-wipe-handle')?.remove();
  const handle = document.createElement('div');
  handle.className = 'bp-chrome-wipe-handle';
  handle.setAttribute('role', 'slider');
  handle.setAttribute('aria-label', 'Compare before and after');
  handle.setAttribute('aria-valuemin', '0');
  handle.setAttribute('aria-valuemax', '100');
  const setPos = (ratio: number): void => {
    const clamped = Math.max(0, Math.min(1, ratio));
    handle.style.left = `${(clamped * 100).toFixed(2)}%`;
    handle.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
  };
  setPos(initialRatio);
  handle.addEventListener('pointerdown', event => {
    event.preventDefault();
    event.stopPropagation();
    handle.setPointerCapture?.(event.pointerId);
    const updateFromClientX = (clientX: number): void => {
      const rect = host.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : (host.clientWidth || 1);
      const nextRatio = Math.max(0, Math.min(1, (clientX - rect.left) / width));
      setPos(nextRatio);
      onChange(nextRatio);
    };
    const onMove = (moveEvent: PointerEvent): void => updateFromClientX(moveEvent.clientX);
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  handle.addEventListener('click', event => event.stopPropagation());
  host.append(handle);
  return handle;
}

/** Ensures a sibling `.bp-chrome-before-surface` Shadow DOM overlay is mounted and clipped according to `mode`. */
export function syncDomBeforeSurface(
  host: HTMLElement,
  beforeCompiled: CompiledPrototypeShadow,
  width: number,
  height: number,
  mode: 'before' | 'wipe',
  wipeRatio: number
): HTMLElement {
  let beforeHost = host.querySelector<HTMLElement>(':scope > .bp-chrome-before-surface');
  if (!beforeHost) {
    const surface = createPrototypeShadowSurface(beforeCompiled, {
      className: 'canonical-prototype-surface bp-chrome-before-surface',
      title: 'Before comparison',
      width,
      height
    });
    beforeHost = surface.host;
    const screenSurface = host.querySelector(':scope > .canonical-prototype-surface');
    if (screenSurface) screenSurface.after(beforeHost);
    else host.prepend(beforeHost);
  }
  beforeHost.hidden = false;
  beforeHost.style.clipPath = mode === 'wipe'
    ? `inset(0 ${((1 - Math.max(0, Math.min(1, wipeRatio))) * 100).toFixed(2)}% 0 0)`
    : '';
  return beforeHost;
}
