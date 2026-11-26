import { screenFrameLabel } from '../core/screen-naming';
import type { CanvasProjectBundle, FramePreset, ScreenDefinition } from '../core/types';
import {
  type CompileSession,
  type CompiledPrototypeDocument,
  type CompiledPrototypeShadow,
  type SelectedPrototypeReviewCondition,
  compilePrototypeDocument,
  compilePrototypeShadow
} from '../prototype/compiler';
import { frameMountReadyMap, frameMounterByRoot } from './boards';
import { canvas, gpuBackend } from './chrome';
import { createPrototypeCompileError, el } from './dom';
import type { MountableFrame } from './frame-mounting';
import { compileFrameShadow } from './frame-output-client';
import { registerMountedSurface } from './frame-overlay';
import {
  FRAME_THUMBNAIL_LIMIT,
  createFrameThumbnailCache,
  createIdleQueue,
  frameThumbnailKey,
  idleCallback,
  renderShadowThumbnail
} from './frame-thumbnails';
import { declaredFrameUses, prototypeUsesByHost } from './frame-uses';
import { PHONE_BEZEL, frameExtentHeight, liveFrameKey } from './screen-layout';
import { type PrototypeShadowSurface, createPrototypeShadowSurface } from './shadow-surface';

let annotateMountedHost: (host: HTMLElement) => void;
let stopGpuModeListener: (() => void) | undefined;

// The annotations of a mounted frame read the selection, and the selection mounts frames, so main.ts passes the listener in to keep the imports acyclic.
export function wireFrameHost(annotate: (host: HTMLElement) => void): void {
  annotateMountedHost = annotate;
  stopGpuModeListener ??= gpuBackend?.onModeChange(mode => {
    if (mode === 'webgpu') frameThumbnailQueue.clear();
  });
}

export const screenFrameByHost = new WeakMap<HTMLElement, ScreenFrame>();

const frameThumbnails = createFrameThumbnailCache(FRAME_THUMBNAIL_LIMIT, url => URL.revokeObjectURL(url));

const thumbnailKeyByBundle = new WeakMap<CanvasProjectBundle, Map<string, string>>();

const frameThumbnailQueue = createIdleQueue(captureFrameThumbnail, whenCanvasIdle);

const FRAME_COVER_CLASS = 'bp-chrome-frame-cover';

interface ScreenFrameSource {
  bundle: CanvasProjectBundle;
  screen: ScreenDefinition;
  preset: FramePreset;
  selection: SelectedPrototypeReviewCondition;
}

export interface ScreenFrame extends MountableFrame {
  host: HTMLElement;
  source: ScreenFrameSource;
  surface?: PrototypeShadowSurface;
  session?: CompileSession;
  failed?: boolean;
  mountToken?: number;
  mountReady?: Promise<void>;
  onFailed?: () => void;
  /** Keeps what the chrome of a frame shows up to date when the frame keeps its document for a new snapshot. */
  onBundleChanged?: (bundle: CanvasProjectBundle) => void;
  thumbnailKey?: string;
}

export function createCanonicalPrototypeScreen(
  bundle: CanvasProjectBundle,
  screen: ScreenDefinition,
  preset: FramePreset,
  selection: SelectedPrototypeReviewCondition | undefined,
  selectionError: string | undefined,
  x: number,
  y: number,
  session?: CompileSession
): { element: HTMLElement; frame?: ScreenFrame } {
  const host = el('div', `screen canonical-prototype-screen canonical-prototype-screen-${preset.type}`);
  host.dataset.frameType = preset.type;
  host.dataset.prototypeRenderMode = 'canonical-app-owned';
  if (selectionError || !selection) {
    host.append(createPrototypeCompileError(selectionError ?? `Screen "${screen.id}" has no selected review condition.`));
    return { element: host };
  }
  const source: ScreenFrameSource = { bundle, screen, preset, selection };
  const frame: ScreenFrame = {
    host,
    source,
    session,
    box: { left: x, top: y, width: preset.width + (preset.type === 'mobile' ? 2 * PHONE_BEZEL : 0), height: frameExtentHeight(preset) },
    mounted: false,
    bytes: undefined,
    mount: () => mountScreenFrame(frame),
    unmount: () => unmountScreenFrame(frame),
    thumbnailKey: thumbnailKeyByBundle.get(bundle)?.get(liveFrameKey(screen.id, preset.id, selection))
  };
  screenFrameByHost.set(host, frame);
  prototypeUsesByHost.set(host, declaredFrameUses(bundle, screen));
  host.append(createFramePlaceholder(source, frameThumbnail(frame)));
  return { element: host, frame };
}

