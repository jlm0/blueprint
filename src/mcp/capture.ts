import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from 'playwright';
import { parseBoundarySelector } from '../core/address';
import { showBoundary } from '../core/query';
import type { BlueprintProjectBundle, LinkedProjectBundle } from '../core/types';
import { assertChromiumExecutableAvailable, createChromiumDependencyError } from '../prototype/browser-preflight';
import { compilePrototypeDocument } from '../prototype/compiler';
import { createPrototypeAssetResponseHeaders, PROTOTYPE_ASSET_PATH_PREFIX } from '../prototype/host-policy';
import { installPrototypeNetworkGuard, type PrototypeServedResponse } from '../prototype/network-guard';
import { compilePrototypeReview, type PrototypeCaptureScale, type PrototypeReviewSelection, resolvePrototypeReviewSelection } from '../prototype/review';
import { normalize, throwIfAborted, withAbort } from './operation-support';
import { loadCurrentProject } from './project-files';
import { captureOutputSchema, type CaptureInput, type CaptureOutput } from './schemas';

export type CaptureBlueprintInput = CaptureInput & { width?: number };

export async function captureBlueprint(input: CaptureBlueprintInput, signal?: AbortSignal): Promise<CaptureOutput> {
  throwIfAborted(signal);
  const { project, boundary, out } = input;
  const selector = parseBoundarySelector(boundary);
  const bundle = await loadCurrentProject(project);
  showBoundary(bundle, selector);
  const resolvedOut = path.resolve(out);
  const base = {
    command: 'capture' as const,
    project: normalize(path.resolve(project)),
    projectId: bundle.manifest.project.id,
    out: normalize(resolvedOut),
    mediaType: 'image/png' as const
  };

  if (selector.kind === 'screen') {
    if (input.width !== undefined) {
      throw new Error('Screen captures use a declared viewport preset, not width. Width applies only to primitives and components. Fix: remove width from this call and pass viewport, or pass a primitive or component boundary.');
    }
    if (input.variant || input.size) {
      throw new Error('Screen captures take a state and viewport. Variant and size apply to primitives and components. Fix: remove variant and size from this call, or pass a primitive or component boundary.');
    }
    const selection = resolvePrototypeReviewSelection(bundle, {
      screenId: selector.id,
      state: input.state,
      viewport: input.viewport
    });
    const { png, observedBoundaryIds } = await captureScreenReview(bundle, selection, { signal });
    await writeCapture(resolvedOut, png);
    return captureOutputSchema.parse({
      ...base,
      boundary: selection.boundaryId,
      state: selection.state,
      viewport: selection.framePresetId,
      reviewCondition: selection.conditionId,
      dimensions: { width: selection.width, height: selection.height },
      source: captureSource(observedBoundaryIds)
    });
  }

  if (selector.kind !== 'component' && selector.kind !== 'primitive') {
    throw new Error(`The capture tool supports screen, component, and primitive boundaries. Received ${selector.kind}:${selector.id}. Fix: pass a boundary that starts with screen:, component:, or primitive:.`);
  }
  if (input.width !== undefined) {
    if (typeof input.width !== 'number' || !Number.isInteger(input.width) || input.width < MIN_CAPTURE_WIDTH || input.width > MAX_CAPTURE_WIDTH) {
      throw new Error(`Capture width "${String(input.width)}" must be an integer between ${MIN_CAPTURE_WIDTH} and ${MAX_CAPTURE_WIDTH}. Fix: pass an integer width from ${MIN_CAPTURE_WIDTH} to ${MAX_CAPTURE_WIDTH}, or omit width.`);
    }
    if (input.viewport !== undefined) {
      throw new Error('Pass either viewport or width, not both. Fix: remove viewport to capture at an exact pixel width, or remove width to use a declared frame preset.');
    }
  }
  const preset = input.viewport ? bundle.manifest.framePresets.find(candidate => candidate.id === input.viewport) : undefined;
  if (input.viewport && !preset) {
    throw new Error(`Frame preset "${input.viewport}" is not declared in manifest.json. Fix: pass one of these viewport ids: ${bundle.manifest.framePresets.map(candidate => candidate.id).join(', ')}. Or add "${input.viewport}" to framePresets in manifest.json.`);
  }
  const assets = linkCaptureAssets(bundle);
  const compiled = compilePrototypeDocument({
    bundle: assets.bundle,
    assetOrigin: CAPTURE_ASSET_ORIGIN,
    target: { kind: selector.kind, id: selector.id },
    state: input.state,
    variant: input.variant,
    size: input.size
  });
  const width = input.width !== undefined ? input.width + SPECIMEN_CAPTURE_PADDING * 2 : (preset?.width ?? REUSABLE_CAPTURE_WIDTH);
  const { png, dimensions } = await capturePrototypeDocument(
    compiled.html,
    assets,
    { width, height: preset?.height ?? REUSABLE_CAPTURE_HEIGHT },
    { cropToBoundaryId: compiled.targetBoundaryId, signal }
  );
  await writeCapture(resolvedOut, png);
  return captureOutputSchema.parse({
    ...base,
    boundary: compiled.targetBoundaryId,
    state: compiled.state,
    ...(input.variant ? { variant: input.variant } : {}),
    ...(input.size ? { size: input.size } : {}),
    ...(preset ? { viewport: preset.id } : {}),
    dimensions,
    source: captureSource([...new Set(compiled.observedUses.map(use => use.targetBoundaryId))])
  });
}

