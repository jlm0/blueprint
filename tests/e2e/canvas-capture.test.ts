import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type Browser, type Page, chromium } from 'playwright';
import { FRAME_THUMBNAIL_DOCUMENT_LIMIT } from '../../src/app/frame-thumbnails';
import { captureBlueprint } from '../../src/mcp/capture';
import { type BlueprintServeHandle, serveBlueprint } from '../../src/mcp/operations';
import { placeLargeAssetInHub, umbraRoot } from '../support/project-copies';
import { settleFileEvents } from '../support/serve-watched';

const ROUTE_LIMIT_MS = 30_000;
const BROWSER_LIMIT_MS = 10_000;
const LONGEST_TASK_LIMIT_MS = 1_000;
const TOO_LARGE = 'Too large for the browser. Ask your agent to capture it.';

/** Each document that the canvas renders for a copy passes the srcdoc of an iframe, the parse of a frame image, or the encode of its SVG. */
const DOCUMENT_GUARD = `
globalThis.__name = target => target;
const guard = globalThis.guardSeen = { largest: 0, longestTaskMs: 0 };
const note = value => { guard.largest = Math.max(guard.largest, String(value).length); };
const srcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', { ...srcdoc, set(value) { note(value); srcdoc.set.call(this, value); } });
const parse = DOMParser.prototype.parseFromString;
DOMParser.prototype.parseFromString = function (text, type) { note(text); return parse.call(this, text, type); };
const encode = globalThis.encodeURIComponent;
globalThis.encodeURIComponent = value => { note(value); return encode(value); };
new PerformanceObserver(list => { for (const entry of list.getEntries()) guard.longestTaskMs = Math.max(guard.longestTaskMs, entry.duration); }).observe({ type: 'longtask' });
`;

/** A static build or a dev server without serve injects no capture route. */
const WITHOUT_CAPTURE_ROUTE = `
let runtime;
Object.defineProperty(window, '__BLUEPRINT_LIVE_RUNTIME__', { configurable: true, get: () => runtime, set: value => { if (value) delete value.capturePath; runtime = value; } });
`;

interface CopyResult {
  outcome: 'done' | 'fail';
  label: string;
  elapsedMs: number;
  largest: number;
  longestTaskMs: number;
  captureRequests: number;
}

