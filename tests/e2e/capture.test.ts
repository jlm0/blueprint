import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { type Browser, chromium, type Page } from 'playwright';
import { captureBlueprint, waitForPrototypeCaptureReadiness } from '../../src/mcp/capture';
import { addHubAsset, appendToHub, placeLargeAssetInHub, withProjectCopy } from '../support/project-copies';

const CAPTURE_LIMIT_MS = 30_000;

describe('capture readiness', () => {
  it('loads a lazy image that a phone frame hides', async () => {
    await withProjectCopy(async project => {
      await addHubAsset(project, 'wide.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#336699"/></svg>');
      await appendToHub(
        project,
        '<div class="hub__wide"><img class="hub__lazy" loading="lazy" src="../assets/art/wide.svg" alt="" width="40" height="40"></div>',
        '[data-blueprint-screen="hub"] .hub__wide { display: none; }'
      );
      const out = path.join(project, '..', 'hub.png');
      const result = await captureBlueprint({ project, boundary: 'screen:hub', viewport: 'phone', out }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
      assert.deepEqual(result.dimensions, { width: 393, height: 852 });
    });
  });

  it('captures a screen that places one large asset in many images', async () => {
    await withProjectCopy(async project => {
      await placeLargeAssetInHub(project);
      const out = path.join(project, '..', 'hub.png');
      const result = await captureBlueprint({ project, boundary: 'screen:hub', viewport: 'phone', out }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
      assert.deepEqual(result.dimensions, { width: 393, height: 852 });
    });
  });

  it('captures a document over 100 MiB', async () => {
    await withProjectCopy(async project => {
      const icon = path.join(project, 'prototype/primitives/icon.html');
      const source = await readFile(icon, 'utf8');
      await writeFile(icon, source.replace('</slot>', `</slot><b hidden>${'x'.repeat(1_990_000)}</b>`));
      await appendToHub(project, '<blueprint-use kind="primitive" ref="icon"></blueprint-use>'.repeat(55), '');
      const out = path.join(project, '..', 'hub.png');
      const result = await captureBlueprint({ project, boundary: 'screen:hub', viewport: 'phone', out }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
      assert.deepEqual(result.dimensions, { width: 393, height: 852 });
    });
  });

  it('sees an element that moves inside a box of fixed size', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent('<!doctype html><style>@keyframes shift { to { translate: 200px; } } body { margin: 0; height: 100vh; overflow: hidden; } i { display: block; width: 10px; height: 10px; animation: shift 1s linear infinite; }</style><body><i></i></body>');
      await assert.rejects(waitForPrototypeCaptureReadiness(page), /did not stabilize[^]*Fix: /);
    } finally {
      await browser.close();
    }
  });

  it('ends an image wait at its time limit with an error that names the image', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.route('http://stalled.blueprint.invalid/**', () => undefined);
      await page.setContent('<!doctype html><body><div data-blueprint-boundary-id="demo/screen/home"><img class="home__art" src="http://stalled.blueprint.invalid/art.png" alt=""></div></body>', { waitUntil: 'domcontentloaded' });
      const started = Date.now();
      await assert.rejects(
        waitForPrototypeCaptureReadiness(page, { timeLimitMs: 1_000 }),
        (error: Error) => {
          assert.match(error.message, /<img class="home__art">/);
          assert.match(error.message, /demo\/screen\/home/);
          assert.match(error.message, /Fix: [^]+\.$/);
          return true;
        }
      );
      assert.ok(Date.now() - started < 10_000, 'The wait should end soon after its time limit.');
    } finally {
      await browser.close();
    }
  });
});

