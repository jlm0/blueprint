import type { CompiledPrototypeShadow } from '../../prototype/compiler';
import { invalidateBoundaryRegions, setBoundaryMeasureHook } from '../frame-overlay';
import { type PrototypeShadowSurface, createPrototypeShadowSurface } from '../shadow-surface';
import { Atlas } from './atlas';
import { detectGpuCanvasSupport } from './detect';
import { type GpuScreenNode, GpuPages } from './pages';
import { type PagePlan, Planner, Rasterizer, isCurrentTile } from './planner';
import { type CameraViewState, CompositeRenderer } from './renderer';
import { type GpuRect, SpatialGrid } from './spatial-grid';

export interface RendererStatus {
  mode: 'webgpu' | 'dom';
  screens: number;
  atlasLayers: number;
  frameCount: number;
  reason: string;
}

declare global {
  interface Window {
    __BLUEPRINT_RENDERER__?: RendererStatus;
  }
}

export interface RegisteredScreenSurface {
  readonly id: string;
  readonly frameType: 'mobile' | 'desktop';
  readonly host: HTMLElement;
  readonly frameEl: HTMLElement;
  readonly surface: PrototypeShadowSurface;
  readonly rect: GpuRect;
  readonly cornerRadius: number;
}

export interface GpuCanvasControllerHost {
  readonly view: { readonly x: number; readonly y: number; readonly s: number };
  readonly gesturing: () => boolean;
  readonly viewportSize: () => { width: number; height: number };
  readonly onViewChange: (listener: () => void) => () => void;
  readonly onViewSettled: (listener: () => void) => () => void;
}

const DEFAULT_ATLAS_SIZE = 4096;
const DEFAULT_ATLAS_LAYERS = 8;
const MAX_PROMOTIONS_PER_FRAME = 3;
const SLOW_FRAME_INTERVAL_MS = 22;
const FAST_FRAME_INTERVAL_MS = 12;

export class GpuCanvasBackend {
  private readonly nodes = new Map<HTMLElement, GpuScreenNode>();
  private readonly pendingRegistrations = new Map<HTMLElement, RegisteredScreenSurface>();
  private readonly grid = new SpatialGrid<GpuScreenNode>(2048);
  private readonly modeListeners = new Set<(mode: 'webgpu' | 'dom') => void>();
  private initWaiters: Array<() => void> = [];
  private canvas: HTMLCanvasElement | undefined;
  private device: GPUDevice | undefined;
  private gpuContext: GPUCanvasContext | undefined;
  private atlas: Atlas | undefined;
  private pages: GpuPages | undefined;
  private planner: Planner | undefined;
  private rasterizer: Rasterizer | undefined;
  private renderer: CompositeRenderer | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private rafId = 0;
  private frameNumber = 0;
  private lastFrameAt = 0;
  private promotionsPerFrame = 2;
  private awaitingPaint = false;
  private cameraSyncQueued = false;
  private consecutiveFailures = 0;
  private totalRasterized = 0;
  private activeMode: 'webgpu' | 'dom' = 'dom';
  private reason = 'initializing';
  private initialized = false;
  private destroyed = false;
  private onFallbackCallback: (() => void) | undefined;

  constructor(
    private readonly viewportEl: HTMLElement,
    private readonly controller: GpuCanvasControllerHost
  ) {
    this.publishStatus();
  }

  get mode(): 'webgpu' | 'dom' {
    return this.activeMode;
  }

  get initializing(): boolean {
    return !this.initialized;
  }

  /** Resolves once async WebGPU capability/adapter/device probing settles to `'webgpu'` or `'dom'`. */
  whenInitialized(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    return new Promise(resolve => {
      this.initWaiters.push(resolve);
    });
  }

  /** Subscribes to renderer mode transitions (`'webgpu'` / `'dom'`); returns an unsubscribe callback. */
  onModeChange(listener: (mode: 'webgpu' | 'dom') => void): () => void {
    this.modeListeners.add(listener);
    return () => {
      this.modeListeners.delete(listener);
    };
  }