function pngSize(png: Buffer): [number, number] {
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

describe('the copy button of a canvas frame', () => {
  let root: string;
  let project: string;
  let served: BlueprintServeHandle;
  let browser: Browser;

  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'blueprint-canvas-capture-'));
    project = path.join(root, 'design/blueprint');
    await cp(umbraRoot, project, { recursive: true });
    await placeLargeAssetInHub(project);
    await settleFileEvents(project);
    served = await serveBlueprint({ project, port: 0 });
    browser = await chromium.launch();
  });

  after(async () => {
    await browser?.close();
    await served?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function openCanvas({ captureRoute = true } = {}): Promise<{ page: Page; captureRequests: string[] }> {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1200 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(served.url).origin });
    const page = await context.newPage();
    await page.addInitScript({ content: captureRoute ? DOCUMENT_GUARD : `${DOCUMENT_GUARD}${WITHOUT_CAPTURE_ROUTE}` });
    const captureRequests: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/__blueprint/capture') captureRequests.push(request.url());
    });
    await page.goto(`${served.url}?board=screens&page=mobile`);
    await page.locator('.frame-slot > .frame[data-screen-id="hub"]').first().waitFor({ state: 'attached', timeout: 30_000 });
    return { page, captureRequests };
  }

  async function copyFrame({ page, captureRequests }: { page: Page; captureRequests: string[] }, screenId: string, limitMs: number): Promise<CopyResult> {
    const slot = page.locator(`.frame-slot:has(> .frame[data-screen-id="${screenId}"][data-review-state="default"])`);
    const shot = slot.locator('.bp-chrome-frame-shot');
    const requestsBefore = captureRequests.length;
    await page.evaluate(() => Object.assign((globalThis as unknown as { guardSeen: object }).guardSeen, { largest: 0, longestTaskMs: 0 }));
    const button = await shot.elementHandle();
    const started = Date.now();
    await shot.click({ force: true });
    const ended = await page.waitForFunction(
      target => {
        const outcome = target?.classList.contains('done') ? 'done' : target?.classList.contains('fail') ? 'fail' : undefined;
        return outcome ? { outcome, label: target?.textContent ?? '' } : false;
      },
      button,
      { timeout: limitMs, polling: 50 }
    ).then(handle => handle.jsonValue() as Promise<{ outcome: 'done' | 'fail'; label: string }>, () => undefined);
    const elapsedMs = Date.now() - started;
    assert.ok(ended, `The copy of ${screenId} did not end within ${limitMs} ms.`);
    const seen = await page.evaluate(() => (globalThis as unknown as { guardSeen: { largest: number; longestTaskMs: number } }).guardSeen);
    return { ...ended, elapsedMs, ...seen, captureRequests: captureRequests.length - requestsBefore };
  }

  function clipboardImageSize(page: Page): Promise<[number, number]> {
    return page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const bitmap = await createImageBitmap(await item.getType('image/png'));
      return [bitmap.width, bitmap.height] as [number, number];
    });
  }

  async function readCanvasCookie(): Promise<string> {
    const response = await fetch(served.url);
    const html = await response.text();
    assert.doesNotMatch(html, /"canvasToken"/, 'The canvas host HTML must not embed the raw canvas token.');
    const setCookie = response.headers.get('set-cookie') ?? '';
    const cookie = setCookie.split(';')[0]?.trim() ?? '';
    assert.match(cookie, /^__blueprint_canvas=/, 'The canvas page must set the HttpOnly session cookie.');
    return cookie;
  }

  function requestCapture(query: string, cookie: string, signal?: AbortSignal): Promise<Response> {
    return fetch(new URL(`/__blueprint/capture?${query}`, served.url), {
      headers: { Cookie: cookie, 'X-Blueprint-Canvas-Request': '1' },
      signal
    });
  }

  async function captureOnRoute(query: string, cookie?: string): Promise<Buffer> {
    const authCookie = cookie ?? await readCanvasCookie();
    const started = Date.now();
    const response = await requestCapture(query, authCookie);
    const elapsedMs = Date.now() - started;
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.ok(elapsedMs < ROUTE_LIMIT_MS, `The route took ${elapsedMs} ms.`);
    return Buffer.from(await response.arrayBuffer());
  }

  it('answers a declared frame on the capture route with the PNG that the capture tool makes', { timeout: 120_000 }, async () => {
    const png = await captureOnRoute('screen=hub&state=default&viewport=phone');
    const out = path.join(root, 'hub.png');
    await captureBlueprint({ project, boundary: 'screen:hub', state: 'default', viewport: 'phone', out }, AbortSignal.timeout(ROUTE_LIMIT_MS));
    assert.deepEqual(pngSize(png), [393, 852]);
    assert.ok(png.equals(await readFile(out)), 'The route must answer the bytes that the capture tool writes.');
    assert.ok((await captureOnRoute('screen=hub&state=default&viewport=phone&scale=1')).equals(png), 'Scale 1 must answer the bytes of the default capture.');
  });

  it('answers scale 2 with a PNG of twice the frame size', { timeout: 120_000 }, async () => {
    assert.deepEqual(pngSize(await captureOnRoute('screen=hub&state=default&viewport=phone&scale=2')), [786, 1704]);
  });

  it('runs one capture at a time, so that a request during a capture waits for it', { timeout: 120_000 }, async t => {
    const captures: Array<{ start: number; end?: number }> = [];
    const launch = chromium.launch.bind(chromium);
    t.mock.method(chromium, 'launch', async (options?: Parameters<typeof launch>[0]) => {
      const capture: { start: number; end?: number } = { start: performance.now() };
      captures.push(capture);
      const captureBrowser = await launch(options);
      captureBrowser.once('disconnected', () => { capture.end = performance.now(); });
      return captureBrowser;
    });
    const sizes = await Promise.all(['screen=hub&viewport=phone', 'screen=hub&viewport=phone&scale=2', 'screen=launch'].map(async query => pngSize(await captureOnRoute(query))));
    assert.deepEqual(sizes, [[393, 852], [786, 1704], [1440, 1760]]);
    assert.equal(captures.length, 3);
    const timeline = JSON.stringify(captures.map(({ start, end }) => [Math.round(start - captures[0]!.start), end === undefined ? 'open' : Math.round(end - captures[0]!.start)]));
    for (const [index, capture] of captures.entries()) {
      assert.ok(capture.end !== undefined, `Capture ${index} left its browser open: ${timeline}`);
      if (index > 0) assert.ok(capture.start >= captures[index - 1]!.end!, `Capture ${index} started before capture ${index - 1} ended: ${timeline}`);
    }
  });

  it('starts no capture for a waiting request whose client left', { timeout: 120_000 }, async t => {
    let launches = 0;
    let firstLaunch!: () => void;
    const firstLaunched = new Promise<void>(resolve => { firstLaunch = resolve; });
    const launch = chromium.launch.bind(chromium);
    t.mock.method(chromium, 'launch', async (options?: Parameters<typeof launch>[0]) => {
      launches += 1;
      firstLaunch();
      return await launch(options);
    });
    const canvasCookie = await readCanvasCookie();
    const first = captureOnRoute('screen=hub&viewport=phone', canvasCookie);
    const leave = new AbortController();
    const waiting = requestCapture('screen=launch', canvasCookie, leave.signal).then(() => 'answered', () => 'closed');
    await firstLaunched;
    leave.abort();
    assert.equal(await waiting, 'closed');
    await first;
    await captureOnRoute('screen=hub&viewport=phone&scale=2');
    assert.equal(launches, 2, 'The request whose client left must not launch a browser.');
  });

  it('copies a frame that places one large asset in many images through serve, in a set time and with no large document', { timeout: 120_000 }, async () => {
    const canvas = await openCanvas();
    try {
      const result = await copyFrame(canvas, 'hub', ROUTE_LIMIT_MS);
      assert.ok(result.largest < FRAME_THUMBNAIL_DOCUMENT_LIMIT, `The canvas built a document of ${result.largest} characters: ${JSON.stringify(result)}`);
      assert.deepEqual([result.outcome, result.label], ['done', 'Copied']);
      assert.equal(result.captureRequests, 1);
      assert.deepEqual(await clipboardImageSize(canvas.page), [786, 1704]);
    } finally {
      await canvas.page.context().close();
    }
  });

  it('fails with a clear message in the browser when the frame makes a document over the limit, and keeps the tab responsive', { timeout: 120_000 }, async () => {
    const canvas = await openCanvas({ captureRoute: false });
    try {
      const result = await copyFrame(canvas, 'hub', BROWSER_LIMIT_MS);
      assert.ok(result.largest < FRAME_THUMBNAIL_DOCUMENT_LIMIT, `The canvas built a document of ${result.largest} characters: ${JSON.stringify(result)}`);
      assert.ok(result.longestTaskMs < LONGEST_TASK_LIMIT_MS, `The copy blocked the tab for ${result.longestTaskMs} ms.`);
      assert.deepEqual([result.outcome, result.label], ['fail', TOO_LARGE]);
      assert.equal(result.captureRequests, 0);
    } finally {
      await canvas.page.context().close();
    }
  });

  it('copies a frame in the browser when the page has no capture route', { timeout: 120_000 }, async () => {
    const canvas = await openCanvas({ captureRoute: false });
    try {
      const result = await copyFrame(canvas, 'match', BROWSER_LIMIT_MS);
      assert.deepEqual([result.outcome, result.label], ['done', 'Copied']);
      assert.equal(result.captureRequests, 0);
      assert.deepEqual(await clipboardImageSize(canvas.page), [786, 1704]);
    } finally {
      await canvas.page.context().close();
    }
  });

  it('copies a frame in the browser when serve has no capture browser', { timeout: 120_000 }, async () => {
    const canvas = await openCanvas();
    try {
      await canvas.page.route('**/__blueprint/capture?**', route => route.fulfill({ status: 503, contentType: 'application/problem+json; charset=utf-8', body: '{"status":503,"detail":"No browser."}' }));
      const result = await copyFrame(canvas, 'match', BROWSER_LIMIT_MS);
      assert.deepEqual([result.outcome, result.label], ['done', 'Copied']);
      assert.equal(result.captureRequests, 1);
      assert.deepEqual(await clipboardImageSize(canvas.page), [786, 1704]);
    } finally {
      await canvas.page.context().close();
    }
  });
});