describe('capture cleanup', () => {
  function recordLaunches(t: TestContext, onLaunched: (browser: Browser) => void = () => undefined): Browser[] {
    const browsers: Browser[] = [];
    const launch = chromium.launch.bind(chromium);
    t.mock.method(chromium, 'launch', async (options?: Parameters<typeof launch>[0]) => {
      const browser = await launch(options);
      browsers.push(browser);
      onLaunched(browser);
      return browser;
    });
    return browsers;
  }

  async function closeOpenBrowsers(browsers: Browser[]): Promise<number> {
    const open = browsers.filter(browser => browser.isConnected());
    await Promise.all(open.map(browser => browser.close()));
    return open.length;
  }

  function captureHub(project: string, signal: AbortSignal): Promise<unknown> {
    return captureBlueprint({ project, boundary: 'screen:hub', viewport: 'phone', out: path.join(project, '..', 'hub.png') }, signal);
  }

  it('closes the browser of a capture that aborts while the launch is pending', async t => {
    await withProjectCopy(async project => {
      const capture = new AbortController();
      const browsers = recordLaunches(t, () => capture.abort());
      await assert.rejects(captureHub(project, capture.signal), { name: 'AbortError' });
      assert.equal(browsers.length, 1);
      assert.equal(await closeOpenBrowsers(browsers), 0, 'The capture left its browser open.');
    });
  });

  function onNewPage(t: TestContext, browser: Browser, opened: (page: Page) => void): void {
    const newPage = browser.newPage.bind(browser);
    t.mock.method(browser, 'newPage', async (options?: Parameters<typeof newPage>[0]) => {
      const page = await newPage(options);
      opened(page);
      return page;
    });
  }

  it('closes the browser of a capture that aborts while the page opens, and leaves no load unhandled', async t => {
    await withProjectCopy(async project => {
      const capture = new AbortController();
      const browsers = recordLaunches(t, browser => onNewPage(t, browser, () => capture.abort()));
      await assert.rejects(captureHub(project, capture.signal), { name: 'AbortError' });
      assert.equal(browsers.length, 1);
      assert.equal(await closeOpenBrowsers(browsers), 0, 'The capture left its browser open.');
    });
  });

  it('closes the browser of a capture that aborts while the page loads', async t => {
    await withProjectCopy(async project => {
      const capture = new AbortController();
      const browsers = recordLaunches(t, browser => onNewPage(t, browser, page => {
        const goto = page.goto.bind(page);
        t.mock.method(page, 'goto', (url: string, options?: Parameters<typeof goto>[1]) => {
          setImmediate(() => capture.abort());
          return goto(url, options);
        });
      }));
      await assert.rejects(captureHub(project, capture.signal), { name: 'AbortError' });
      assert.equal(browsers.length, 1);
      assert.equal(await closeOpenBrowsers(browsers), 0, 'The capture left its browser open.');
    });
  });

  it('closes the browser of a capture that fails after its page opens', async t => {
    await withProjectCopy(async project => {
      const css = path.join(project, 'prototype/primitives/icon.css');
      await writeFile(css, `${await readFile(css, 'utf8')}\n[data-blueprint-primitive="icon"][data-blueprint-variant~="inherit"] svg { display: none; }\n`);
      const browsers = recordLaunches(t);
      await assert.rejects(
        captureBlueprint({ project, boundary: 'primitive:icon', variant: 'inherit', out: path.join(project, '..', 'icon.png') }, AbortSignal.timeout(CAPTURE_LIMIT_MS)),
        /display: contents/
      );
      assert.equal(browsers.length, 1);
      assert.equal(await closeOpenBrowsers(browsers), 0, 'The capture left its browser open.');
    });
  });
});

