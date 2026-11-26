import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import { createCanvasController, GESTURE_IDLE_MS } from '../../src/app/canvas-controller';
import { computeFrameHeadMetrics } from '../../src/app/chrome';

const viewportWidth = 1200;
const viewportHeight = 800;

function controller(listeners: Record<string, (event: unknown) => void> = {}) {
  const viewport = {
    clientWidth: viewportWidth,
    clientHeight: viewportHeight,
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners[type] = listener;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0 })
  };
  const world = { style: { transform: '', setProperty() {} } };
  return createCanvasController({
    viewport: viewport as unknown as HTMLElement,
    world: world as unknown as HTMLElement
  });
}

function frame(left: number, top: number, width: number, height: number): HTMLElement {
  return { style: { left: `${left}px`, top: `${top}px` }, offsetWidth: width, offsetHeight: height } as unknown as HTMLElement;
}

describe('Blueprint canvas fit', () => {
  before(() => {
    Object.assign(globalThis, { window: { addEventListener() {} } });
  });

  it('top-aligns a tall screen below the board origin at the readable scale', () => {
    const canvas = controller();
    const top = 4200;
    canvas.fitTo([frame(1000, top, 1440, 6200)]);

    assert.equal(canvas.view.s, 0.55);
    assert.ok(Math.abs(canvas.view.y + top * canvas.view.s - (24 + 82 * canvas.view.s)) < 0.001);
  });

  it('centres a wide but short screen below the board origin at the readable scale', () => {
    const canvas = controller();
    const top = 2000;
    const height = 844;
    canvas.fitTo([0, 450, 900, 1350, 1800, 2250].map(left => frame(left, top, 390, height)));

    assert.equal(canvas.view.s, 0.55);
    const frameCentre = canvas.view.y + (top + height / 2) * canvas.view.s;
    assert.ok(Math.abs(frameCentre - (viewportHeight / 2 + 24)) < 0.001);
  });

  it('tells each view listener about a view change until it unsubscribes', () => {
    const canvas = controller();
    const scales: number[] = [];
    const unsubscribe = canvas.onViewChange(view => scales.push(view.s));
    canvas.setView({ x: 10, y: 20, s: 0.4 });
    unsubscribe();
    canvas.setView({ x: 0, y: 0, s: 0.9 });

    assert.deepEqual(scales, [0.4]);
  });

  it('reports a wheel gesture as active until it settles', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const listeners: Record<string, (event: unknown) => void> = {};
      const canvas = controller(listeners);
      assert.equal(canvas.gesturing(), false);
      listeners.wheel({ ctrlKey: false, deltaY: 40, deltaX: 0, clientX: 600, clientY: 400, preventDefault() {} });
      assert.equal(canvas.gesturing(), true);
      mock.timers.tick(GESTURE_IDLE_MS);
      assert.equal(canvas.gesturing(), false);
      canvas.setView({ x: 0, y: 0, s: 0.5 });
      assert.equal(canvas.gesturing(), false);
    } finally {
      mock.timers.reset();
    }
  });

  it('settles a continuous gesture at least every 500 ms and keeps it active until it is idle', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const listeners: Record<string, (event: unknown) => void> = {};
      const canvas = controller(listeners);
      const settled: Array<{ x: number; gesturing: boolean }> = [];
      canvas.onViewSettled(view => settled.push({ x: view.x, gesturing: canvas.gesturing() }));
      const wheel = { ctrlKey: false, deltaY: 0, deltaX: -5, clientX: 600, clientY: 400, preventDefault() {} };
      for (let elapsed = 0; elapsed < 1200; elapsed += 50) {
        listeners.wheel(wheel);
        mock.timers.tick(50);
      }

      assert.deepEqual(settled.map(entry => entry.gesturing), [true, true]);
      assert.ok(settled[0].x < settled[1].x, 'Each forced settle should carry the current view');
      mock.timers.tick(GESTURE_IDLE_MS);
      assert.deepEqual(settled.map(entry => entry.gesturing), [true, true, false]);
      mock.timers.tick(1000);
      assert.equal(settled.length, 3);
    } finally {
      mock.timers.reset();
    }
  });

  it('settles a wheel zoom once, after the gesture is idle, and a set view at once', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const listeners: Record<string, (event: unknown) => void> = {};
      const canvas = controller(listeners);
      const changed: number[] = [];
      const settled: number[] = [];
      canvas.onViewChange(view => changed.push(view.s));
      canvas.onViewSettled(view => settled.push(view.s));
      const wheel = { ctrlKey: true, deltaY: -10, deltaX: 0, clientX: 600, clientY: 400, preventDefault() {} };
      listeners.wheel(wheel);
      mock.timers.tick(GESTURE_IDLE_MS - 1);
      listeners.wheel(wheel);
      mock.timers.tick(GESTURE_IDLE_MS - 1);

      assert.equal(changed.length, 2);
      assert.deepEqual(settled, []);
      mock.timers.tick(1);
      assert.deepEqual(settled, [canvas.view.s]);

      canvas.setView({ x: 0, y: 0, s: 0.5 });
      assert.deepEqual(settled, [changed[1], 0.5]);
      mock.timers.tick(GESTURE_IDLE_MS);
      assert.equal(settled.length, 2);
    } finally {
      mock.timers.reset();
    }
  });

  it('normalizes wheel deltaMode line and page units', () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const canvas = controller(listeners);
    canvas.setView({ x: 0, y: 0, s: 1 });
    listeners.wheel({ ctrlKey: false, deltaMode: 1, deltaX: 2, deltaY: 3, clientX: 0, clientY: 0, preventDefault() {} });
    assert.deepEqual(canvas.snapshot(), { x: -32, y: -48, s: 1 });

    listeners.wheel({ ctrlKey: false, deltaMode: 2, deltaX: 0, deltaY: 1, clientX: 0, clientY: 0, preventDefault() {} });
    assert.deepEqual(canvas.snapshot(), { x: -32, y: -48 - viewportHeight, s: 1 });
  });

  it('ignores Space keydown on focused buttons and resets pan state on blur', () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const windowListeners: Record<string, (event: unknown) => void> = {};
    const classSet = new Set<string>();
    const prevWindow = globalThis.window;
    const prevDocument = (globalThis as { document?: unknown }).document;
    const prevElement = (globalThis as { Element?: unknown }).Element;
    class FakeElement {
      closest(selector: string): FakeElement | null {
        return selector.includes('button') ? this : null;
      }
    }
    Object.assign(globalThis, {
      Element: FakeElement,
      window: {
        addEventListener(type: string, fn: (event: unknown) => void) {
          windowListeners[type] = fn;
        }
      },
      document: {
        activeElement: null as FakeElement | null,
        addEventListener() {}
      }
    });
    try {
      const viewport = {
        clientWidth: viewportWidth,
        clientHeight: viewportHeight,
        hidden: false,
        classList: {
          add: (name: string) => classSet.add(name),
          remove: (name: string) => classSet.delete(name)
        },
        addEventListener(type: string, listener: (event: unknown) => void) {
          listeners[type] = listener;
        },
        getBoundingClientRect: () => ({ left: 0, top: 0 })
      };
      const world = { style: { transform: '', setProperty() {} } };
      createCanvasController({
        viewport: viewport as unknown as HTMLElement,
        world: world as unknown as HTMLElement
      });
      const fakeButton = new FakeElement();
      let prevented = false;
      (globalThis.document as unknown as { activeElement: FakeElement | null }).activeElement = fakeButton;
      windowListeners.keydown({
        code: 'Space',
        target: fakeButton,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault() {
          prevented = true;
        }
      });
      assert.equal(prevented, false);
      assert.equal(classSet.has('pan-ready'), false);

      (globalThis.document as unknown as { activeElement: FakeElement | null }).activeElement = null;
      windowListeners.keydown({
        code: 'Space',
        target: viewport,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault() {
          prevented = true;
        }
      });
      assert.equal(prevented, true);
      assert.equal(classSet.has('pan-ready'), true);
      windowListeners.blur({});
      assert.equal(classSet.has('pan-ready'), false);
    } finally {
      Object.assign(globalThis, { window: prevWindow, document: prevDocument, Element: prevElement });
    }
  });

  it('fits wide boards below readableScale when overview mode is enabled and interrupts flyTo on wheel', () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    let nextRafId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    const cancelled: number[] = [];
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    Object.assign(globalThis, {
      requestAnimationFrame(cb: FrameRequestCallback) {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame(id: number) {
        cancelled.push(id);
        rafQueue.delete(id);
      }
    });
    try {
      const canvas = controller(listeners);
      const wideFrames = [0, 1000, 2000, 3000, 4000, 5000].map(left => frame(left, 0, 800, 900));
      canvas.fitTo(wideFrames, { overview: true });
      assert.ok(canvas.view.s < 0.55, `Expected overview scale < 0.55, got ${canvas.view.s}`);

      canvas.flyTo({ x: 100, y: 200, s: 1 }, { durationMs: 300 });
      assert.ok(rafQueue.size > 0);
      listeners.wheel({ ctrlKey: false, deltaX: 10, deltaY: 0, clientX: 0, clientY: 0, preventDefault() {} });
      assert.ok(cancelled.length > 0);
      assert.equal(rafQueue.size, 0);
    } finally {
      Object.assign(globalThis, { requestAnimationFrame: prevRaf, cancelAnimationFrame: prevCancelRaf });
    }
  });

  it('keeps screen label screen-space scale steady across zoom-out and zoom-in with smooth density transitions', () => {
    for (const scale of [0.35, 0.55, 0.8, 1, 1.5, 2.5, 8, 16]) {
      const { headScale } = computeFrameHeadMetrics(scale, 393);
      assert.ok(
        Math.abs(scale * headScale - 0.8) < 0.005,
        `Expected constant 0.8 screen-space scale at zoom ${scale}, got ${scale * headScale}`
      );
    }
    // Zooming out past 33% clamps at the 2.4x world cap, while deep zoom-in retains 4-decimal precision.
    assert.equal(computeFrameHeadMetrics(0.15, 1440).headScale, 2.4);
    assert.equal(computeFrameHeadMetrics(16, 393).headScale, 0.05);

    // Density thresholds: compact below 190px projected width, hidden below 44px projected width.
    assert.equal(computeFrameHeadMetrics(0.55, 393).density, 'full');
    assert.equal(computeFrameHeadMetrics(0.33, 393).density, 'compact');
    assert.equal(computeFrameHeadMetrics(0.12, 393).density, 'compact');
    assert.equal(computeFrameHeadMetrics(0.10, 393).density, 'hidden');
    assert.equal(computeFrameHeadMetrics(0.20, 1440).density, 'full');
    assert.equal(computeFrameHeadMetrics(0.06, 1440).density, 'compact');
    assert.equal(computeFrameHeadMetrics(0.02, 1440).density, 'hidden');
  });
});
