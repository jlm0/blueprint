import assert from 'node:assert/strict';
import test from 'node:test';
import { Atlas } from '../../src/app/gpu/atlas';
import { GpuCanvasBackend, type GpuCanvasControllerHost } from '../../src/app/gpu/backend';
import { detectGpuCanvasSupport } from '../../src/app/gpu/detect';
import { GpuPage, GpuPages, type GpuScreenNode } from '../../src/app/gpu/pages';
import { Planner, Rasterizer, THUMBNAIL_SCALE, selectTierScale } from '../../src/app/gpu/planner';
import { CompositeRenderer } from '../../src/app/gpu/renderer';
import { buildCompositeShaderSource } from '../../src/app/gpu/shaders';

import { Shelves } from '../../src/app/gpu/shelves';
import { SpatialGrid } from '../../src/app/gpu/spatial-grid';

function fakeGpuDevice() {
  let copies = 0;
  let draws = 0;
  const device = {
    limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    createTexture() {
      return {
        createView: () => ({}),
        destroy() {}
      };
    },
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createBindGroup: () => ({}),
    createBuffer: () => ({ destroy() {} }),
    createCommandEncoder() {
      return {
        copyTextureToTexture() {
          copies += 1;
        },
        beginRenderPass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            draw() {},
            end() {}
          };
        },
        finish: () => ({})
      };
    },
    queue: {
      submit() {},
      writeBuffer() {},
      drawElementImageToTexture() {
        draws += 1;
      }
    },
    destroy() {}
  } as unknown as GPUDevice;
  return { device, getCopies: () => copies, getDraws: () => draws };
}

