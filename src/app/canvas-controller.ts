export interface CanvasView {
  x: number;
  y: number;
  s: number;
}

export interface FitOptions {
  readonly animate?: boolean;
  readonly overview?: boolean;
  readonly durationMs?: number;
  readonly padding?: number;
}

export interface FlyToOptions {
  readonly durationMs?: number;
}

export interface CanvasRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasController {
  view: CanvasView;
  apply: () => void;
  zoomAt: (cx: number, cy: number, factor: number) => void;
  zoomToScale: (scale: number, options?: FlyToOptions) => void;
  panBy: (dx: number, dy: number) => void;
  flyTo: (target: CanvasView, options?: FlyToOptions) => void;
  fitTo: (elements: HTMLElement[], options?: FitOptions) => void;
  fitRects: (rects: readonly CanvasRect[], options?: FitOptions) => void;
  viewportSize: () => { width: number; height: number };
  cancelAnimation: () => void;
  makeDraggable: (element: HTMLElement, handle: HTMLElement) => void;
  configure: (nextOptions?: Partial<CanvasOptions>) => CanvasController;
  snapshot: () => CanvasView;
  setView: (nextView: CanvasView) => void;
  onViewChange: (listener: (view: Readonly<CanvasView>) => void) => () => void;
  onViewSettled: (listener: (view: Readonly<CanvasView>) => void) => () => void;
  gesturing: () => boolean;
}

export const GESTURE_IDLE_MS = 120;
const GESTURE_SETTLE_MAX_MS = 500;
const GRID_MINOR_WORLD_PX = 26;
const GRID_MAJOR_MULTIPLIER = 5;

export interface CanvasOptions {
  minScale: number;
  maxScale: number;
  readableScale: number;
  fallbackWidth: number;
  fallbackHeight: number;
  beforeWheel?: (event: WheelEvent) => boolean | void;
}

interface CreateCanvasOptions extends Partial<CanvasOptions> {
  viewport: HTMLElement;
  world: HTMLElement;
}

interface SafariGestureEvent extends Event {
  readonly scale: number;
  readonly clientX?: number;
  readonly clientY?: number;
}