export function compileScreenShadow({ bundle, screen, preset, selection }: ScreenFrameSource, session?: CompileSession): CompiledPrototypeShadow {
  return compilePrototypeShadow({
    bundle,
    target: { kind: 'screen', id: screen.id },
    state: selection.state,
    framePreset: preset,
    viewportWidth: preset.width,
    viewportHeight: preset.height,
    assetOrigin: typeof location === 'object' && location.origin !== 'null' ? location.origin : undefined,
    session
  });
}

export function compileScreenFrame({ bundle, screen, preset, selection }: ScreenFrameSource): CompiledPrototypeDocument {
  return compilePrototypeDocument({
    bundle,
    target: { kind: 'screen', id: screen.id },
    state: selection.state,
    framePreset: preset,
    assetOrigin: location.origin
  });
}

export function captureScreenFrameDocument(frame: ScreenFrame): string | undefined {
  return frame.failed ? undefined : compileScreenFrame(frame.source).html;
}

/** The answer is undefined when serve offers no capture, so that the canvas renders the frame itself. */
export async function captureServedScreenFrame(frame: ScreenFrame): Promise<Blob | undefined> {
  const runtime = window.__BLUEPRINT_LIVE_RUNTIME__;
  if (frame.failed || !runtime?.capturePath) return undefined;
  const { screen, preset, selection } = frame.source;
  const query = new URLSearchParams({ screen: screen.id, state: selection.state, viewport: preset.id, scale: '2' });
  const headers: Record<string, string> = { 'X-Blueprint-Canvas-Request': '1' };
  if (runtime.canvasToken) headers['X-Blueprint-Canvas-Token'] = runtime.canvasToken;
  const response = await fetch(`${runtime.capturePath}?${query}`, { credentials: 'same-origin', headers });
  if (response.status === SERVE_HAS_NO_CAPTURE_BROWSER) return undefined;
  if (!response.ok) throw new Error(`Blueprint could not capture ${screen.id}: ${response.status}.`);
  return await response.blob();
}

const SERVE_HAS_NO_CAPTURE_BROWSER = 503;

const ATTACH_BUDGET_MS = 4;

interface PendingMountAttach {
  readonly frame: ScreenFrame;
  readonly token: number;
  readonly compiled: CompiledPrototypeShadow | undefined;
  readonly settle: () => void;
}

const pendingMountAttaches: PendingMountAttach[] = [];
let attachRafId = 0;
let stopAttachSettleWait: (() => void) | undefined;

function scheduleMountAttachFlush(): void {
  if (attachRafId || pendingMountAttaches.length === 0) return;
  if (canvas.gesturing()) {
    stopAttachSettleWait ??= canvas.onViewSettled(() => {
      if (canvas.gesturing()) return;
      const stop = stopAttachSettleWait;
      stopAttachSettleWait = undefined;
      stop?.();
      scheduleMountAttachFlush();
    });
    return;
  }
  attachRafId = window.requestAnimationFrame(flushMountAttachQueue);
}

function flushMountAttachQueue(): void {
  attachRafId = 0;
  if (canvas.gesturing()) {
    scheduleMountAttachFlush();
    return;
  }
  const sliceStart = performance.now();
  while (pendingMountAttaches.length > 0) {
    const item = pendingMountAttaches.shift()!;
    try {
      const { frame, token } = item;
      if (frame.mountToken !== token || !frame.mounted || frame.failed || !frame.host.isConnected) {
        continue;
      }
      if (item.compiled) {
        finishMountScreenFrame(frame, item.compiled);
      } else {
        try {
          finishMountScreenFrame(frame, compileScreenShadow(frame.source, frame.session));
        } catch (error) {
          failScreenFrame(frame, error);
        }
      }
    } finally {
      item.settle();
    }
    if (performance.now() - sliceStart >= ATTACH_BUDGET_MS) break;
  }
  if (pendingMountAttaches.length > 0) scheduleMountAttachFlush();
}

function mountScreenFrame(frame: ScreenFrame): void {
  if (frame.mounted || frame.failed) return;
  const token = (frame.mountToken ?? 0) + 1;
  frame.mountToken = token;

  if (typeof Worker === 'function' && gpuBackend?.mode === 'webgpu') {
    frame.mounted = true;
    const { bundle, screen, preset, selection } = frame.source;
    const target = {
      key: liveFrameKey(screen.id, preset.id, selection),
      screenId: screen.id,
      state: selection.state,
      preset
    };
    const mountPromise = new Promise<void>(resolve => {
      void compileFrameShadow(bundle, target, preset.width, preset.height).then(compiled => {
        if (frame.mountToken !== token || !frame.mounted || frame.failed || !frame.host.isConnected) {
          resolve();
          return;
        }
        pendingMountAttaches.push({ frame, token, compiled, settle: resolve });
        scheduleMountAttachFlush();
      });
    });
    frame.mountReady = mountPromise;
    frameMountReadyMap().set(frame.host, mountPromise);
    return;
  }

  let compiled: CompiledPrototypeShadow;
  try {
    compiled = compileScreenShadow(frame.source, frame.session);
  } catch (error) {
    failScreenFrame(frame, error);
    return;
  }
  finishMountScreenFrame(frame, compiled);
}