/** The capture tool and the capture route of serve share this function, so that the canvas copies the image that an agent captures. */
export async function captureScreenReview(
  bundle: BlueprintProjectBundle,
  selection: PrototypeReviewSelection,
  { scale, signal }: { scale?: PrototypeCaptureScale; signal?: AbortSignal } = {}
): Promise<{ png: Buffer; observedBoundaryIds: string[] }> {
  throwIfAborted(signal);
  const assets = linkCaptureAssets(bundle);
  const compiled = compilePrototypeReview(assets.bundle, selection, CAPTURE_ASSET_ORIGIN);
  const { png } = await capturePrototypeDocument(compiled.html, assets, { width: selection.width, height: selection.height }, { scale, signal });
  return { png, observedBoundaryIds: compiled.observedBoundaryIds };
}

async function writeCapture(out: string, png: Buffer): Promise<void> {
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, png);
}

const REUSABLE_CAPTURE_WIDTH = 1280;
const REUSABLE_CAPTURE_HEIGHT = 800;
const SPECIMEN_CAPTURE_PADDING = 12;
const MIN_CAPTURE_WIDTH = 160;
const MAX_CAPTURE_WIDTH = 2400;
const CAPTURE_ASSET_ORIGIN = 'http://capture.blueprint.invalid';

/**
 * Reduced motion and the image animation policy reach the separate document of an SVG image, which page emulation does not.
 * Chromium keeps only the last --blink-settings, so this list repeats the hover and pointer types that Playwright sets in headless mode.
 */
const CAPTURE_BROWSER_ARGS = [
  '--force-prefers-reduced-motion',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4,imageAnimationPolicy=2',
  '--disable-gpu',
  '--disable-partial-raster',
  '--disable-skia-runtime-opts',
  '--font-render-hinting=none',
  '--force-color-profile=srgb'
];

const SVG_MOTION_STOP = Buffer.from('<style>*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important}</style>');

interface CaptureAssets {
  bundle: LinkedProjectBundle;
  served: Map<string, PrototypeServedResponse>;
  refs: Map<string, string>;
}