describe('capture crop', () => {
  it('crops a reusable whose root has display: contents to the boxes inside it', async () => {
    await withProjectCopy(async project => {
      const out = path.join(project, '..', 'icon.png');
      const result = await captureBlueprint({ project, boundary: 'primitive:icon', variant: 'inherit', out }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
      const png = await readFile(out);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [result.dimensions.width, result.dimensions.height]);
      assert.ok(result.dimensions.width > 24 && result.dimensions.width < 80, `The crop should hold the glyph and its padding, got ${JSON.stringify(result.dimensions)}.`);
    });
  });

  it('asks for a box inside a display: contents root that shows nothing', async () => {
    await withProjectCopy(async project => {
      const css = path.join(project, 'prototype/primitives/icon.css');
      await writeFile(css, `${await readFile(css, 'utf8')}\n[data-blueprint-primitive="icon"][data-blueprint-variant~="inherit"] svg { display: none; }\n`);
      await assert.rejects(
        captureBlueprint({ project, boundary: 'primitive:icon', variant: 'inherit', out: path.join(project, '..', 'icon.png') }, AbortSignal.timeout(CAPTURE_LIMIT_MS)),
        (error: Error) => {
          assert.match(error.message, /display: contents/);
          assert.match(error.message, /Fix: give an element inside the root of umbra-gaming\/primitive\/icon a visible width and height/);
          return true;
        }
      );
    });
  });
});