  /** Hit-tests registered WebGPU screens at world coordinates `(worldX, worldY)` in O(1) spatial hash time. */
  hitTestHost(worldX: number, worldY: number): HTMLElement | undefined {
    return this.activeMode === 'webgpu' ? this.grid.hitTest(worldX, worldY)[0]?.host : undefined;
  }

  private markInitialized(): void {
    if (this.initialized) return;
    this.initialized = true;
    const waiters = this.initWaiters;
    this.initWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private notifyModeChange(): void {
    for (const listener of this.modeListeners) {
      listener(this.activeMode);
    }
  }

  /** Registers an optional callback invoked if WebGPU loses its device or falls back to DOM mode. */
  onFallback(cb: () => void): void {
    this.onFallbackCallback = cb;
  }

  /** Progressively initializes WebGPU + HTML-in-Canvas; silently stays on DOM mode when unsupported. */
  async init(): Promise<void> {
    const support = detectGpuCanvasSupport();
    if (!support.supported) {
      this.reason = support.reason;
      this.publishStatus();
      this.markInitialized();
      return;
    }

    try {
      const gpu = navigator.gpu;
      if (!gpu) {
        this.reason = 'no-webgpu';
        this.publishStatus();
        this.markInitialized();
        return;
      }
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) {
        this.reason = 'no-adapter';
        this.publishStatus();
        this.markInitialized();
        return;
      }
      const device = await adapter.requestDevice();
      if (this.destroyed) {
        device.destroy();
        this.markInitialized();
        return;
      }

      const canvas = document.createElement('canvas');
      canvas.setAttribute('content', 'drawable');
      canvas.className = 'bp-chrome-gpu-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      const gpuContext = canvas.getContext('webgpu');
      const format = gpu.getPreferredCanvasFormat();
      if (!gpuContext) {
        device.destroy();
        this.reason = 'no-webgpu-context';
        this.publishStatus();
        this.markInitialized();
        return;
      }
      gpuContext.configure({ device, format, alphaMode: 'opaque' });

      this.device = device;
      this.gpuContext = gpuContext;
      this.canvas = canvas;
      this.viewportEl.dataset.gpuActive = 'true';
      this.viewportEl.prepend(canvas);

      this.buildGpuResources(device, gpuContext, format, canvas);

      canvas.onpaint = () => {
        if (this.activeMode === 'webgpu' && !this.destroyed && this.awaitingPaint) {
          this.awaitingPaint = false;
          this.renderFrame(true);
        }
      };

      void device.lost.then(info => {
        if (this.destroyed || this.activeMode !== 'webgpu') return;
        if (info.reason === 'destroyed') return;
        this.recoverFromDeviceLoss();
      });

      this.controller.onViewChange(() => this.onCameraChanged());
      this.controller.onViewSettled(() => this.schedule());
      if (typeof ResizeObserver === 'function') {
        this.resizeObserver = new ResizeObserver(entries => {
          const entry = entries[0];
          if (!entry || !this.canvas) return;
          const size = entry.devicePixelContentBoxSize?.[0];
          this.canvas.width = Math.max(1, size ? size.inlineSize : Math.round(entry.contentRect.width * (window.devicePixelRatio || 1)));
          this.canvas.height = Math.max(1, size ? size.blockSize : Math.round(entry.contentRect.height * (window.devicePixelRatio || 1)));
          this.schedule();
        });
        this.resizeObserver.observe(canvas);
      } else {
        const size = this.controller.viewportSize();
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.round(size.width * dpr));
        canvas.height = Math.max(1, Math.round(size.height * dpr));
      }

      this.activeMode = 'webgpu';
      this.reason = 'ready';
      setBoundaryMeasureHook((host, measure) => {
        const node = this.nodes.get(host);
        if (!node) return measure();
        const wasParked = !node.page.drawable;
        if (wasParked) node.page.element.style.contentVisibility = '';
        try {
          return measure();
        } finally {
          if (wasParked) node.page.element.style.contentVisibility = 'hidden';
        }
      });
      this.promotePendingRegistrations();
      this.publishStatus();
      this.markInitialized();
      this.notifyModeChange();
      this.schedule();
    } catch {
      this.fallbackToDom('init-error');
    }
  }

  private buildGpuResources(
    device: GPUDevice,
    gpuContext: GPUCanvasContext,
    format: GPUTextureFormat,
    canvas: HTMLCanvasElement
  ): void {
    const atlasSize = Math.min(DEFAULT_ATLAS_SIZE, device.limits.maxTextureDimension2D);
    const layerCount = Math.min(DEFAULT_ATLAS_LAYERS, device.limits.maxTextureArrayLayers);
    this.atlas = new Atlas(
      device,
      atlasSize,
      layerCount,
      () => this.planner?.keep() ?? [],
      () => this.planner?.keepThumbs() ?? []
    );
    this.pages = new GpuPages(canvas, Math.min(2048, atlasSize));
    this.planner = new Planner(this.atlas, node => this.pages?.lift(node));
    this.rasterizer = new Rasterizer(device, this.atlas, { calls: 8, pixels: 18_000_000, ms: 5 });
    this.renderer = new CompositeRenderer(device, gpuContext, format, this.atlas, [0.14, 0.14, 0.16, 1]);
  }

  private recoverFromDeviceLoss(): void {
    void this.reinitAfterLoss();
  }

  private async reinitAfterLoss(): Promise<void> {
    if (!this.canvas || !this.gpuContext || this.destroyed) return;
    try {
      const gpu = navigator.gpu;
      const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter || !gpu || this.destroyed) {
        this.fallbackToDom('device-lost');
        return;
      }
      const device = await adapter.requestDevice();
      const format = gpu.getPreferredCanvasFormat();
      this.gpuContext.configure({ device, format, alphaMode: 'opaque' });
      this.atlas?.destroy();
      this.renderer?.destroy();
      this.device = device;
      this.buildGpuResources(device, this.gpuContext, format, this.canvas);
      for (const node of this.nodes.values()) {
        node.slot = null;
        node.thumb = null;
        node.beforeSlot = null;
        node.preview = null;
        node.tiles.length = 0;
        node.drawableDirty = true;
        if (node.beforeSurfaceElement) node.beforeDirty = true;
      }
      this.schedule();
    } catch {
      this.fallbackToDom('device-recovery-failed');
    }
  }

  private promotePendingRegistrations(): void {
    for (const registration of this.pendingRegistrations.values()) {
      if (registration.host.isConnected) {
        this.attachScreenToGpu(registration);
      }
    }
    this.pendingRegistrations.clear();
  }

  registerScreen(registration: RegisteredScreenSurface): void {
    this.unregisterScreen(registration.host);
    this.pendingRegistrations.set(registration.host, registration);
    if (this.activeMode === 'webgpu') {
      this.pendingRegistrations.delete(registration.host);
      this.attachScreenToGpu(registration);
    } else {
      this.publishStatus();
    }
  }

  private attachScreenToGpu(registration: RegisteredScreenSurface): void {
    if (!this.pages) return;
    const { host, frameEl, surface, rect, cornerRadius, id, frameType } = registration;
    const placement = this.pages.placeElement(surface.host, rect.width, rect.height);
    const node: GpuScreenNode = {
      id,
      frameType,
      host,
      surfaceElement: surface.host,
      rect,
      cornerRadius,
      page: placement.page,
      pageX: placement.x,
      pageY: placement.y,
      solo: false,
      drawableDirty: true,
      wholeStale: false,
      targetScale: 1,
      slotScale: 0,
      slot: null,
      thumb: null,
      thumbAt: -Infinity,
      wholeDrawnAt: -Infinity,
      changedAt: performance.now(),
      priority: 0,
      preview: null,
      previewRect: null,
      previewScale: 0,
      previewTarget: null,
      previewTargetScale: 0,
      tiles: [],
      beforeSurfaceElement: null,
      beforePage: null,
      beforePageX: 0,
      beforePageY: 0,
      beforeSlot: null,
      beforeDirty: false,
      compareMode: 'none',
      wipeRatio: 0.5
    };
    this.pages.join(node);
    this.nodes.set(host, node);
    this.grid.insert(node);
    frameEl.dataset.gpuBacked = 'true';
    host.dataset.gpuSurfaceMode = 'webgpu';
    this.publishStatus();
    this.schedule();
  }

  unregisterScreen(host: HTMLElement): void {
    this.pendingRegistrations.delete(host);
    const node = this.nodes.get(host);
    if (!node) return;
    this.nodes.delete(host);
    this.grid.remove(node);
    this.pages?.release(node);
    if (node.surfaceElement.isConnected) node.surfaceElement.remove();
    delete node.host.dataset.gpuSurfaceMode;
    const frameEl = node.host.closest<HTMLElement>('.frame');
    if (frameEl) delete frameEl.dataset.gpuBacked;
    this.publishStatus();
    this.schedule();
  }

  /** Unregisters every screen host contained in `root` or no longer connected to the document. */
  unregisterWithin(root: HTMLElement): void {
    const hosts: HTMLElement[] = [];
    for (const host of this.pendingRegistrations.keys()) {
      if (root.contains(host) || !host.isConnected) hosts.push(host);
    }
    for (const host of this.nodes.keys()) {
      if (root.contains(host) || !host.isConnected) hosts.push(host);
    }
    for (const host of hosts) {
      this.unregisterScreen(host);
    }
  }

  markDirty(host: HTMLElement): void {
    const node = this.nodes.get(host);
    if (!node) return;
    invalidateBoundaryRegions(host);
    node.drawableDirty = true;
    node.changedAt = performance.now();
    this.schedule();
  }

  setBeforeSurface(host: HTMLElement, beforeCompiled: CompiledPrototypeShadow | undefined, width: number, height: number): void {
    const node = this.nodes.get(host);
    if (!node || !this.pages) return;
    this.pages.releaseBefore(node);
    if (!beforeCompiled) {
      node.compareMode = 'none';
      this.schedule();
      return;
    }
    const beforeSurface = createPrototypeShadowSurface(beforeCompiled, {
      className: 'canonical-prototype-surface',
      title: 'Before comparison',
      width
    });
    const placement = this.pages.placeElement(beforeSurface.host, width, height);
    node.beforeSurfaceElement = beforeSurface.host;
    node.beforePage = placement.page;
    node.beforePageX = placement.x;
    node.beforePageY = placement.y;
    node.beforeSlot = null;
    node.beforeDirty = true;
    void beforeSurface.ready.then(() => {
      node.beforeDirty = true;
      this.schedule();
    });
    this.schedule();
  }

  setComparison(host: HTMLElement, compareMode: 'none' | 'before' | 'after' | 'wipe' | 'reveal', wipeRatio = 0.5): void {
    const node = this.nodes.get(host);
    if (!node) return;
    node.compareMode = compareMode;
    node.wipeRatio = Math.max(0, Math.min(1, wipeRatio));
    this.schedule();
  }

  private readCamera(): {
    cssWidth: number;
    cssHeight: number;
    dpr: number;
    camera: CameraViewState;
    worldView: GpuRect;
    s: number;
  } {
    const cssWidth = this.canvas!.clientWidth || this.controller.viewportSize().width;
    const cssHeight = this.canvas!.clientHeight || this.controller.viewportSize().height;
    const dpr = cssWidth > 0 ? this.canvas!.width / cssWidth : (window.devicePixelRatio || 1);
    const { x, y, s } = this.controller.view;
    const camera: CameraViewState = {
      originX: -x / s,
      originY: -y / s,
      zoom: s
    };
    const worldView: GpuRect = {
      x: camera.originX,
      y: camera.originY,
      width: cssWidth / Math.max(0.01, s),
      height: cssHeight / Math.max(0.01, s)
    };
    return { cssWidth, cssHeight, dpr, camera, worldView, s };
  }

  private onCameraChanged(): void {
    if (this.activeMode !== 'webgpu' || this.destroyed || this.viewportEl.hidden) return;
    if (!this.cameraSyncQueued) {
      this.cameraSyncQueued = true;
      queueMicrotask(() => {
        this.cameraSyncQueued = false;
        this.compositeForCameraNow();
      });
    }
    if (!this.controller.gesturing()) {
      this.schedule();
    }
  }

  private compositeForCameraNow(): void {
    if (
      this.destroyed
      || this.activeMode !== 'webgpu'
      || this.viewportEl.hidden
      || !this.canvas
      || !this.atlas
      || !this.planner
      || !this.renderer
    ) {
      return;
    }
    const { cssWidth, cssHeight, dpr, camera, worldView, s } = this.readCamera();
    if (cssWidth <= 0 || cssHeight <= 0) return;
    const candidates = this.grid.query(worldView);
    this.planner.plan(candidates, worldView, s, dpr, true);
    this.compositeFrame(camera, cssWidth, cssHeight, dpr);
  }

  private schedule(): void {
    if (this.activeMode !== 'webgpu' || this.rafId !== 0 || this.destroyed) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = 0;
      this.frameNumber += 1;
      this.renderFrame(false);
    });
  }

  private requestPaint(): void {
    if (!this.canvas || typeof this.canvas.requestPaint !== 'function') return;
    this.awaitingPaint = true;
    this.canvas.requestPaint();
  }

  private renderFrame(inPaint: boolean): void {
    if (
      this.destroyed
      || this.activeMode !== 'webgpu'
      || this.viewportEl.hidden
      || !this.canvas
      || !this.atlas
      || !this.planner
      || !this.rasterizer
      || !this.renderer
    ) {
      return;
    }
    const disconnected: HTMLElement[] = [];
    for (const node of this.nodes.values()) {
      if (!node.host.isConnected) disconnected.push(node.host);
    }
    if (disconnected.length > 0) {
      for (const host of disconnected) {
        this.unregisterScreen(host);
      }
      if (this.nodes.size === 0) return;
    }
    const start = performance.now();
    this.atlas.nextFrame();
    const { cssWidth, cssHeight, dpr, camera, worldView, s } = this.readCamera();
    const candidates = this.grid.query(worldView);
    const moving = this.controller.gesturing();
    this.planner.plan(candidates, worldView, s, dpr, moving);

    if (!inPaint) {
      this.parkUnusedPages(this.planner.ordered);
      if (this.planner.ordered.length === 0 || moving) {
        this.compositeFrame(camera, cssWidth, cssHeight, dpr);
        this.publishStatus();
        return;
      }

      const interval = start - this.lastFrameAt;
      if (this.lastFrameAt > 0 && interval < 100) {
        if (interval > SLOW_FRAME_INTERVAL_MS) this.promotionsPerFrame = Math.max(1, this.promotionsPerFrame >> 1);
        else if (interval < FAST_FRAME_INTERVAL_MS) this.promotionsPerFrame = Math.min(MAX_PROMOTIONS_PER_FRAME, this.promotionsPerFrame + 1);
      }
      this.lastFrameAt = start;
      const limit = this.promotionsPerFrame;
      let promoted = 0;
      for (const plan of this.planner.ordered) {
        if (plan.page.drawable) continue;
        if (promoted >= limit) break;
        plan.page.setDrawable(true, this.frameNumber);
        promoted += 1;
      }
      if (typeof this.canvas.requestPaint === 'function') {
        this.compositeFrame(camera, cssWidth, cssHeight, dpr);
        this.requestPaint();
        this.publishStatus();
        return;
      }
      this.compositeFrame(camera, cssWidth, cssHeight, dpr);
      this.publishStatus();
      this.schedule();
      return;
    }

    let pending = 0;
    if (this.planner.ordered.length > 0 && !moving) {
      const stats = this.rasterizer.rasterize(this.planner.ordered, this.frameNumber, start, {
        skipThumbs: this.planner.needs[0] > 0,
        pages: this.pages
      });
      pending = stats.pending;
      this.totalRasterized += stats.rasterized;
      if (stats.hadDrawFailure && stats.rasterized === 0) {
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= 8 && this.totalRasterized === 0) {
          this.fallbackToDom('draw-element-image-failed');
          return;
        }
      } else if (stats.rasterized > 0) {
        this.consecutiveFailures = 0;
      }
    } else if (this.planner.ordered.length > 0) {
      pending = 1;
    }

    this.parkUnusedPages(this.planner.ordered);
    this.compositeFrame(camera, cssWidth, cssHeight, dpr);
    this.publishStatus();
    if (pending > 0 && !moving) {
      this.schedule();
    }
  }

  private parkUnusedPages(ordered: readonly PagePlan[]): void {
    if (!this.pages) return;
    const needed = new Set(ordered.map(plan => plan.page));
    for (const page of this.pages.all()) {
      if (page.drawable && !needed.has(page)) {
        page.setDrawable(false, this.frameNumber);
      }
    }
  }

  private compositeFrame(camera: CameraViewState, cssWidth: number, cssHeight: number, dpr: number): void {
    if (!this.atlas || !this.planner || !this.renderer) return;
    const light = typeof document !== 'undefined' && document.documentElement.dataset.surround === 'light';
    this.renderer.backgroundColor = light ? [229 / 255, 229 / 255, 229 / 255, 1] : [30 / 255, 30 / 255, 30 / 255, 1];
    this.renderer.gridMinorColor = light ? [0, 0, 0, 0.025] : [1, 1, 1, 0.02];
    this.renderer.gridMajorColor = light ? [0, 0, 0, 0.045] : [1, 1, 1, 0.04];
    this.renderer.placeholderColor = light ? [0.94, 0.94, 0.96, 1] : [0.14, 0.14, 0.16, 1];
    this.renderer.begin();
    for (const node of this.planner.visible) {
      let clipRect = node.rect;
      let clipTopInset = 0;
      if (node.frameType === 'mobile') {
        this.renderer.bezel(
          { x: node.rect.x - 11, y: node.rect.y - 11, width: node.rect.width + 22, height: node.rect.height + 22 },
          [0x16 / 255, 0x16 / 255, 0x16 / 255, 1],
          [0x2e / 255, 0x2e / 255, 0x2e / 255, 1],
          66,
          1.5
        );
      } else {
        const windowRect: GpuRect = {
          x: node.rect.x,
          y: node.rect.y - 48,
          width: node.rect.width,
          height: node.rect.height + 48
        };
        clipRect = windowRect;
        clipTopInset = 48;
        this.renderer.bezel(
          { x: windowRect.x - 1, y: windowRect.y - 1, width: windowRect.width + 2, height: windowRect.height + 2 },
          [0xf2 / 255, 0xf2 / 255, 0xf2 / 255, 1],
          light ? [0, 0, 0, 0.1] : [1, 1, 1, 0.08],
          node.cornerRadius > 0 ? node.cornerRadius + 1 : 11,
          1
        );
      }
      const afterSlot = this.atlas.isValid(node.slot)
        ? node.slot
        : (this.atlas.isValid(node.thumb) ? node.thumb : null);
      const beforeSlot = this.atlas.isValid(node.beforeSlot) ? node.beforeSlot : null;

      if (node.compareMode === 'before' && beforeSlot) {
        this.renderer.quad(node.rect, beforeSlot, node.cornerRadius, clipRect);
        continue;
      }
      if ((node.compareMode === 'wipe' || node.compareMode === 'reveal') && afterSlot && beforeSlot) {
        this.renderer.compareQuad(
          node.rect,
          afterSlot,
          beforeSlot,
          node.compareMode === 'wipe' ? 'wipe' : 'crossfade',
          node.wipeRatio,
          node.cornerRadius,
          clipTopInset
        );
        continue;
      }

      this.renderer.quad(node.rect, afterSlot, node.cornerRadius, clipRect);
      for (const tile of node.tiles) {
        if (!isCurrentTile(tile, this.planner.detailScale) && this.atlas.isValid(tile.slot)) {
          this.renderer.quad(tile.rect, tile.slot, node.cornerRadius, clipRect);
        }
      }
      if (node.preview && node.previewRect && this.atlas.isValid(node.preview)) {
        this.renderer.quad(node.previewRect, node.preview, node.cornerRadius, clipRect);
      }
      for (const tile of node.tiles) {
        if (isCurrentTile(tile, this.planner.detailScale) && this.atlas.isValid(tile.slot)) {
          this.renderer.quad(tile.rect, tile.slot, node.cornerRadius, clipRect);
        }
      }
    }
    this.renderer.draw(camera, cssWidth, cssHeight, dpr);
  }

  private fallbackToDom(reason: string): void {
    this.activeMode = 'dom';
    this.reason = reason;
    delete this.viewportEl.dataset.gpuActive;
    setBoundaryMeasureHook(undefined);
    for (const node of this.nodes.values()) {
      delete node.host.dataset.gpuSurfaceMode;
      const frameEl = node.host.closest<HTMLElement>('.frame');
      if (frameEl) delete frameEl.dataset.gpuBacked;
      Object.assign(node.surfaceElement.style, {
        position: '',
        left: '',
        top: '',
        width: `${node.rect.width}px`,
        height: ''
      });
      node.host.prepend(node.surfaceElement);
      this.pendingRegistrations.set(node.host, {
        id: node.id,
        frameType: node.frameType,
        host: node.host,
        frameEl: frameEl ?? node.host,
        surface: {
          host: node.surfaceElement,
          shadow: node.surfaceElement.shadowRoot!,
          root: node.surfaceElement.shadowRoot?.querySelector<HTMLElement>('.bp-shadow-root') ?? node.surfaceElement,
          body: node.surfaceElement.shadowRoot?.querySelector<HTMLElement>('.bp-shadow-body') ?? node.surfaceElement,
          compiled: {
            css: '',
            tokenCss: '',
            bodyHtml: '',
            fontFaces: [],
            targetBoundaryId: '',
            state: '',
            observedUses: [],
            brandMarks: []
          },
          ready: Promise.resolve()
        },
        rect: node.rect,
        cornerRadius: node.cornerRadius
      });
    }
    this.nodes.clear();
    this.grid.clear();
    this.canvas?.remove();
    this.canvas = undefined;
    this.atlas?.destroy();
    this.renderer?.destroy();
    this.resizeObserver?.disconnect();
    this.publishStatus();
    this.markInitialized();
    this.notifyModeChange();
    this.onFallbackCallback?.();
  }

  private publishStatus(): void {
    if (typeof window === 'undefined') return;
    window.__BLUEPRINT_RENDERER__ = {
      mode: this.activeMode,
      screens: this.activeMode === 'webgpu' ? this.nodes.size : this.pendingRegistrations.size,
      atlasLayers: this.atlas?.layerCount ?? 0,
      frameCount: this.frameNumber,
      reason: this.reason
    };
  }
}