/** A data URL repeats the bytes of an asset for each image that shows it, so capture links each asset once by its hash and serves the bytes itself. */
function linkCaptureAssets(bundle: BlueprintProjectBundle): CaptureAssets {
  const served = new Map<string, PrototypeServedResponse>();
  const refs = new Map<string, string>();
  const prototypeAssetContents = Object.fromEntries(Object.entries(bundle.prototypeAssetContents).map(([assetRef, asset]) => {
    const body = Buffer.from(asset.base64, 'base64');
    const sha256 = createHash('sha256').update(body).digest('hex');
    const url = `${CAPTURE_ASSET_ORIGIN}${PROTOTYPE_ASSET_PATH_PREFIX}${sha256}`;
    if (!served.has(url)) {
      served.set(url, { headers: createPrototypeAssetResponseHeaders(asset.mediaType), body: asset.mediaType === 'image/svg+xml' ? withoutSvgMotion(body) : body });
      refs.set(url, assetRef);
    }
    return [assetRef, { mediaType: asset.mediaType, sha256 }];
  }));
  return { bundle: { ...bundle, prototypeAssetContents }, served, refs };
}

/** The page animation clock does not reach the document of an SVG image, so capture ends each CSS animation in that document before its first frame. */
function withoutSvgMotion(svg: Buffer): Buffer {
  const close = svg.lastIndexOf('</svg>');
  return close === -1 ? svg : Buffer.concat([svg.subarray(0, close), SVG_MOTION_STOP, svg.subarray(close)]);
}

function captureSource(observedBoundaryIds: string[]) {
  return {
    context: 'source-focused' as const,
    captureTarget: 'compiled-prototype-document' as const,
    method: 'browser-page-screenshot' as const,
    editorChrome: false as const,
    readiness: { fonts: 'ready' as const, images: 'decoded' as const, layout: 'stable' as const },
    observedBoundaryIds
  };
}

async function capturePrototypeDocument(
  html: string,
  assets: CaptureAssets,
  viewport: { width: number; height: number },
  { cropToBoundaryId, scale = 1, signal }: { cropToBoundaryId?: string; scale?: PrototypeCaptureScale; signal?: AbortSignal }
): Promise<{ png: Buffer; dimensions: { width: number; height: number } }> {
  const chromium = await preflightChromium();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const documentDirectory = await mkdtemp(path.join(tmpdir(), 'blueprint-capture-'));
  try {
    const documentPath = path.join(documentDirectory, 'document.html');
    await writeFile(documentPath, html, 'utf8');
    const documentUrl = pathToFileURL(documentPath).href;
    throwIfAborted(signal);
    browser = await chromium.launch({ args: CAPTURE_BROWSER_ARGS });
    throwIfAborted(signal);
    const page = await browser.newPage({
      viewport,
      deviceScaleFactor: scale,
      // Ambient app animation is authored under prefers-reduced-motion: no-preference,
      // so emulating reduce keeps capture bytes deterministic across runs.
      reducedMotion: 'reduce'
    });
    // A held page timeline keeps CSS animations and inline SMIL at time 0, so no frame depends on how long the load took.
    const devtools = await page.context().newCDPSession(page);
    await devtools.send('Animation.setPlaybackRate', { playbackRate: 0 });
    const networkGuard = await installPrototypeNetworkGuard({
      route: async handler => {
        await page.route('**/*', route => handler({
          url: route.request().url(),
          continue: () => route.continue(),
          abort: () => route.abort('blockedbyclient'),
          fulfill: response => route.fulfill({ status: 200, ...response })
        }));
      },
      serve: url => assets.served.get(url),
      onFrameNavigated: handler => {
        page.on('framenavigated', frame => handler(frame.url(), frame === page.mainFrame()));
      },
      currentUrl: () => page.url(),
      documentUrl
    });
    await withAbort(page.goto(documentUrl, { waitUntil: 'load' }), signal);
    networkGuard.assertClean();
    await withAbort(waitForPrototypeCaptureReadiness(page, { assetRefs: assets.refs }), signal);
    networkGuard.assertClean();

    let clip: { x: number; y: number; width: number; height: number } | undefined;
    if (cropToBoundaryId) {
      const { contents, bounds } = await page.evaluate(readBoundaryBox, cropToBoundaryId);
      if (!bounds && contents) {
        throw new Error(`${cropToBoundaryId} has display: contents on its root, and no element inside that root rendered a visible box to capture. Fix: give an element inside the root of ${cropToBoundaryId} a visible width and height in this variant, size, and state, or pass another variant, size, or state.`);
      }
      if (!bounds) {
        throw new Error(`${cropToBoundaryId} rendered no visible box to capture. Fix: give the root element of ${cropToBoundaryId} a visible width and height in this state, or pass another state.`);
      }
      const x = Math.max(0, Math.floor(bounds.x - SPECIMEN_CAPTURE_PADDING));
      const y = Math.max(0, Math.floor(bounds.y - SPECIMEN_CAPTURE_PADDING));
      clip = {
        x,
        y,
        width: Math.ceil(bounds.x + bounds.width + SPECIMEN_CAPTURE_PADDING) - x,
        height: Math.ceil(bounds.y + bounds.height + SPECIMEN_CAPTURE_PADDING) - y
      };
    }

    const png = await withAbort(page.screenshot({
      type: 'png',
      fullPage: Boolean(clip),
      ...(clip ? { clip } : {}),
      animations: 'disabled',
      caret: 'hide',
      scale: 'device'
    }), signal);
    return { png, dimensions: clip ? { width: clip.width, height: clip.height } : viewport };
  } finally {
    await browser?.close();
    await rm(documentDirectory, { recursive: true, force: true });
  }
}