const MOTION_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40">
<style>
@keyframes motion-tint { from { fill: #000000; } to { fill: #ffffff; } }
.gated { fill: #0000ff; }
@media (prefers-reduced-motion: no-preference) { .gated { fill: #ff0000; } }
.css { animation: motion-tint 1s linear infinite; }
</style>
<rect class="gated" width="40" height="40"/>
<rect class="css" x="40" width="40" height="40"/>
<rect x="80" width="40" height="40" fill="#000000"><animate attributeName="fill" from="#000000" to="#ffffff" dur="1s" repeatCount="indefinite"/></rect>
</svg>`;

async function addHubMotion(project: string): Promise<void> {
  await addHubAsset(project, 'motion.svg', MOTION_SVG);
  await appendToHub(
    project,
    '<img class="hub__motion" src="../assets/art/motion.svg" alt="" width="120" height="40"><div class="hub__pulse"></div><svg class="hub__smil" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" fill="#000000"><animate attributeName="fill" from="#000000" to="#ffffff" dur="1s" repeatCount="indefinite"/></rect></svg>',
    [
      '@keyframes hub-pulse { from { background: #000000; translate: 0; } to { background: #ffffff; translate: 200px; } }',
      '[data-blueprint-screen="hub"] .hub__motion { position: absolute; top: 0; left: 0; z-index: 10; }',
      '[data-blueprint-screen="hub"] .hub__pulse { position: absolute; top: 40px; left: 0; z-index: 10; width: 40px; height: 40px; animation: hub-pulse 1s linear infinite; }',
      '[data-blueprint-screen="hub"] .hub__smil { position: absolute; top: 40px; left: 40px; z-index: 10; width: 40px; height: 40px; }'
    ].join('\n')
  );
}

/** An 8 MiB image arrives after the first paint, so each box gets its height from the image only after the page paints it. */
async function addHubPhotoStrip(project: string, imageAttributes: string): Promise<void> {
  await addHubAsset(project, 'photo.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="250"><rect width="200" height="250" fill="#336699"/><!-- ${'x'.repeat(8 * 1024 * 1024)} --></svg>`);
  await appendToHub(
    project,
    `<div class="hub__shots">${`<span class="hub__shot"><img src="../assets/art/photo.svg" alt=""${imageAttributes}></span>`.repeat(12)}</div>`,
    [
      '[data-blueprint-screen="hub"] .hub__shots { position: absolute; top: 0; left: 0; z-index: 10; display: flex; flex-wrap: wrap; gap: 12px; padding: 10px; }',
      '[data-blueprint-screen="hub"] .hub__shot { display: grid; width: 64px; height: 64px; overflow: hidden; border-radius: 12px; background: #f2f2f2; outline: 1px solid #888888; outline-offset: -1px; transform: scale(0.84); }',
      '[data-blueprint-screen="hub"] .hub__shot img { width: 100%; height: 100%; object-fit: cover; }'
    ].join('\n')
  );
}

async function readPixel(png: Buffer, x: number, y: number): Promise<number[]> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await page.evaluate(async ({ uri, left, top }) => {
      const image = new Image();
      image.src = uri;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d') as CanvasRenderingContext2D;
      context.drawImage(image, 0, 0);
      return Array.from(context.getImageData(left, top, 1, 1).data.slice(0, 3));
    }, { uri: `data:image/png;base64,${png.toString('base64')}`, left: x, top: y });
  } finally {
    await browser.close();
  }
}

describe('capture determinism', () => {
  it('gives the same pixels in 5 captures of a screen with motion in the page and in an SVG image', async () => {
    await withProjectCopy(async project => {
      await addHubMotion(project);
      const hashes: string[] = [];
      for (let run = 0; run < 5; run += 1) {
        const out = path.join(project, '..', `hub-${run}.png`);
        await captureBlueprint({ project, boundary: 'screen:hub', viewport: 'phone', out }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
        hashes.push(createHash('sha256').update(await readFile(out)).digest('hex'));
        await new Promise(resolve => setTimeout(resolve, 150 * run));
      }
      assert.equal(new Set(hashes).size, 1, `5 captures of one source gave ${new Set(hashes).size} different images.`);
    });
  });

  it('gives the same pixels when a large image sizes its clipped and scaled box after the first paint', async () => {
    const hashes: string[] = [];
    for (const imageAttributes of ['', '', ' width="200" height="250"']) {
      await withProjectCopy(async project => {
        await addHubPhotoStrip(project, imageAttributes);
        const out = path.join(project, '..', 'hub.png');
        await captureBlueprint({ project, boundary: 'screen:hub', viewport: 'phone', out }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
        hashes.push(createHash('sha256').update(await readFile(out)).digest('hex'));
      });
    }
    assert.equal(new Set(hashes).size, 1, `2 captures of a box that the image sizes and 1 capture of a box that the attributes size gave ${new Set(hashes).size} different images.`);
  });

  it('shows an SVG image as reduced motion shows it', async () => {
    await withProjectCopy(async project => {
      await addHubMotion(project);
      const out = path.join(project, '..', 'hub.png');
      await captureBlueprint({ project, boundary: 'screen:hub', viewport: 'phone', out }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
      assert.deepEqual(await readPixel(await readFile(out), 20, 20), [0, 0, 255]);
    });
  });
});

describe('capture arbitrary container width', () => {
  it('captures primitives and components at exact inner widths with 12px specimen padding', async () => {
    await withProjectCopy(async project => {
      const cardOut = path.join(project, '..', 'card-480.png');
      const cardResult = await captureBlueprint({ project, boundary: 'primitive:card', width: 480, out: cardOut }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
      const cardPng = await readFile(cardOut);
      assert.equal(cardResult.dimensions.width, 504);
      assert.deepEqual([cardPng.readUInt32BE(16), cardPng.readUInt32BE(20)], [cardResult.dimensions.width, cardResult.dimensions.height]);

      const compOut = path.join(project, '..', 'edition-360.png');
      const compResult = await captureBlueprint({ project, boundary: 'component:edition-card', width: 360, out: compOut }, AbortSignal.timeout(CAPTURE_LIMIT_MS));
      const compPng = await readFile(compOut);
      assert.equal(compResult.dimensions.width, 384);
      assert.deepEqual([compPng.readUInt32BE(16), compPng.readUInt32BE(20)], [compResult.dimensions.width, compResult.dimensions.height]);
    });
  });

  it('rejects invalid or conflicting width arguments with Fix instructions', async () => {
    await withProjectCopy(async project => {
      const out = path.join(project, '..', 'bad.png');
      await assert.rejects(
        captureBlueprint({ project, boundary: 'screen:hub', width: 320, out }),
        /Screen captures use a declared viewport preset[^]*Fix: /
      );
      await assert.rejects(
        captureBlueprint({ project, boundary: 'primitive:card', viewport: 'phone', width: 320, out }),
        /Pass either viewport or width, not both[^]*Fix: /
      );
      await assert.rejects(
        captureBlueprint({ project, boundary: 'primitive:card', width: 120, out }),
        /must be an integer between 160 and 2400[^]*Fix: /
      );
    });
  });
});