function makeTestNode(id: string, page: GpuPage, width: number, height: number): GpuScreenNode {
  return {
    id,
    frameType: 'mobile',
    host: {} as HTMLElement,
    surfaceElement: {} as HTMLElement,
    rect: { x: 0, y: 0, width, height },
    cornerRadius: 0,
    page,
    pageX: 0,
    pageY: 0,
    solo: false,
    drawableDirty: true,
    wholeStale: false,
    targetScale: 1,
    slotScale: 0,
    slot: null,
    thumb: null,
    thumbAt: -Infinity,
    wholeDrawnAt: -Infinity,
    changedAt: 0,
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
}

test('detectGpuCanvasSupport respects renderer=dom override and non-browser environment', () => {
  const forcedDom = detectGpuCanvasSupport('?renderer=dom');
  assert.equal(forcedDom.supported, false);
  assert.equal(forcedDom.preference, 'dom');
  assert.equal(forcedDom.reason, 'forced-dom');

  const nodeEnv = detectGpuCanvasSupport('?renderer=gpu');
  assert.equal(nodeEnv.supported, false);
  assert.equal(nodeEnv.preference, 'gpu');
  assert.equal(nodeEnv.reason, 'no-window');
});

test('SpatialGrid queries overlapping items once and hitTests topmost first', () => {
  const grid = new SpatialGrid<{ id: string; rect: { x: number; y: number; width: number; height: number } }>(512);
  const first = { id: 'first', rect: { x: 0, y: 0, width: 800, height: 600 } };
  const second = { id: 'second', rect: { x: 100, y: 100, width: 300, height: 300 } };
  const far = { id: 'far', rect: { x: 4000, y: 4000, width: 200, height: 200 } };
  grid.insert(first);
  grid.insert(second);
  grid.insert(far);

  const visible = grid.query({ x: 400, y: 200, width: 600, height: 600 });
  assert.deepEqual(visible.map(item => item.id), ['first']);

  const hits = grid.hitTest(150, 150);
  assert.deepEqual(hits.map(item => item.id), ['second', 'first']);
});

test('Shelves packs variable rectangles efficiently and clears cleanly', () => {
  const shelves = new Shelves(256, 256, 1.5);
  const a = shelves.place(120, 60);
  const b = shelves.place(120, 50);
  const c = shelves.place(100, 60);
  assert.deepEqual(a, { x: 0, y: 0 });
  assert.deepEqual(b, { x: 120, y: 0 });
  assert.deepEqual(c, { x: 0, y: 60 });
  shelves.clear();
  assert.equal(shelves.filled, 0);
  assert.deepEqual(shelves.place(256, 256), { x: 0, y: 0 });
});

test('Atlas compacts full Layer 0 pinned thumbnails via GPU copy and rescues visible working slots during LRU recycle', () => {
  const { device, getCopies } = fakeGpuDevice();
  const kept = new Set<ReturnType<Atlas['allocate']>>();
  let activeThumb: ReturnType<Atlas['allocatePinned']> = null;
  const atlas = new Atlas(
    device,
    64,
    4,
    () => kept,
    () => (activeThumb ? [activeThumb] : [])
  );

  activeThumb = atlas.allocatePinned(20, 22);
  const staleThumb = atlas.allocatePinned(20, 22);
  assert.ok(activeThumb && staleThumb);
  const full1 = atlas.allocatePinned(60, 22);
  assert.ok(full1);
  // Filling remaining height (23 + 23 + 23 > 64) triggers compactPinned, reclaiming staleThumb's space!
  const reclaimed = atlas.allocatePinned(40, 22);
  assert.ok(reclaimed);
  assert.ok(atlas.isValid(activeThumb));
  assert.equal(atlas.isValid(staleThumb), false);
  assert.ok(getCopies() >= 1);

  const visibleSlot = atlas.allocate(50, 50);
  assert.ok(visibleSlot);
  kept.add(visibleSlot);
  atlas.nextFrame();
  // Exhaust working layers so LRU recycle triggers rescue of `visibleSlot`.
  for (let i = 0; i < 6; i += 1) {
    atlas.nextFrame();
    atlas.allocate(50, 50);
  }
  assert.ok(atlas.isValid(visibleSlot));
});

test('Planner selects 5 resolution tiers and plans solo-lifted 512px tiles under deep zoom', () => {
  assert.equal(selectTierScale(0.05), THUMBNAIL_SCALE);
  assert.equal(selectTierScale(0.25), 0.25);
  assert.equal(selectTierScale(0.38), 0.5);
  assert.equal(selectTierScale(1), 1);
  assert.equal(selectTierScale(2), 2);

  const { device } = fakeGpuDevice();
  const atlas = new Atlas(device, 2048, 4, () => []);
  const lifted: string[] = [];
  const planner = new Planner(atlas, node => {
    node.solo = true;
    lifted.push(node.id);
  });

  const page = { drawable: false, promotedFrame: -1 } as unknown as GpuPage;
  const node = makeTestNode('home', page, 1000, 1000);

  planner.plan([node], { x: 0, y: 0, width: 200, height: 200 }, 4, 1, false);
  assert.deepEqual(lifted, ['home']);
  assert.ok(planner.ordered[0]!.tiles.length >= 4);
  assert.ok(planner.ordered[0]!.tiles.every(tile => tile.scale === 4));
});

test('Atlas.allocate does not thrash layers already recycled within the same frame', () => {
  const { device, getCopies } = fakeGpuDevice();
  const kept = new Set<ReturnType<Atlas['allocate']>>();
  const atlas = new Atlas(device, 64, 3, () => kept);

  const slotA = atlas.allocate(60, 60);
  assert.ok(slotA);
  kept.add(slotA);
  atlas.nextFrame();

  // First allocation on a full frame recycles layer 1 into spare layer 2 (1 GPU copy batch).
  const firstFail = atlas.allocate(60, 60);
  assert.equal(firstFail, null);
  const copiesAfterFirst = getCopies();
  assert.equal(copiesAfterFirst, 1);

  // Another allocation in the same frame must not bounce kept slots back between layers.
  const secondFail = atlas.allocate(60, 60);
  assert.equal(secondFail, null);
  assert.equal(getCopies(), copiesAfterFirst);
  assert.ok(atlas.isValid(slotA));
});

test('Rasterizer steps down full working atlas slots without setting hadDrawFailure or spinning pending', () => {
  const { device, getDraws } = fakeGpuDevice();
  const kept: Array<ReturnType<Atlas['allocate']>> = [];
  const keptThumbs: Array<ReturnType<Atlas['allocatePinned']>> = [];
  const atlas = new Atlas(device, 128, 3, () => kept, () => keptThumbs);
  const rasterizer = new Rasterizer(device, atlas, { calls: 16, pixels: 4_000_000, ms: 50 });

  // Fill working layer 1 completely so 120x120 at 1x, 60x60 at 0.5x, and 30x30 at 0.25x cannot allocate there.
  const blocker = atlas.allocate(120, 120);
  assert.ok(blocker);
  kept.push(blocker);
  atlas.nextFrame();

  const page = {
    drawable: true,
    promotedFrame: 0,
    element: {} as HTMLElement,
    setDrawable(this: { drawable: boolean }, drawable: boolean) {
      this.drawable = drawable;
    }
  } as unknown as GpuPage;
  const node = makeTestNode('fallback-screen', page, 120, 120);
  node.targetScale = 1;

  const stats = rasterizer.rasterize([
    { page, nodes: [node], beforeNodes: [], previews: [], tiles: [], priority: 0 }
  ], 1, 100);

  assert.equal(stats.hadDrawFailure, false);
  assert.equal(stats.pending, 0);
  assert.equal(stats.rasterized, 1);
  assert.equal(node.slotScale, THUMBNAIL_SCALE);
  assert.ok(atlas.isValid(node.slot));
  assert.equal(page.drawable, false);
  assert.equal(getDraws(), 1);

  // Even when pinned Layer 0 is also completely saturated, Rasterizer stops without spinning.
  const tinyAtlasDevice = fakeGpuDevice();
  const tinyThumb: Array<ReturnType<Atlas['allocate']>> = [];
  const tinyAtlas = new Atlas(tinyAtlasDevice.device, 32, 3, () => tinyThumb, () => tinyThumb);
  const fullWork = tinyAtlas.allocate(28, 28);
  const fullPin = tinyAtlas.allocatePinned(28, 28);
  assert.ok(fullWork && fullPin);
  tinyThumb.push(fullWork, fullPin);
  tinyAtlas.nextFrame();

  const saturatedNode = makeTestNode('saturated', page, 120, 120);
  page.drawable = true;
  const saturatedStats = new Rasterizer(tinyAtlasDevice.device, tinyAtlas, { calls: 16, pixels: 4_000_000, ms: 50 }).rasterize([
    { page, nodes: [saturatedNode], beforeNodes: [], previews: [], tiles: [], priority: 0 }
  ], 1, 100);

  assert.equal(saturatedStats.hadDrawFailure, false);
  assert.equal(saturatedStats.pending, 0);
  assert.equal(saturatedNode.slot, null);
});

test('Rasterizer skips secondary thumb capture when skipThumbs is enabled', () => {
  const { device, getDraws } = fakeGpuDevice();
  const atlas = new Atlas(device, 256, 4, () => [], () => []);
  const rasterizer = new Rasterizer(device, atlas, { calls: 16, pixels: 4_000_000, ms: 50 });
  const page = {
    drawable: true,
    promotedFrame: 0,
    element: {} as HTMLElement,
    setDrawable(this: { drawable: boolean }, drawable: boolean) {
      this.drawable = drawable;
    }
  } as unknown as GpuPage;
  const node = makeTestNode('main-only', page, 100, 100);
  node.targetScale = 1;

  const stats = rasterizer.rasterize(
    [{ page, nodes: [node], beforeNodes: [], previews: [], tiles: [], priority: 0 }],
    1,
    100,
    { skipThumbs: true }
  );

  assert.equal(stats.calls, 1);
  assert.equal(getDraws(), 1);
  assert.ok(atlas.isValid(node.slot));
  assert.equal(node.thumb, null);
});

test('Rasterizer batches shared macro-page nodes into one uncropped draw and slices shared slots safely', () => {
  const prevDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document: unknown }).document = {
    createElement: () => ({
      dataset: {},
      style: {},
      setAttribute() {},
      removeAttribute() {},
      append() {},
      remove() {}
    })
  };
  try {
    const { device, getDraws } = fakeGpuDevice();
    const atlas = new Atlas(device, 2048, 4, () => [], () => []);
    const rasterizer = new Rasterizer(device, atlas, { calls: 12, pixels: 24_000_000, ms: 50 });
    const fakeCanvas = { append() {} } as unknown as HTMLCanvasElement;
    const pages = new GpuPages(fakeCanvas, 1024);

    const mkNode = (id: string, width: number, height: number): GpuScreenNode => {
      const surfaceHost = { style: {} as Record<string, string> } as unknown as HTMLElement;
      const placement = pages.placeElement(surfaceHost, width, height);
      const node = makeTestNode(id, placement.page, width, height);
      node.pageX = placement.x;
      node.pageY = placement.y;
      node.targetScale = 1;
      pages.join(node);
      return node;
    };
    const a = mkNode('a', 300, 400);
    const b = mkNode('b', 300, 400);
    a.page.setDrawable(true, 0);

    const stats = rasterizer.rasterize(
      [{ page: a.page, nodes: [a, b], beforeNodes: [], previews: [], tiles: [], priority: 0 }],
      1,
      100,
      { pages, skipThumbs: true }
    );

    assert.equal(stats.calls, 1);
    assert.equal(getDraws(), 1);
    assert.equal(a.slot?.shared, true);
    assert.equal(b.slot?.shared, true);
    assert.equal(a.slot?.layer, b.slot?.layer);
    assert.equal(a.page.drawable, false);

    // Subsequent dirty redraw of node `a` must allocate its own slot instead of mutating shared page slice.
    const sharedLayerSlot = a.slot;
    a.drawableDirty = true;
    a.page.setDrawable(true, 1);
    rasterizer.rasterize(
      [{ page: a.page, nodes: [a], beforeNodes: [], previews: [], tiles: [], priority: 0 }],
      2,
      200,
      { pages, skipThumbs: true }
    );
    assert.notEqual(a.slot, sharedLayerSlot);
  } finally {
    (globalThis as { document?: unknown }).document = prevDocument;
  }
});