function finishMountScreenFrame(frame: ScreenFrame, compiled: CompiledPrototypeShadow): void {
  if (frame.surface || frame.failed || !frame.host.isConnected) return;
  const { screen, selection, preset } = frame.source;
  const surface = createPrototypeShadowSurface(compiled, {
    className: 'canonical-prototype-surface',
    title: `${screen.name} · ${selection.state} · ${preset.name}`,
    width: preset.width
  });
  const placeholder = frame.host.querySelector(':scope > .bp-chrome-frame-placeholder');
  const hasThumbnail = Boolean(placeholder?.querySelector('.bp-chrome-frame-placeholder-thumbnail'));
  const slot = frame.host.closest<HTMLElement>('.frame-slot');
  const frameEl = frame.host.closest<HTMLElement>('.frame');
  const useDirectWebGpu = Boolean(gpuBackend?.mode === 'webgpu' && slot && frameEl && frame.host.isConnected);
  registerMountedSurface(frame.host, surface.shadow);
  if (useDirectWebGpu) {
    placeholder?.remove();
  } else if (placeholder && hasThumbnail) {
    placeholder.classList.replace('bp-chrome-frame-placeholder', FRAME_COVER_CLASS);
    placeholder.before(surface.host);
  } else {
    placeholder?.remove();
    frame.host.prepend(surface.host);
  }
  frame.surface = surface;
  frame.mounted = true;
  frame.bytes = compiled.css.length + compiled.tokenCss.length + compiled.bodyHtml.length;
  const declared = prototypeUsesByHost.get(frame.host);
  prototypeUsesByHost.set(frame.host, {
    targetBoundaryId: compiled.targetBoundaryId,
    usedBoundaryIds: new Set(compiled.observedUses.map(use => use.targetBoundaryId)),
    sectionBoundaryIds: declared?.sectionBoundaryIds ?? new Set()
  });

  if (gpuBackend && slot && frameEl && frame.host.isConnected) {
    const slotX = parseFloat(slot.style.left || '0');
    const slotY = parseFloat(slot.style.top || '0');
    const offsetX = preset.type === 'mobile' ? PHONE_BEZEL : 0;
    const offsetY = preset.type === 'mobile' ? PHONE_BEZEL : 48;
    gpuBackend.registerScreen({
      id: screen.id,
      frameType: preset.type,
      host: frame.host,
      frameEl,
      surface,
      rect: { x: slotX + offsetX, y: slotY + offsetY, width: preset.width, height: preset.height },
      cornerRadius: preset.type === 'mobile' ? 55 : 10
    });
  }

  const images = [...surface.shadow.querySelectorAll<HTMLImageElement>('img')];
  const hadPendingImages = images.some(img => !img.complete);
  const hadPendingFonts = typeof document !== 'undefined' && document.fonts?.status !== 'loaded';
  const needsReadyRefresh = hadPendingImages || hadPendingFonts;

  for (const img of images) {
    if (!img.complete) {
      img.addEventListener('load', () => {
        if (frame.surface === surface && gpuBackend?.mode === 'webgpu') {
          gpuBackend.markDirty(frame.host);
        }
      }, { once: true });
    }
  }

  annotateMountedHost(frame.host);
  void surface.ready.then(() => {
    if (frame.surface !== surface) return;
    frame.host.querySelector(`:scope > .${FRAME_COVER_CLASS}`)?.remove();
    frame.host.dataset.blueprintMounted = 'true';
    annotateMountedHost(frame.host);
    if (gpuBackend?.mode === 'webgpu') {
      if (needsReadyRefresh) gpuBackend.markDirty(frame.host);
    } else {
      frameThumbnailQueue.add(frame);
    }
  });
}

