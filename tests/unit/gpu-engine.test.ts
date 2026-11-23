import assert from 'node:assert/strict';
import test from 'node:test';
import { Atlas } from '../../src/app/gpu/atlas';
import { detectGpuCanvasSupport } from '../../src/app/gpu/detect';
import { Planner, THUMBNAIL_SCALE, selectTierScale } from '../../src/app/gpu/planner';
import { Shelves } from '../../src/app/gpu/shelves';
import { SpatialGrid } from '../../src/app/gpu/spatial-grid';
import type { GpuPage, GpuScreenNode } from '../../src/app/gpu/pages';

function fakeGpuDevice() {
  let copies = 0;
  const device = {
    createTexture() {
      return {
        createView: () => ({}),
        destroy() {}
      };
    },
    createCommandEncoder() {
      return {
        copyTextureToTexture() {
          copies += 1;
        },
        finish: () => ({})
      };
    },
    queue: {
      submit() {}
    }
  } as unknown as GPUDevice;
  return { device, getCopies: () => copies };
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

test('Planner selects 4 resolution tiers and plans solo-lifted 512px tiles under deep zoom', () => {
  assert.equal(selectTierScale(0.05), THUMBNAIL_SCALE);
  assert.equal(selectTierScale(0.25), 0.25);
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
  const node = {
    id: 'home',
    host: {} as HTMLElement,
    surfaceElement: {} as HTMLElement,
    rect: { x: 0, y: 0, width: 1000, height: 1000 },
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
  } satisfies GpuScreenNode;

  planner.plan([node], { x: 0, y: 0, width: 200, height: 200 }, 4, 1, false);
  assert.deepEqual(lifted, ['home']);
  assert.ok(planner.ordered[0]!.tiles.length >= 4);
  assert.ok(planner.ordered[0]!.tiles.every(tile => tile.scale === 4));
});