test('GpuCanvasBackend settles initializing state, notifies mode changes, parks unused pages, and hit-tests in O(1)', async () => {
  const noopController: GpuCanvasControllerHost = {
    view: { x: 0, y: 0, s: 1 },
    gesturing: () => false,
    viewportSize: () => ({ width: 800, height: 600 }),
    onViewChange: () => () => undefined,
    onViewSettled: () => () => undefined
  };

  // DOM fallback settles `initializing` immediately.
  const domBackend = new GpuCanvasBackend({} as HTMLElement, noopController);
  assert.equal(domBackend.initializing, true);
  await domBackend.init();
  assert.equal(domBackend.initializing, false);
  await domBackend.whenInitialized();
  assert.equal(domBackend.mode, 'dom');
  assert.equal(domBackend.hitTestHost(10, 10), undefined);

  // Mocked Chrome 156 WebGPU environment exercises `onModeChange`, `hitTestHost`, and `parkUnusedPages`.
  const prevWindow = globalThis.window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevHtmlCanvas = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
  const prevGpuQueue = (globalThis as { GPUQueue?: unknown }).GPUQueue;
  const prevShaderStage = (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage;
  const prevBufferUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
  const { device } = fakeGpuDevice();
  const rafQueue: Array<() => void> = [];
  const fakeEl = () => ({
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    isConnected: true,
    clientWidth: 800,
    clientHeight: 600,
    setAttribute() {},
    removeAttribute() {},
    prepend() {},
    append() {},
    remove() {},
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 })
  });
  class FakeCanvas {}
  Object.defineProperty(FakeCanvas.prototype, 'requestPaint', { value() {} });
  Object.defineProperty(FakeCanvas.prototype, 'content', { value: '', writable: true });
  class FakeQueue {}
  Object.defineProperty(FakeQueue.prototype, 'drawElementImageToTexture', { value() {} });
  const fakeCanvasEl = {
    ...fakeEl(),
    width: 800,
    height: 600,
    requestPaint() {},
    getContext: () => ({ configure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) })
  };
  Object.assign(globalThis, {
    window: {
      isSecureContext: true,
      devicePixelRatio: 1,
      requestAnimationFrame: (cb: () => void) => rafQueue.push(cb),
      setTimeout,
      clearTimeout
    },
    document: {
      documentElement: { dataset: {} },
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvasEl : fakeEl())
    },
    HTMLCanvasElement: FakeCanvas,
    GPUQueue: FakeQueue,
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2 },
    GPUBufferUsage: { UNIFORM: 64, VERTEX: 32, COPY_DST: 8 }
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async () => ({ requestDevice: async () => device })
      }
    }
  });
  try {
    const modeEvents: Array<'webgpu' | 'dom'> = [];
    const webgpuController = { ...noopController };
    const backend = new GpuCanvasBackend(fakeEl() as unknown as HTMLElement, webgpuController);
    const unsub = backend.onModeChange(mode => modeEvents.push(mode));
    await backend.init();
    assert.equal(backend.initializing, false);
    assert.equal(backend.mode, 'webgpu');
    assert.deepEqual(modeEvents, ['webgpu']);

    const screenHost = fakeEl() as unknown as HTMLElement;
    const frameEl = fakeEl() as unknown as HTMLElement;
    const surfaceHost = fakeEl() as unknown as HTMLElement;
    backend.registerScreen({
      id: 'home',
      frameType: 'mobile',
      host: screenHost,
      frameEl,
      surface: { host: surfaceHost } as unknown as import('../../src/app/shadow-surface').PrototypeShadowSurface,
      rect: { x: 100, y: 100, width: 393, height: 852 },
      cornerRadius: 55
    });
    assert.equal(backend.hitTestHost(150, 200), screenHost);
    assert.equal(backend.hitTestHost(10, 10), undefined);

    // Promote page on frame 1 (rAF -> requestPaint -> onpaint), then pan offscreen so page parks automatically.
    rafQueue.shift()?.();
    const pages = [...((backend as unknown as { pages: { all: () => Iterable<GpuPage> } }).pages.all())];
    assert.equal(pages.some(page => page.drawable), true);
    (fakeCanvasEl as unknown as { onpaint?: () => void }).onpaint?.();
    webgpuController.view = { x: -5000, y: -5000, s: 1 };
    rafQueue.shift()?.();
    assert.equal(pages.some(page => page.drawable), false);

    // Spurious canvas.onpaint without a preceding requestPaint must not render.
    const framesBefore = window.__BLUEPRINT_RENDERER__?.frameCount ?? 0;
    (fakeCanvasEl as unknown as { onpaint?: () => void }).onpaint?.();
    assert.equal(window.__BLUEPRINT_RENDERER__?.frameCount, framesBefore);
    unsub();
  } finally {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      HTMLCanvasElement: prevHtmlCanvas,
      GPUQueue: prevGpuQueue,
      GPUShaderStage: prevShaderStage,
      GPUBufferUsage: prevBufferUsage
    });
    if (prevNavigatorDesc) Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
  }
});

