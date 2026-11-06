import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle } from '../../src/core/types';

const meridianRoot = 'fixtures/valid/meridian-finance/design/blueprint';
const COPIES = 16;
const VISIBLE_FRAMES = 36;

let server: ViteDevServer;
let browser: Browser;
let baseUrl: string;

describe('Blueprint frame remount', () => {
  before(async () => {
    server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address !== 'object') throw new Error('Vite test server did not expose a port.');
    baseUrl = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch();
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  it('keeps each frame painted when a pan returns to frames that unmounted', async () => {
    const bundle = manyScreensOnOnePage(await loadProjectFromFs(meridianRoot));
    const page = await browser.newPage({ viewport: { width: 1512, height: 900 }, deviceScaleFactor: 1 });
    await page.addInitScript({ content: 'globalThis.__name = target => target;' });
    await page.addInitScript(projectBundle => {
      Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
      const thumbnailUrls: string[] = [];
      Object.defineProperty(window, '__thumbnailUrls', { value: thumbnailUrls });
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = object => {
        const url = createObjectURL(object);
        thumbnailUrls.push(url);
        return url;
      };
    }, bundle);
    try {
      await page.goto(`${baseUrl}?board=screens`);
      await page.locator('.board-screens .canonical-prototype-iframe').first().waitFor({ state: 'attached', timeout: 10000 });
      const view = await page.locator('#viewport').boundingBox();
      assert.ok(view);
      const corner = await page.locator('.board-screens .canonical-prototype-screen').first().evaluate(host => {
        const box = host.getBoundingClientRect();
        return { x: box.left, y: box.top };
      });
      await page.mouse.move(Math.max(view.x + 8, corner.x), Math.max(view.y + 8, corner.y));
      await page.keyboard.down('Control');
      for (let step = 0; step < 60 && (await visibleFrameCount(page)) < VISIBLE_FRAMES; step += 1) await page.mouse.wheel(0, 8);
      await page.keyboard.up('Control');
      await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
      assert.ok(await visibleFrameCount(page) >= VISIBLE_FRAMES, `The board must show at least ${VISIBLE_FRAMES} frames, or the mount cap never unmounts a visible frame.`);

      await page.waitForFunction(() => document.querySelectorAll('.board-screens .canonical-prototype-iframe').length >= 32, undefined, { timeout: 20000 });
      const loaded = await page.locator('.board-screens .canonical-prototype-screen:has(> .canonical-prototype-iframe)').evaluateAll(hosts => {
        for (const host of hosts) (host as HTMLElement).dataset.testLoaded = 'true';
        return hosts.length;
      });
      await page.waitForFunction(count => (window as unknown as { __thumbnailUrls: string[] }).__thumbnailUrls.length >= count, loaded, { timeout: 60000 });
      await page.evaluate(() => {
        const loads = new WeakSet<EventTarget>();
        const remounted = new WeakSet<HTMLIFrameElement>();
        const watch = { remounts: 0, blank: new Set<string>(), running: true };
        Object.defineProperty(window, '__remountWatch', { value: watch });
        document.addEventListener('load', event => {
          if (event.target) loads.add(event.target);
        }, true);
        new MutationObserver(records => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (!(node instanceof HTMLIFrameElement) || node.parentElement?.dataset.testLoaded !== 'true') continue;
              remounted.add(node);
              watch.remounts += 1;
            }
          }
        }).observe(document.querySelector('.board-screens')!, { childList: true, subtree: true });
        const tick = (): void => {
          if (!watch.running) return;
          const view = document.getElementById('viewport')!.getBoundingClientRect();
          for (const host of document.querySelectorAll<HTMLElement>('.board-screens [data-test-loaded="true"]')) {
            const iframe = host.querySelector<HTMLIFrameElement>(':scope > .canonical-prototype-iframe');
            if (!iframe || !remounted.has(iframe) || loads.has(iframe)) continue;
            const box = host.getBoundingClientRect();
            if (box.right <= view.left || box.left >= view.right || box.bottom <= view.top || box.top >= view.bottom) continue;
            const thumbnail = host.querySelector<HTMLImageElement>('.bp-chrome-frame-placeholder-thumbnail');
            const shown = thumbnail !== null && thumbnail.getBoundingClientRect().width > 0 && getComputedStyle(thumbnail).visibility === 'visible';
            if (!shown) watch.blank.add(host.closest<HTMLElement>('.frame')?.dataset.boundaryId ?? 'unknown');
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const away = view.width * 3;
      await page.mouse.wheel(away, 0);
      await page.waitForFunction(() => document.querySelectorAll('[data-test-loaded="true"] > .canonical-prototype-iframe').length === 0, undefined, { timeout: 10000 });
      await page.mouse.wheel(-away, 0);
      await page.waitForFunction(() => document.querySelectorAll('[data-test-loaded="true"] > .canonical-prototype-iframe').length >= 32, undefined, { timeout: 15000 });
      await page.waitForTimeout(500);
      const result = await page.evaluate(() => {
        const watch = (window as unknown as { __remountWatch: { remounts: number; blank: Set<string>; running: boolean } }).__remountWatch;
        watch.running = false;
        return { remounts: watch.remounts, blank: [...watch.blank] };
      });
      assert.ok(result.remounts >= 32, `The pan back must remount the frames that loaded before, or this test proves nothing. Remounts: ${result.remounts}.`);
      assert.deepEqual(result.blank, [], `A remounted frame hid its thumbnail before its iframe loaded. Remounts: ${result.remounts}.`);
    } finally {
      await page.close();
    }
  });
});

function manyScreensOnOnePage(source: BlueprintProjectBundle): BlueprintProjectBundle {
  const bundle = JSON.parse(JSON.stringify(source)) as BlueprintProjectBundle;
  bundle.screens.pages = [{ id: 'all', name: 'All screens', description: 'Every screen of the fixture.' }];
  const phones = bundle.screens.screens.flatMap(screen => {
    const reviewConditions = screen.prototype.reviewConditions.filter(condition => condition.framePresetId === 'phone');
    return reviewConditions.length > 0 ? [{ ...screen, prototype: { ...screen.prototype, reviewConditions } }] : [];
  });
  bundle.screens.screens = Array.from({ length: COPIES }, (_, index) => index + 1).flatMap(copy => phones.map(screen => ({
    ...structuredClone(screen),
    id: `${screen.id}-copy-${copy}`,
    name: `${screen.name} copy ${copy}`,
    page: 'all',
    productionRelationship: { kind: 'new-route' as const, notes: [], ...screen.productionRelationship, routePath: `/row-${Math.ceil(copy / 4)}` }
  })));
  return bundle;
}

async function visibleFrameCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const view = document.getElementById('viewport')!.getBoundingClientRect();
    return [...document.querySelectorAll('.board-screens .canonical-prototype-screen')].filter(host => {
      const box = host.getBoundingClientRect();
      return box.right > view.left && box.left < view.right && box.bottom > view.top && box.top < view.bottom;
    }).length;
  });
}