function unmountScreenFrame(frame: ScreenFrame): void {
  frame.mountToken = (frame.mountToken ?? 0) + 1;
  frame.mountReady = undefined;
  frameMountReadyMap().delete(frame.host);
  const active = frame.surface?.host;
  if (!active) {
    frame.mounted = false;
    frame.requested = false;
    return;
  }
  gpuBackend?.unregisterScreen(frame.host);
  frame.host.querySelector(`:scope > .${FRAME_COVER_CLASS}`)?.remove();
  registerMountedSurface(frame.host, undefined);
  const placeholder = createFramePlaceholder(frame.source, frameThumbnail(frame));
  if (active.parentNode === frame.host) {
    active.replaceWith(placeholder);
  } else {
    active.remove();
    if (!frame.host.querySelector(':scope > .bp-chrome-frame-placeholder')) {
      frame.host.prepend(placeholder);
    }
  }
  frame.surface = undefined;
  delete frame.host.dataset.blueprintMounted;
  frame.mounted = false;
  frame.requested = false;
}

export function requestFrameMount(frame: ScreenFrame): void {
  const root = frame.host.closest<HTMLElement>('[data-board-root]');
  const mounter = root ? frameMounterByRoot.get(root) : undefined;
  if (!mounter) return;
  frame.requested = true;
  mounter.schedule();
}

function failScreenFrame(frame: ScreenFrame, error: unknown): void {
  gpuBackend?.unregisterScreen(frame.host);
  frame.host.replaceChildren(createPrototypeCompileError(error));
  frame.surface = undefined;
  frame.mounted = false;
  frame.failed = true;
  prototypeUsesByHost.delete(frame.host);
  frame.onFailed?.();
}

export function screenFrameDocument(frame: ScreenFrame): string | undefined {
  if (frame.failed) return undefined;
  try {
    return compileScreenFrame(frame.source).html;
  } catch (error) {
    failScreenFrame(frame, error);
    return undefined;
  }
}

function createFramePlaceholder({ screen, selection, preset }: ScreenFrameSource, thumbnail?: string): HTMLElement {
  const placeholder = el('div', 'bp-chrome-frame-placeholder');
  placeholder.append(
    el('strong', 'bp-chrome-frame-placeholder-title', screenFrameLabel(screen)),
    el('span', 'bp-chrome-frame-placeholder-meta', `${selection.state} · ${preset.name}`)
  );
  if (thumbnail) showPlaceholderThumbnail(placeholder, thumbnail);
  return placeholder;
}

function showPlaceholderThumbnail(placeholder: HTMLElement, url: string): void {
  const image = document.createElement('img');
  image.className = 'bp-chrome-frame-placeholder-thumbnail';
  image.alt = '';
  image.decoding = 'async';
  image.src = url;
  placeholder.append(image);
}

function frameThumbnail(frame: ScreenFrame): string | undefined {
  return frame.thumbnailKey ? frameThumbnails.get(frame.thumbnailKey) : undefined;
}

export function rememberFrameThumbnail(frame: ScreenFrame): void {
  if (!frame.thumbnailKey) return;
  const { bundle, screen, preset, selection } = frame.source;
  let keys = thumbnailKeyByBundle.get(bundle);
  if (!keys) {
    keys = new Map();
    thumbnailKeyByBundle.set(bundle, keys);
  }
  keys.set(liveFrameKey(screen.id, preset.id, selection), frame.thumbnailKey);
}

async function whenCanvasIdle(): Promise<void> {
  await idleCallback();
  while (canvas.gesturing()) {
    await new Promise<void>(resolve => {
      const stop = canvas.onViewSettled(() => {
        if (canvas.gesturing()) return;
        stop();
        resolve();
      });
    });
    await idleCallback();
  }
}

async function captureFrameThumbnail(frame: ScreenFrame): Promise<void> {
  if (gpuBackend?.mode === 'webgpu') return;
  const surface = frame.surface;
  if (!surface || !frame.host.isConnected) return;
  const keyText = `${surface.compiled.css}\n${surface.compiled.tokenCss}\n${surface.compiled.bodyHtml}`;
  const key = frameThumbnailKey(keyText, frame.host.clientWidth, frame.host.clientHeight);
  frame.thumbnailKey = key;
  rememberFrameThumbnail(frame);
  if (!frameThumbnails.get(key)) {
    const blob = await renderShadowThumbnail(surface, frame.host.clientWidth, frame.host.clientHeight);
    if (!blob) return;
    frameThumbnails.set(key, URL.createObjectURL(blob));
  }
  const placeholder = frame.mounted ? undefined : frame.host.querySelector<HTMLElement>(':scope > .bp-chrome-frame-placeholder');
  const url = frameThumbnails.get(key);
  if (placeholder && url && !placeholder.querySelector('.bp-chrome-frame-placeholder-thumbnail')) showPlaceholderThumbnail(placeholder, url);
}

export function slotScreenFrame(slot: HTMLElement): ScreenFrame | undefined {
  const host = slot.querySelector<HTMLElement>('.canonical-prototype-screen');
  return host ? screenFrameByHost.get(host) : undefined;
}