test('GpuCanvasBackend composites camera updates in a microtask before rAF and CompositeRenderer writes clipRect', async () => {
  const prevWindow = globalThis.window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevHtmlCanvas = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
  const prevGpuQueue = (globalThis as { GPUQueue?: unknown }).GPUQueue;
  const prevShaderStage = (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage;
  const prevBufferUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
  const { device } = fakeGpuDevice();
  let submits = 0;
  let lastWrittenFloats: Float32Array | undefined;
  device.queue.submit = () => { submits += 1; };
  device.queue.writeBuffer = (_buffer: GPUBuffer, _offset: number, data: ArrayBufferView | ArrayBuffer, dataOffset = 0, size?: number) => {
    if (data instanceof Float32Array && data.length > 28) {
      lastWrittenFloats = data.slice(dataOffset, dataOffset + (size ?? data.length));
    }
  };

  const rafQueue: Array<() => void> = [];
  let viewListener: (() => void) | undefined;
  let requestPaintCount = 0;
  const fakeEl = () => ({
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    isConnected: true,
    hidden: false,
    clientWidth: 800,
    clientHeight: 600,
    setAttribute() {},
    removeAttribute() {},
    prepend() {},
    append() {},
    remove() {},
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 })
  });
  class FakeCanvas {}
  Object.defineProperty(FakeCanvas.prototype, 'requestPaint', { value() {} });
  Object.defineProperty(FakeCanvas.prototype, 'content', { value: '', writable: true });
  class FakeQueue {}
  Object.defineProperty(FakeQueue.prototype, 'drawElementImageToTexture', { value() {} });
  const fakeCanvasEl = {
    ...fakeEl(),
    width: 800,
    height: 600,
    requestPaint() { requestPaintCount += 1; },
    getContext: () => ({ configure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) })
  };
  Object.assign(globalThis, {
    window: {
      isSecureContext: true,
      devicePixelRatio: 1,
      requestAnimationFrame: (cb: () => void) => rafQueue.push(cb),
      setTimeout,
      clearTimeout
    },
    document: {
      documentElement: { dataset: {} },
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvasEl : fakeEl())
    },
    HTMLCanvasElement: FakeCanvas,
    GPUQueue: FakeQueue,
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2 },
    GPUBufferUsage: { UNIFORM: 64, VERTEX: 32, COPY_DST: 8 }
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async () => ({ requestDevice: async () => device })
      }
    }
  });
  try {
    let gesturing = true;
    const controller = {
      view: { x: 0, y: 0, s: 1 },
      gesturing: () => gesturing,
      viewportSize: () => ({ width: 800, height: 600 }),
      onViewChange: (listener: () => void) => {
        viewListener = listener;
        return () => undefined;
      },
      onViewSettled: () => () => undefined
    };
    const backend = new GpuCanvasBackend(fakeEl() as unknown as HTMLElement, controller);
    await backend.init();
    backend.registerScreen({
      id: 'web',
      frameType: 'desktop',
      host: fakeEl() as unknown as HTMLElement,
      frameEl: fakeEl() as unknown as HTMLElement,
      surface: { host: fakeEl() as unknown as HTMLElement } as unknown as import('../../src/app/shadow-surface').PrototypeShadowSurface,
      rect: { x: 100, y: 148, width: 1440, height: 900 },
      cornerRadius: 10
    });

    const submitsBefore = submits;
    controller.view = { x: -40, y: -20, s: 1.5 };
    viewListener?.();
    await Promise.resolve();
    assert.ok(submits > submitsBefore, 'onViewChange should composite synchronously via microtask before next rAF');
    // Desktop window bezel + clipped quad should both have been submitted, with windowRect [100, 100, 1440, 948] in quad uvB (floats 12..15).
    assert.ok(lastWrittenFloats && lastWrittenFloats.length >= 40);
    assert.deepEqual(Array.from(lastWrittenFloats.slice(32, 36)), [100, 100, 1440, 948]);

    // Non-gesturing renderFrame(false) should composite immediately before calling requestPaint().
    gesturing = false;
    const submitsBeforePaintReq = submits;
    rafQueue.shift()?.();
    assert.ok(requestPaintCount >= 1);
    assert.ok(submits > submitsBeforePaintReq, 'renderFrame(false) should composite before awaiting canvas.onpaint');

    // Direct renderer & shader checks for quad clipRect and compareQuad clipTopInset.
    const renderer = new CompositeRenderer(
      device,
      { getCurrentTexture: () => ({ createView: () => ({}) }) } as unknown as GPUCanvasContext,
      'bgra8unorm',
      new Atlas(device, 128, 3, () => []),
      [0, 0, 0, 1]
    );
    renderer.begin();
    renderer.quad({ x: 10, y: 20, width: 100, height: 100 }, null, 55, { x: 0, y: 0, width: 393, height: 852 });
    const fakeSlot = { layer: 1, generation: 1, x: 0, y: 0, width: 10, height: 10, shared: false };
    renderer.compareQuad({ x: 10, y: 58, width: 1440, height: 900 }, fakeSlot, fakeSlot, 'wipe', 0.5, 10, 48);
    renderer.draw({ originX: 0, originY: 0, zoom: 1 }, 800, 600, 1);
    assert.deepEqual(Array.from(lastWrittenFloats.slice(12, 16)), [0, 0, 393, 852]);
    assert.equal(lastWrittenFloats[30], 48);
    const shader = buildCompositeShaderSource();
    assert.match(shader, /let hasClip = instance\.uvB\.z > 0\.0 && instance\.uvB\.w > 0\.0;/);
    assert.match(shader, /let clipOrigin = vec2f\(instance\.rect\.x, instance\.rect\.y - instance\.info\.z\);/);
  } finally {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      HTMLCanvasElement: prevHtmlCanvas,
      GPUQueue: prevGpuQueue,
      GPUShaderStage: prevShaderStage,
      GPUBufferUsage: prevBufferUsage
    });
    if (prevNavigatorDesc) Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
  }
});