function isInteractiveSpaceTarget(target: EventTarget | null | undefined): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return Boolean(target.closest('button, a, input, textarea, select, [role="button"], [role="link"], [contenteditable]'));
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function createCanvasController({
  viewport,
  world,
  minScale = 0.08,
  maxScale = 3,
  readableScale = 0.55,
  fallbackWidth = 400,
  fallbackHeight = 200,
  beforeWheel
}: CreateCanvasOptions): CanvasController {
  const options: CanvasOptions = {
    minScale,
    maxScale,
    readableScale,
    fallbackWidth,
    fallbackHeight,
    beforeWheel
  };
  const view: CanvasView = { x: 0, y: 0, s: 1 };
  const viewListeners = new Set<(view: Readonly<CanvasView>) => void>();
  const settledListeners = new Set<(view: Readonly<CanvasView>) => void>();
  const activeTouches = new Map<number, { x: number; y: number }>();
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let forcedSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let flyRaf: number | undefined;
  let lastGridScale = Number.NaN;
  let spaceHeld = false;
  let lastTouchPair: { mx: number; my: number; dist: number } | undefined;
  let lastGestureScale = 1;
  let cachedBounds = {
    left: 0,
    top: 0,
    width: viewport.clientWidth || 0,
    height: viewport.clientHeight || 0
  };

  function refreshBounds(): void {
    const rect = viewport.getBoundingClientRect();
    const rectWidth = 'width' in rect && typeof rect.width === 'number' ? rect.width : 0;
    const rectHeight = 'height' in rect && typeof rect.height === 'number' ? rect.height : 0;
    cachedBounds = {
      left: rect.left,
      top: rect.top,
      width: rectWidth || viewport.clientWidth || (typeof window !== 'undefined' && 'innerWidth' in window ? window.innerWidth : 0),
      height: rectHeight || viewport.clientHeight || (typeof window !== 'undefined' && 'innerHeight' in window ? window.innerHeight : 0)
    };
  }

  function currentBounds(): { left: number; top: number; width: number; height: number } {
    if (cachedBounds.width <= 0 || cachedBounds.height <= 0) refreshBounds();
    return cachedBounds;
  }

  function viewportSize(): { width: number; height: number } {
    const bounds = currentBounds();
    return { width: bounds.width, height: bounds.height };
  }

  if (typeof ResizeObserver === 'function' && typeof Element !== 'undefined' && viewport instanceof Element) {
    const resizeObserver = new ResizeObserver(() => refreshBounds());
    resizeObserver.observe(viewport);
  }
  window.addEventListener('resize', refreshBounds);

  function syncViewportGrid(): void {
    if (viewport.dataset?.gpuActive === 'true') return;
    const style = viewport.style;
    if (!style) return;
    let minor = GRID_MINOR_WORLD_PX * view.s;
    while (minor > 0 && minor < 12) minor *= 2;
    while (minor > 56) minor /= 2;
    if (!Number.isFinite(minor) || minor <= 0) minor = GRID_MINOR_WORLD_PX;
    const major = minor * GRID_MAJOR_MULTIPLIER;
    if (view.s !== lastGridScale) {
      lastGridScale = view.s;
      const minorSize = `${minor}px ${minor}px`;
      const majorSize = `${major}px ${major}px`;
      style.backgroundSize = `${minorSize}, ${minorSize}, ${majorSize}, ${majorSize}`;
    }
    const posX = `${Math.round((((view.x % major) + major) % major) * 100) / 100}px`;
    const posY = `${Math.round((((view.y % major) + major) % major) * 100) / 100}px`;
    style.backgroundPosition = `${posX} ${posY}, ${posX} ${posY}, ${posX} ${posY}, ${posX} ${posY}`;
  }

  function writeTransform(): void {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
    syncViewportGrid();
  }

  function apply(): void {
    writeTransform();
    for (const listener of viewListeners) listener(view);
    settle();
  }

  function applyGesture(): void {
    if (viewport.dataset) viewport.dataset.gesturing = 'true';
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, GESTURE_IDLE_MS);
    forcedSettleTimer ??= setTimeout(settleDuringGesture, GESTURE_SETTLE_MAX_MS);
    writeTransform();
    for (const listener of viewListeners) listener(view);
  }

  function cancelAnimation(): void {
    if (flyRaf !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(flyRaf);
    }
    flyRaf = undefined;
  }

  function settleDuringGesture(): void {
    forcedSettleTimer = setTimeout(settleDuringGesture, GESTURE_SETTLE_MAX_MS);
    for (const listener of settledListeners) listener(view);
  }

  function settle(): void {
    if (viewport.dataset) delete viewport.dataset.gesturing;
    clearTimeout(settleTimer);
    clearTimeout(forcedSettleTimer);
    settleTimer = undefined;
    forcedSettleTimer = undefined;
    for (const listener of settledListeners) listener(view);
  }

  function subscribe(listeners: Set<(view: Readonly<CanvasView>) => void>, listener: (view: Readonly<CanvasView>) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  const onViewChange = (listener: (view: Readonly<CanvasView>) => void): (() => void) => subscribe(viewListeners, listener);
  const onViewSettled = (listener: (view: Readonly<CanvasView>) => void): (() => void) => subscribe(settledListeners, listener);
  const gesturing = (): boolean => settleTimer !== undefined;

  function zoomGesture(cx: number, cy: number, factor: number): void {
    scaleAround(cx, cy, factor);
    applyGesture();
  }

  function scaleAround(cx: number, cy: number, factor: number): void {
    const scale = Math.min(options.maxScale, Math.max(options.minScale, view.s * factor));
    const ratio = scale / view.s;
    view.x = cx - (cx - view.x) * ratio;
    view.y = cy - (cy - view.y) * ratio;
    view.s = scale;
  }

  function zoomAt(cx: number, cy: number, factor: number): void {
    cancelAnimation();
    scaleAround(cx, cy, factor);
    apply();
  }

  function panBy(dx: number, dy: number): void {
    cancelAnimation();
    view.x += dx;
    view.y += dy;
    apply();
  }

  function flyTo(target: CanvasView, flyOptions?: FlyToOptions): void {
    cancelAnimation();
    const targetScale = Math.min(options.maxScale, Math.max(options.minScale, target.s));
    const durationMs = flyOptions?.durationMs ?? 280;
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function' || durationMs <= 0) {
      view.x = target.x;
      view.y = target.y;
      view.s = targetScale;
      apply();
      return;
    }

    const { width: vw, height: vh } = viewportSize();
    const vcx = vw / 2;
    const vcy = vh / 2;
    const startScale = view.s;
    const wx0 = (vcx - view.x) / startScale;
    const wy0 = (vcy - view.y) / startScale;
    const wx1 = (vcx - target.x) / targetScale;
    const wy1 = (vcy - target.y) / targetScale;
    const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const step = (now: number): void => {
      const elapsed = now - startTime;
      const rawT = Math.min(1, Math.max(0, elapsed / durationMs));
      const ease = 1 - Math.pow(1 - rawT, 3);
      const nextScale = startScale * Math.pow(targetScale / startScale, ease);
      const wx = wx0 + (wx1 - wx0) * ease;
      const wy = wy0 + (wy1 - wy0) * ease;
      view.s = nextScale;
      view.x = vcx - wx * nextScale;
      view.y = vcy - wy * nextScale;
      if (rawT >= 1) {
        flyRaf = undefined;
        apply();
        return;
      }
      applyGesture();
      flyRaf = requestAnimationFrame(step);
    };

    flyRaf = requestAnimationFrame(step);
  }

  function zoomToScale(targetScale: number, flyOptions?: FlyToOptions): void {
    const clamped = Math.min(options.maxScale, Math.max(options.minScale, targetScale));
    const { width: vw, height: vh } = viewportSize();
    const cx = vw / 2;
    const cy = vh / 2;
    const ratio = clamped / view.s;
    const target: CanvasView = {
      x: cx - (cx - view.x) * ratio,
      y: cy - (cy - view.y) * ratio,
      s: clamped
    };
    if (flyOptions?.durationMs !== undefined) {
      flyTo(target, flyOptions);
    } else {
      cancelAnimation();
      setView(target);
    }
  }

  viewport.addEventListener(
    'wheel',
    event => {
      if (options.beforeWheel?.(event) === false) {
        return;
      }

      event.preventDefault();
      cancelAnimation();
      let deltaX = event.deltaX;
      let deltaY = event.deltaY;
      if (event.deltaMode === 1) {
        deltaX *= 16;
        deltaY *= 16;
      } else if (event.deltaMode === 2) {
        const size = viewportSize();
        deltaX *= size.height;
        deltaY *= size.height;
      }

      if (event.ctrlKey || event.metaKey) {
        const bounds = currentBounds();
        zoomGesture(event.clientX - bounds.left, event.clientY - bounds.top, Math.exp(-deltaY * 0.01));
      } else {
        view.x -= deltaX;
        view.y -= deltaY;
        applyGesture();
      }
    },
    { passive: false }
  );

  function updateTouchPairSnapshot(): void {
    if (activeTouches.size < 2) {
      lastTouchPair = undefined;
      return;
    }
    const [first, second] = activeTouches.values();
    lastTouchPair = {
      mx: (first.x + second.x) / 2,
      my: (first.y + second.y) / 2,
      dist: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y))
    };
  }

  viewport.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch') {
      cancelAnimation();
      activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activeTouches.size >= 2) {
        event.preventDefault();
        updateTouchPairSnapshot();
        return;
      }
    }

    const onBackground = event.target === viewport || event.target === world;
    if (!(onBackground || spaceHeld || event.button === 1)) {
      return;
    }

    event.preventDefault();
    cancelAnimation();
    viewport.classList?.add('panning');
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = view.x;
    const originY = view.y;

    const move = (moveEvent: PointerEvent): void => {
      if (activeTouches.size >= 2 && moveEvent.pointerType === 'touch') {
        activeTouches.set(moveEvent.pointerId, { x: moveEvent.clientX, y: moveEvent.clientY });
        const prev = lastTouchPair;
        updateTouchPairSnapshot();
        if (prev && lastTouchPair) {
          const bounds = currentBounds();
          view.x += lastTouchPair.mx - prev.mx;
          view.y += lastTouchPair.my - prev.my;
          zoomGesture(lastTouchPair.mx - bounds.left, lastTouchPair.my - bounds.top, lastTouchPair.dist / prev.dist);
        }
        return;
      }
      if (moveEvent.pointerId !== pointerId && activeTouches.size > 0) return;
      view.x = originX + moveEvent.clientX - startX;
      view.y = originY + moveEvent.clientY - startY;
      applyGesture();
    };

    const up = (upEvent: PointerEvent): void => {
      if (upEvent.pointerType === 'touch') {
        activeTouches.delete(upEvent.pointerId);
        updateTouchPairSnapshot();
      }
      viewport.classList?.remove('panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });

  viewport.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch' || !activeTouches.has(event.pointerId)) return;
    activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activeTouches.size < 2) return;
    const prev = lastTouchPair;
    updateTouchPairSnapshot();
    if (!prev || !lastTouchPair) return;
    const bounds = currentBounds();
    view.x += lastTouchPair.mx - prev.mx;
    view.y += lastTouchPair.my - prev.my;
    zoomGesture(lastTouchPair.mx - bounds.left, lastTouchPair.my - bounds.top, lastTouchPair.dist / prev.dist);
  });

  for (const touchEndEvent of ['pointerup', 'pointercancel'] as const) {
    viewport.addEventListener(touchEndEvent, event => {
      if (event.pointerType !== 'touch') return;
      activeTouches.delete(event.pointerId);
      updateTouchPairSnapshot();
    });
  }

  viewport.addEventListener('gesturestart', event => {
    const gesture = event as SafariGestureEvent;
    gesture.preventDefault();
    cancelAnimation();
    lastGestureScale = gesture.scale || 1;
  }, { passive: false });

  viewport.addEventListener('gesturechange', event => {
    const gesture = event as SafariGestureEvent;
    gesture.preventDefault();
    if (!lastGestureScale || !gesture.scale) return;
    const bounds = currentBounds();
    const cx = (gesture.clientX ?? bounds.left + bounds.width / 2) - bounds.left;
    const cy = (gesture.clientY ?? bounds.top + bounds.height / 2) - bounds.top;
    zoomGesture(cx, cy, gesture.scale / lastGestureScale);
    lastGestureScale = gesture.scale;
  }, { passive: false });

  viewport.addEventListener('gestureend', event => {
    event.preventDefault();
    lastGestureScale = 1;
  }, { passive: false });

  function clearSpacePan(): void {
    if (!spaceHeld) return;
    spaceHeld = false;
    viewport.classList?.remove('pan-ready');
  }

  window.addEventListener('keydown', event => {
    if (event.code !== 'Space' || viewport.hidden || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (isInteractiveSpaceTarget(event.target) || isInteractiveSpaceTarget(active)) {
      return;
    }

    spaceHeld = true;
    viewport.classList?.add('pan-ready');
    event.preventDefault();
  });

  window.addEventListener('keyup', event => {
    if (event.code !== 'Space') {
      return;
    }
    clearSpacePan();
  });

  window.addEventListener('blur', clearSpacePan);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', clearSpacePan);
  }

  function fitRects(rects: readonly CanvasRect[], fitOptions?: FitOptions): void {
    if (rects.length === 0) {
      return;
    }

    const padX = fitOptions?.padding ?? 40;
    const padY = 82;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const rect of rects) {
      minX = Math.min(minX, rect.x - padX);
      minY = Math.min(minY, rect.y - padY);
      maxX = Math.max(maxX, rect.x + rect.width + padX);
      maxY = Math.max(maxY, rect.y + rect.height + padY);
    }

    const width = maxX - minX;
    const height = maxY - minY;
    const { width: viewportWidth, height: viewportHeight } = viewportSize();
    const nextScale = Math.min((viewportWidth - 80) / width, (viewportHeight - 140) / height, 1.18);
    let targetView: CanvasView;
    // Wide boards never fit below a readable floor unless overview fit is explicitly requested.
    if (!fitOptions?.overview && nextScale < options.readableScale) {
      targetView = {
        s: options.readableScale,
        x: 60 - minX * options.readableScale,
        y: Math.max(24, (viewportHeight - height * options.readableScale) / 2 + 24) - minY * options.readableScale
      };
    } else {
      const clampedScale = Math.min(options.maxScale, Math.max(options.minScale, nextScale));
      targetView = {
        s: clampedScale,
        x: (viewportWidth - width * clampedScale) / 2 - minX * clampedScale,
        y: (viewportHeight - height * clampedScale) / 2 - minY * clampedScale + 24
      };
    }

    if (fitOptions?.animate) {
      flyTo(targetView, { durationMs: fitOptions.durationMs });
    } else {
      cancelAnimation();
      setView(targetView);
    }
  }

  function fitTo(elements: HTMLElement[], fitOptions?: FitOptions): void {
    if (elements.length === 0) {
      return;
    }
    const rects: CanvasRect[] = elements.map(element => ({
      x: parseFloat(element.style.left || '0'),
      y: parseFloat(element.style.top || '0'),
      width: element.offsetWidth || options.fallbackWidth,
      height: element.offsetHeight || options.fallbackHeight
    }));
    fitRects(rects, fitOptions);
  }

  function makeDraggable(element: HTMLElement, handle: HTMLElement): void {
    handle.addEventListener('pointerdown', event => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startY = event.clientY;
      const originX = parseFloat(element.style.left || '0');
      const originY = parseFloat(element.style.top || '0');

      const move = (moveEvent: PointerEvent): void => {
        element.style.left = `${originX + (moveEvent.clientX - startX) / view.s}px`;
        element.style.top = `${originY + (moveEvent.clientY - startY) / view.s}px`;
      };

      const up = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  function configure(nextOptions: Partial<CanvasOptions> = {}): CanvasController {
    Object.assign(options, nextOptions);
    return api;
  }

  function snapshot(): CanvasView {
    return { ...view };
  }

  function setView(nextView: CanvasView): void {
    cancelAnimation();
    view.x = nextView.x;
    view.y = nextView.y;
    view.s = Math.min(options.maxScale, Math.max(options.minScale, nextView.s));
    apply();
  }

  const api: CanvasController = {
    view,
    apply,
    zoomAt,
    zoomToScale,
    panBy,
    flyTo,
    fitTo,
    fitRects,
    viewportSize,
    cancelAnimation,
    makeDraggable,
    configure,
    snapshot,
    setView,
    onViewChange,
    onViewSettled,
    gesturing
  };
  return api;
}