interface BoundaryBox {
  contents: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
}

/** A root with display: contents has no box of its own, so its crop is the union of the boxes that it holds. Playwright sends this function to the page as text, so it must not hold a named inner function. */
function readBoundaryBox(boundaryId: string): BoundaryBox {
  const root = Array.from(document.querySelectorAll('[data-blueprint-boundary-id]')).find(element => element.getAttribute('data-blueprint-boundary-id') === boundaryId);
  if (!root) return { contents: false };
  const contents = getComputedStyle(root).display === 'contents';
  const rects: DOMRect[] = [];
  const pending: Node[] = contents ? Array.from(root.childNodes) : [root];
  while (pending.length > 0) {
    const node = pending.pop() as Node;
    if (node instanceof Element && getComputedStyle(node).display === 'contents') {
      pending.push(...Array.from(node.childNodes));
    } else if (node instanceof Element) {
      rects.push(node.getBoundingClientRect());
    } else if (node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange();
      range.selectNodeContents(node);
      rects.push(range.getBoundingClientRect());
    }
  }
  const visible = rects.filter(rect => rect.width > 0 && rect.height > 0);
  if (visible.length === 0) return { contents };
  const left = Math.min(...visible.map(rect => rect.left));
  const top = Math.min(...visible.map(rect => rect.top));
  return {
    contents,
    bounds: {
      x: left,
      y: top,
      width: Math.max(...visible.map(rect => rect.right)) - left,
      height: Math.max(...visible.map(rect => rect.bottom)) - top
    }
  };
}

async function preflightChromium(): Promise<(typeof import('playwright'))['chromium']> {
  let chromium: (typeof import('playwright'))['chromium'];
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw createChromiumDependencyError();
  }

  assertChromiumExecutableAvailable(chromium.executablePath());
  return chromium;
}

const CAPTURE_READINESS_TIME_LIMIT_MS = 20_000;

interface CaptureImageProblem {
  problem: 'late' | 'failed' | 'empty';
  element: string;
  boundary: string;
  src: string;
}

interface CaptureReadiness {
  fontsLate: boolean;
  images: CaptureImageProblem[];
  stable: boolean;
}

export async function waitForPrototypeCaptureReadiness(
  page: Page,
  { timeLimitMs = CAPTURE_READINESS_TIME_LIMIT_MS, assetRefs = new Map<string, string>() }: { timeLimitMs?: number; assetRefs?: ReadonlyMap<string, string> } = {}
): Promise<void> {
  const readiness = await page.evaluate(readPrototypeCaptureReadiness, timeLimitMs);
  const seconds = timeLimitMs / 1000;
  if (readiness.fontsLate) {
    throw new Error(`Capture stopped after ${seconds} s, because the fonts of this document did not load. Fix: replace each font file in prototype.assetRefs that a browser cannot load, or remove its @font-face rule.`);
  }
  const image = readiness.images[0] && { ...readiness.images[0], src: assetRefs.get(readiness.images[0].src) ?? readiness.images[0].src };
  if (image?.problem === 'late') {
    throw new Error(`Capture stopped after ${seconds} s, because ${image.element} in ${image.boundary} did not load ${image.src}. Fix: replace ${image.src} with an image file that a browser can load, or remove this <img> from the source of ${image.boundary}.`);
  }
  if (image?.problem === 'failed') {
    throw new Error(`Prototype image ${image.element} in ${image.boundary} failed to load: ${image.src}. Fix: change this image path to a file inside a prototypeHost.assetRoots directory.`);
  }
  if (image?.problem === 'empty') {
    throw new Error(`Prototype image ${image.element} in ${image.boundary} has no decoded pixels: ${image.src}. Fix: replace this file with a valid image.`);
  }
  if (!readiness.stable) {
    throw new Error('Prototype layout did not stabilize before capture. Fix: remove the animation or transition that changes the layout of this boundary, then capture again.');
  }
}

/** Playwright sends this function to the page as text, so it must not hold a named inner function that a bundler can wrap. */
async function readPrototypeCaptureReadiness(timeLimitMs: number): Promise<CaptureReadiness> {
  const late = new Promise<'late'>(resolve => setTimeout(() => resolve('late'), timeLimitMs));
  for (const image of Array.from(document.images)) {
    if (image.loading === 'lazy') image.loading = 'eager';
  }
  if (await Promise.race([document.fonts.ready.then(() => 'ready' as const), late]) === 'late') {
    return { fontsLate: true, images: [], stable: false };
  }
  const settled = await Promise.all(Array.from(document.images).map(async image => {
    const loaded = image.complete ? 'loaded' : await Promise.race([late, new Promise<'loaded' | 'failed'>(resolve => {
      image.addEventListener('load', () => resolve('loaded'), { once: true });
      image.addEventListener('error', () => resolve('failed'), { once: true });
    })]);
    const decoded = loaded !== 'loaded' ? loaded : image.naturalWidth === 0 ? 'empty' : await Promise.race([
      late,
      image.decode().then(() => 'decoded' as const, () => 'empty' as const)
    ]);
    if (decoded === 'decoded') return undefined;
    const src = image.currentSrc || image.src;
    const className = image.getAttribute('class');
    return {
      problem: decoded,
      element: className ? `<img class="${className}">` : '<img>',
      boundary: image.closest('[data-blueprint-boundary-id]')?.getAttribute('data-blueprint-boundary-id') ?? 'the document',
      src: src.startsWith('data:') ? src.slice(0, src.indexOf(',')) : src
    };
  }));
  const images = settled.filter(problem => problem !== undefined);
  if (images.length > 0) return { fontsLate: false, images, stable: false };

  // Chromium paints a box that a late image resizes with other clip bounds than a fresh layout gives, so capture builds a fresh layout after the images load.
  const root = document.documentElement;
  const rootStyle = root.getAttribute('style');
  root.style.setProperty('display', 'none', 'important');
  root.getBoundingClientRect();
  if (rootStyle === null) root.removeAttribute('style');
  else root.setAttribute('style', rootStyle);

  let previous = '';
  let stableFrames = 0;
  for (let frame = 0; frame < 7; frame += 1) {
    if (frame > 0) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const boxes: number[] = [document.documentElement.scrollWidth, document.documentElement.scrollHeight];
    for (const element of Array.from(document.querySelectorAll('body, body *'))) {
      const bounds = element.getBoundingClientRect();
      boxes.push(bounds.x, bounds.y, bounds.width, bounds.height);
    }
    const current = `${document.fonts.status} ${boxes.join('|')}`;
    if (current === previous) {
      stableFrames += 1;
      if (stableFrames >= 2) return { fontsLate: false, images: [], stable: true };
    } else {
      stableFrames = 0;
    }
    previous = current;
  }
  return { fontsLate: false, images: [], stable: false };
}
