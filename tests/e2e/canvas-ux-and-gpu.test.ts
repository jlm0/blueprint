import assert from 'node:assert/strict';
import { access, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle } from '../../src/core/types';
import { serveBlueprint } from '../../src/mcp/operations';
import { settleFileEvents } from '../support/serve-watched';

const miraRoot = 'fixtures/valid/mira-ai/design/blueprint';
const umbraRoot = 'fixtures/valid/umbra-gaming/design/blueprint';
const meridianRoot = 'fixtures/valid/meridian-finance/design/blueprint';
const CHROME_156_PATH = path.join(
  homedir(),
  'Library',
  'Caches',
  'ms-playwright',
  'chromium-1248',
  'chrome-mac-arm64',
  'Google Chrome for Testing.app',
  'Contents',
  'MacOS',
  'Google Chrome for Testing'
);

let server: ViteDevServer;
let browser: Browser;
let baseUrl: string;

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function openBundle(bundle: BlueprintProjectBundle, query = '?board=screens'): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.addInitScript(projectBundle => {
    Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
  }, bundle);
  await page.goto(`${baseUrl}/${query}`);
  await page.waitForSelector('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]', { timeout: 15_000 });
  return page;
}

describe('Blueprint canvas UX, comparison, collaboration, and WebGPU/fallback rendering', () => {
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

  it('previews hovered boundaries with kind:localId, clicks to select, and steps hierarchy with ArrowUp/ArrowDown', async () => {
    const bundle = await loadProjectFromFs(miraRoot);
    const page = await openBundle(bundle, '?board=screens');
    try {
      const buttonBox = await page.locator('.frame[data-screen-id="workspace"] [data-blueprint-primitive="button"]').first().boundingBox();
      assert.ok(buttonBox, 'Expected a rendered button primitive inside workspace');

      await page.mouse.move(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
      const pill = page.locator('.bp-chrome-hover-pill');
      await pill.waitFor({ state: 'visible', timeout: 5_000 });
      const hoverText = (await pill.textContent())?.trim() ?? '';
      assert.match(hoverText, /^[a-z-]+:[a-z0-9/-]+$/i, `Expected kind:localId hover pill, received "${hoverText}"`);

      await page.mouse.click(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
      const crumbs = page.locator('.bp-chrome-selection-crumb');
      await crumbs.first().waitFor({ state: 'visible', timeout: 5_000 });
      const initialActive = await page.locator('.bp-chrome-selection-crumb[aria-pressed="true"]').textContent();

      await page.keyboard.press('ArrowUp');
      const steppedUp = await page.locator('.bp-chrome-selection-crumb[aria-pressed="true"]').textContent();
      assert.notEqual(steppedUp, initialActive, 'ArrowUp should step selection up to parent boundary');

      await page.keyboard.press('ArrowDown');
      const steppedDown = await page.locator('.bp-chrome-selection-crumb[aria-pressed="true"]').textContent();
      assert.equal(steppedDown, initialActive, 'ArrowDown should return selection to child boundary');

      await page.keyboard.press('Escape');
      await page.locator('.bp-chrome-selection').waitFor({ state: 'hidden', timeout: 5_000 });
    } finally {
      await page.close();
    }
  });

  it('supports zoom bar buttons, keyboard shortcuts, Space-pan guard on buttons, and per-page camera memory', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const page = await openBundle(bundle, '?board=screens');
    try {
      const readout = page.locator('.bp-chrome-zoom-readout');
      const readScale = async (): Promise<number> => page.locator('#world').evaluate(el => {
        const m = /matrix\(([^,]+)/.exec(getComputedStyle(el).transform);
        return m ? Number(m[1]) : 1;
      });

      const initialScale = await readScale();
      await page.locator('.bp-chrome-zoom-in').click();
      await page.waitForTimeout(150);
      assert.ok((await readScale()) > initialScale, '+ button should zoom in');

      await page.locator('.bp-chrome-zoom-out').click();
      await page.waitForTimeout(150);
      await page.keyboard.press('Equal');
      await page.waitForTimeout(150);
      assert.ok((await readScale()) > initialScale, 'Equal/+ shortcut should zoom in');

      await page.keyboard.press('Control+0');
      await page.waitForFunction(() => document.querySelector('.bp-chrome-zoom-readout')?.textContent === '100%', undefined, { timeout: 5_000 });
      assert.ok(Math.abs((await readScale()) - 1) < 0.02, 'Ctrl+0 should reset zoom to 100%');

      await page.keyboard.press('Minus');
      await page.waitForTimeout(150);
      assert.ok((await readScale()) < 1, 'Minus shortcut should zoom out');

      await page.keyboard.press('Shift+Digit1');
      await page.waitForTimeout(350);
      const fitText = (await readout.textContent())?.trim() ?? '';
      assert.match(fitText, /^\d+%$/);

      await page.keyboard.press('Shift+Digit2');
      await page.waitForTimeout(350);

      // Space pressed on a focused control must activate the button, not stick Space-pan.
      await page.locator('.bp-chrome-zoom-in').focus();
      await page.keyboard.down('Space');
      assert.equal(await page.locator('#viewport.pan-ready').count(), 0, 'Space on focused button must not enter pan-ready');
      await page.keyboard.up('Space');

      // Space on canvas enters pan-ready and clears cleanly on window blur.
      await page.locator('#viewport').evaluate(el => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        el.focus();
      });
      await page.keyboard.down('Space');
      await page.waitForSelector('#viewport.pan-ready', { timeout: 3_000 });
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.waitForFunction(() => !document.querySelector('#viewport')?.classList.contains('pan-ready'), undefined, { timeout: 3_000 });

      // Per-page camera memory: customize page A camera, switch to page B, return to page A.
      await page.locator('#viewport').dispatchEvent('wheel', { deltaX: -140, deltaY: -80, bubbles: true });
      await page.waitForTimeout(150);
      const remembered = await page.locator('#world').getAttribute('style');
      await page.locator('.bp-chrome-nav-group-label[data-page="ledger"]').click();
      await page.waitForSelector('.board-screens .frame[data-screen-id="transactions"]', { timeout: 5_000 });
      await page.locator('.bp-chrome-nav-group-label[data-page="overview"]').click();
      await page.waitForSelector('.board-screens .frame[data-screen-id="overview"]', { timeout: 5_000 });
      const restored = await page.locator('#world').getAttribute('style');
      assert.equal(restored, remembered, 'Returning to Overview page should restore saved camera coordinates');
    } finally {
      await page.close();
    }
  });

  it('keeps window chrome intact and screen labels consistent across zoom-out, zoom-in, and mid-gesture transitions', async t => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const verifyZoomBehavior = async (
      targetBrowser: Browser,
      pageQuery: string,
      frameType: 'mobile' | 'desktop',
      waitForWebGpu: boolean
    ): Promise<void> => {
      const page = await targetBrowser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await page.addInitScript(projectBundle => {
          Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
        }, bundle);
        await page.goto(`${baseUrl}/${pageQuery}`);
        if (waitForWebGpu) {
          await page.waitForFunction(
            () => window.__BLUEPRINT_RENDERER__?.mode === 'webgpu' && (window.__BLUEPRINT_RENDERER__?.frameCount ?? 0) >= 2,
            undefined,
            { timeout: 15_000 }
          );
          await page.waitForSelector('.frame[data-gpu-backed="true"]', { timeout: 10_000 });
        } else {
          await page.waitForSelector('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]', { timeout: 15_000 });
        }

        // 1. Zoom in deeply (~210%): label chip stays compact (~22-34px) and gap to frame stays steady.
        await page.locator('#viewport').dispatchEvent('wheel', { ctrlKey: true, deltaY: -135, clientX: 720, clientY: 450, bubbles: true });
        await page.waitForTimeout(250);
        const deepIn = await page.evaluate(() => {
          const slot = document.querySelector('.board-screens .frame-slot');
          const chip = slot?.querySelector('.bp-chrome-frame-chip');
          const frame = slot?.querySelector('.frame');
          const cr = chip?.getBoundingClientRect();
          const fr = frame?.getBoundingClientRect();
          return {
            scale: Number(/scale\(([^)]+)\)/.exec(document.querySelector<HTMLElement>('#world')?.style.transform ?? '')?.[1] ?? 1),
            chipHeight: cr?.height ?? 0,
            gap: cr && fr ? fr.top - cr.bottom : -1
          };
        });
        assert.ok(deepIn.scale > 1.8, `Expected zoomed-in scale > 1.8, got ${deepIn.scale}`);
        assert.ok(deepIn.chipHeight >= 20 && deepIn.chipHeight <= 36, `Expected steady chip height 20-36px, got ${deepIn.chipHeight}`);
        assert.ok(deepIn.gap >= 5 && deepIn.gap <= 20, `Expected steady gap 5-20px, got ${deepIn.gap}`);

        // 2. Zoom out: chrome remains visible and compact mobile label truncates with ellipsis + dot inside chip.
        const outDelta = frameType === 'mobile' ? 185 : 340;
        await page.locator('#viewport').dispatchEvent('wheel', { ctrlKey: true, deltaY: outDelta, clientX: 720, clientY: 450, bubbles: true });
        await page.waitForTimeout(250);
        const zoomedOut = await page.evaluate(type => {
          const slot = document.querySelector<HTMLElement>('.board-screens .frame-slot');
          const chip = slot?.querySelector<HTMLElement>('.bp-chrome-frame-chip');
          const name = chip?.querySelector<HTMLElement>('.frame-name');
          const dot = chip?.querySelector<HTMLElement>('.dot');
          const chrome = slot?.querySelector<HTMLElement>(type === 'mobile' ? '.status-bar' : '.browser-bar');
          const indicator = slot?.querySelector<HTMLElement>('.home-indicator');
          const cr = chip?.getBoundingClientRect();
          const dr = dot?.getBoundingClientRect();
          return {
            density: slot?.dataset.headDensity,
            chromeDisplay: chrome ? getComputedStyle(chrome).display : null,
            indicatorDisplay: indicator ? getComputedStyle(indicator).display : null,
            nameOverflow: name ? getComputedStyle(name).textOverflow : null,
            dotInsideLeft: cr && dr ? dr.left >= cr.left - 1 : false
          };
        }, frameType);
        assert.equal(zoomedOut.density, 'compact', `Expected compact label density when zoomed out on ${frameType}`);
        assert.notEqual(zoomedOut.chromeDisplay, 'none', `Window chrome must stay visible when zoomed out on ${frameType}`);
        if (frameType === 'mobile') {
          assert.notEqual(zoomedOut.indicatorDisplay, 'none', 'Mobile home indicator must stay visible when zoomed out');
        }
        assert.equal(zoomedOut.nameOverflow, 'ellipsis', 'Compact frame label must truncate with ellipsis');
        assert.equal(zoomedOut.dotInsideLeft, true, 'Compact frame label must preserve leading dot inside chip');

        // 3. Zoom back in mid-gesture (checked within 25ms, well before 120ms settle): density and scale update live.
        await page.locator('#viewport').dispatchEvent('wheel', { ctrlKey: true, deltaY: -180, clientX: 720, clientY: 450, bubbles: true });
        await page.waitForTimeout(25);
        const midGesture = await page.evaluate(() => {
          const slot = document.querySelector<HTMLElement>('.board-screens .frame-slot');
          const head = slot?.querySelector<HTMLElement>('.bp-chrome-frame-head');
          const cr = head?.querySelector('.bp-chrome-frame-chip')?.getBoundingClientRect();
          return {
            gesturing: document.querySelector<HTMLElement>('#viewport')?.dataset.gesturing,
            density: slot?.dataset.headDensity,
            headScale: head?.style.scale ?? '',
            chipHeight: cr?.height ?? 0
          };
        });
        assert.equal(midGesture.gesturing, 'true', 'Should still be mid-gesture before 120ms settle');
        assert.equal(midGesture.density, 'full', 'Frame head density should update live mid-gesture on zoom-in');
        assert.ok(midGesture.chipHeight >= 20 && midGesture.chipHeight <= 36, `Chip height mid-gesture should stay steady, got ${midGesture.chipHeight}`);
      } finally {
        await page.close();
      }
    };

    await verifyZoomBehavior(browser, '?board=screens&page=overview&renderer=dom', 'desktop', false);
    await verifyZoomBehavior(browser, '?board=screens&page=phone&renderer=dom', 'mobile', false);

    if (await fileExists(CHROME_156_PATH)) {
      const gpuBrowser = await chromium.launch({
        executablePath: CHROME_156_PATH,
        headless: true,
        ignoreDefaultArgs: ['--disable-gpu'],
        args: ['--headless=new', '--enable-features=CanvasDrawElement', '--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=metal']
      });
      try {
        await verifyZoomBehavior(gpuBrowser, '?board=screens&page=overview&renderer=gpu', 'desktop', true);
        await verifyZoomBehavior(gpuBrowser, '?board=screens&page=phone&renderer=gpu', 'mobile', true);
      } finally {
        await gpuBrowser.close();
      }
    } else {
      t.diagnostic(`Skipping live Chrome 156 WebGPU zoom test (${CHROME_156_PATH} not installed).`);
    }
  });

  it('toggles instant zero-flash Before/After, draggable split Wipe, sidebar change dots, agent beacon, and flow connectors', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'blueprint-canvas-ux-'));
    const projectDir = path.join(tempDir, 'design/blueprint');
    let served: Awaited<ReturnType<typeof serveBlueprint>> | undefined;
    let page: Page | undefined;

    try {
      await cp(meridianRoot, projectDir, { recursive: true });
      await settleFileEvents(projectDir);
      served = await serveBlueprint({ project: projectDir, port: 0 });
      page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
      await page.goto(`${served.url}?board=screens&page=overview`);
      await page.waitForSelector('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]', { timeout: 15_000 });

      // Trigger a visible edit on overview screen to test sidebar change dots, zero-flash Before/After, and draggable Wipe.
      const overviewHtml = path.join(projectDir, 'prototype/screens/overview.html');
      const rawOverview = await readFile(overviewHtml, 'utf8');
      await writeFile(overviewHtml, rawOverview.replace('<h1>Good morning, Ari</h1>', '<h1>Good evening, Ari</h1>'), 'utf8');
      await page.waitForSelector('.bp-chrome-changes:not([hidden])', { timeout: 20_000 });

      // Sidebar change dot appears on modified screen AND parent page group label.
      await page.waitForSelector('.bp-chrome-item[data-screen="overview"][data-changed="true"]', { timeout: 10_000 });
      await page.waitForSelector('.bp-chrome-nav-group-label[data-page="overview"][data-changed="true"]', { timeout: 10_000 });

      // Stamp frame-slot to verify zero-flash in-place Before/After & Wipe transitions never recreate the slot.
      await page.evaluate(() => {
        for (const slot of document.querySelectorAll<HTMLElement>('.frame-slot')) slot.dataset.zeroFlash = 'kept';
      });

      await page.locator('.bp-chrome-changes-toggle').click();
      await page.waitForSelector('.canonical-prototype-screen[data-change-view="before"] > .bp-chrome-before-surface', { timeout: 5_000 });
      assert.equal(await page.locator('.frame-slot[data-zero-flash="kept"]').count(), 2, 'Before toggle must not tear down frame slots');

      await page.locator('.bp-chrome-changes-wipe').click();
      const handle = page.locator('.bp-chrome-wipe-handle').first();
      await handle.waitFor({ state: 'visible', timeout: 5_000 });
      const handleBox = await handle.boundingBox();
      assert.ok(handleBox, 'Wipe handle should have layout bounds');
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(handleBox.x + 80, handleBox.y + handleBox.height / 2, { steps: 4 });
      await page.mouse.up();
      const valueNow = Number(await handle.getAttribute('aria-valuenow'));
      assert.ok(valueNow > 50, `Dragging wipe handle right should increase aria-valuenow > 50, got ${valueNow}`);
      assert.equal(await page.locator('.frame-slot[data-zero-flash="kept"]').count(), 2, 'Wipe drag must keep frame slots in place');

      await page.locator('.bp-chrome-changes-dismiss').click();
      await page.locator('.bp-chrome-changes').waitFor({ state: 'hidden', timeout: 5_000 });

      // Flow connectors toggle via Shift+F (link overview -> overview-v2 on the overview page).
      await writeFile(overviewHtml, rawOverview.replace('href="/transactions"', 'href="#screen:overview-v2"'), 'utf8');
      await page.waitForFunction(() => document.querySelector('.frame[data-screen-id="overview"] .canonical-prototype-surface')?.shadowRoot?.innerHTML.includes('#screen:overview-v2'), undefined, { timeout: 15_000 });
      await page.keyboard.press('Shift+F');
      await page.waitForSelector('.bp-chrome-flows-toggle[aria-pressed="true"]', { timeout: 5_000 });
      await page.locator('.bp-chrome-flow-layer .bp-chrome-flow-path[data-flow-from="overview"][data-flow-to="overview-v2"]').waitFor({ state: 'attached', timeout: 5_000 });
      await page.locator('.bp-chrome-flows-toggle').click();
      assert.equal(await page.locator('.bp-chrome-flow-path').count(), 0, 'Toggling flows off should clear connector paths');
    } finally {
      await page?.close();
      await served?.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('supports Exploration split-wipe Compare toggle and off-screen agent beacon navigation', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'blueprint-beacon-'));
    const projectDir = path.join(tempDir, 'design/blueprint');
    let served: Awaited<ReturnType<typeof serveBlueprint>> | undefined;
    let page: Page | undefined;

    try {
      await cp(miraRoot, projectDir, { recursive: true });
      const bundle = await loadProjectFromFs(miraRoot);
      // Test Exploration Compare wipe button cleanly via Vite dev bundle injection.
      const workspaceScreen = bundle.screens.screens.find(s => s.id === 'workspace')!;
      const cloneBundle = structuredClone(bundle);
      const source = cloneBundle.prototypeSourceContents[workspaceScreen.prototype.source]!;
      cloneBundle.prototypeSourceContents['prototype/explorations/alt.html'] = source.replace('Three drivers', 'Alternate drivers');
      cloneBundle.prototypeSourceContents['prototype/explorations/alt.css'] = cloneBundle.prototypeSourceContents[workspaceScreen.prototype.styles[0]!]!;
      cloneBundle.explorations.explorations.push({
        id: 'wipe-test',
        title: 'Wipe test',
        intent: 'Compare variant.',
        lifecycle: 'active',
        target: {
          screenId: 'workspace',
          state: 'default',
          framePresetId: 'desktop-web',
          baseDigest: 'b'.repeat(64),
          baseline: {
            screen: structuredClone(workspaceScreen),
            prototype: {
              source: workspaceScreen.prototype.source,
              styles: [...workspaceScreen.prototype.styles],
              assetRefs: [...workspaceScreen.prototype.assetRefs]
            }
          }
        },
        candidates: [{
          id: 'alt',
          label: 'Alt',
          prototype: { source: 'prototype/explorations/alt.html', styles: ['prototype/explorations/alt.css'], assetRefs: [...workspaceScreen.prototype.assetRefs] }
        }]
      });

      const expPage = await openBundle(cloneBundle, '?board=screens&exploration=wipe-test');
      try {
        const compareBtn = expPage.locator('.frame-slot[data-exploration-candidate-id="alt"] .bp-chrome-frame-compare');
        await compareBtn.click();
        await expPage.locator('.frame-slot[data-exploration-candidate-id="alt"] .bp-chrome-wipe-handle').waitFor({ state: 'visible', timeout: 5_000 });
        assert.equal(await compareBtn.getAttribute('aria-pressed'), 'true');
        await compareBtn.click();
        assert.equal(await compareBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(await expPage.locator('.frame-slot[data-exploration-candidate-id="alt"] .bp-chrome-wipe-handle').count(), 0);
      } finally {
        await expPage.close();
      }

      // Now verify off-screen agent beacon + Jump button using serveBlueprint & Codex activity hook.
      const { spawn } = await import('node:child_process');
      await settleFileEvents(projectDir);
      served = await serveBlueprint({ project: projectDir, port: 0 });
      page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.goto(`${served.url}?board=screens`);
      await page.waitForSelector('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]', { timeout: 15_000 });

      // Pan workspace far off-screen.
      await page.locator('#viewport').dispatchEvent('wheel', { deltaX: 5000, deltaY: 5000, bubbles: true });
      await page.waitForTimeout(200);

      // Fire Codex PreToolUse hook targeting workspace.css.
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [path.resolve('dist/mcp/codex-activity-hook.js')], { cwd: tempDir, stdio: ['pipe', 'pipe', 'pipe'] });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error(`Hook exit ${code}`)));
        child.stdin.end(JSON.stringify({
          session_id: 'beacon-test',
          turn_id: 'turn-beacon',
          cwd: tempDir,
          hook_event_name: 'PreToolUse',
          tool_name: 'functions.exec',
          tool_use_id: 'tool-beacon',
          tool_input: 'await tools.apply_patch("*** Update File: design/blueprint/prototype/screens/workspace.css")'
        }));
      });

      await page.locator('.bp-chrome-agent-jump').waitFor({ state: 'visible', timeout: 10_000 });
      const beacon = page.locator('.bp-chrome-offscreen-beacon');
      await beacon.waitFor({ state: 'visible', timeout: 10_000 });
      await beacon.click();
      await page.waitForTimeout(450);
      await beacon.waitFor({ state: 'hidden', timeout: 5_000 });
    } finally {
      await page?.close();
      await served?.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('virtualizes 64 screens cleanly in DOM fallback mode without UI stalls', async () => {
    const source = await loadProjectFromFs(meridianRoot);
    const bundle = JSON.parse(JSON.stringify(source)) as BlueprintProjectBundle;
    bundle.screens.pages = [{ id: 'all', name: 'All 64', description: 'Large stress board.' }];
    const baseScreens = bundle.screens.screens.slice(0, 4);
    bundle.screens.screens = Array.from({ length: 16 }, (_, copy) => baseScreens.map(screen => ({
      ...structuredClone(screen),
      id: `${screen.id}-stress-${copy + 1}`,
      name: `${screen.name} ${copy + 1}`,
      page: 'all',
      productionRelationship: { kind: 'new-route' as const, notes: [], ...screen.productionRelationship, routePath: `/stress-${Math.floor(copy / 4)}` }
    }))).flat();

    const page = await openBundle(bundle, '?board=screens&renderer=dom');
    try {
      const counts = await page.evaluate(() => ({
        total: document.querySelectorAll('.board-screens .frame-slot').length,
        mounted: document.querySelectorAll('.board-screens .canonical-prototype-surface').length,
        mode: window.__BLUEPRINT_RENDERER__?.mode
      }));
      assert.ok(counts.total >= 64, `Expected >= 64 slots, got ${counts.total}`);
      assert.ok(counts.mounted <= 32, `DOM fallback must cap live surfaces at <= 32, got ${counts.mounted}`);
      assert.equal(counts.mode, 'dom');
    } finally {
      await page.close();
    }
  });

  it('accelerates screens via WebGPU HTML-in-Canvas on Chrome 156 and falls back cleanly on Firefox and WebKit', async t => {
    if (await fileExists(CHROME_156_PATH)) {
      const served = await serveBlueprint({ project: umbraRoot, port: 0 });
      const gpuBrowser = await chromium.launch({
        executablePath: CHROME_156_PATH,
        headless: true,
        ignoreDefaultArgs: ['--disable-gpu'],
        args: ['--headless=new', '--enable-features=CanvasDrawElement', '--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=metal']
      });
      const errors: string[] = [];
      try {
        const page = await gpuBrowser.newPage({ viewport: { width: 1440, height: 900 } });
        page.on('pageerror', err => errors.push(err.message));
        await page.goto(`${served.url}?board=screens`, { waitUntil: 'load' });
        await page.waitForFunction(() => window.__BLUEPRINT_RENDERER__?.mode === 'webgpu', undefined, { timeout: 15_000 });
        await page.waitForSelector('.frame[data-gpu-backed="true"]', { timeout: 10_000 });
        await page.waitForFunction(() => (window.__BLUEPRINT_RENDERER__?.frameCount ?? 0) >= 2, undefined, { timeout: 10_000 });
        const shot = await page.locator('.frame').first().screenshot();
        assert.ok(shot.length > 5000, 'WebGPU-backed frame screenshot must contain non-blank rendered pixels');

        // Verify page switch cleanly unregisters prior page nodes.
        const initialScreens = await page.evaluate(() => window.__BLUEPRINT_RENDERER__?.screens ?? 0);
        assert.ok(initialScreens >= 1);
        await page.locator('.bp-chrome-nav-group-label[data-page="landing"]').click();
        await page.waitForSelector('.frame[data-screen-id="launch"][data-gpu-backed="true"]', { timeout: 10_000 });
        assert.equal(errors.length, 0, `Unexpected page errors in Chrome 156 WebGPU mode: ${errors.join('; ')}`);
      } finally {
        await gpuBrowser.close();
        await served.close();
      }
    } else {
      t.diagnostic(`Skipping live Chrome 156 WebGPU probe (${CHROME_156_PATH} not installed).`);
    }

    for (const [name, browserType] of [['firefox', firefox], ['webkit', webkit]] as const) {
      const execPath = browserType.executablePath();
      if (!(await fileExists(execPath))) {
        t.diagnostic(`Skipping ${name} DOM fallback probe (${execPath} not installed).`);
        continue;
      }
      const crossBrowser = await browserType.launch();
      const errors: string[] = [];
      try {
        const bundle = await loadProjectFromFs(miraRoot);
        const page = await crossBrowser.newPage({ viewport: { width: 1280, height: 800 } });
        page.on('pageerror', err => errors.push(err.message));
        await page.addInitScript(projectBundle => {
          Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
        }, bundle);
        await page.goto(`${baseUrl}/?board=screens`, { waitUntil: 'load' });
        await page.waitForSelector('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]', { timeout: 15_000 });
        const mode = await page.evaluate(() => window.__BLUEPRINT_RENDERER__?.mode);
        assert.equal(mode, 'dom', `${name} must use DOM fallback mode cleanly`);
        assert.equal(errors.length, 0, `${name} fallback had page errors: ${errors.join('; ')}`);
      } finally {
        await crossBrowser.close();
      }
    }
  });

  it('rasterizes 50+ overview screens in Chrome 156 WebGPU mode without spinning or stalling', async t => {
    if (!(await fileExists(CHROME_156_PATH))) {
      t.diagnostic(`Skipping 50+ screen Chrome 156 WebGPU stress test (${CHROME_156_PATH} not installed).`);
      return;
    }

    const source = await loadProjectFromFs(meridianRoot);
    const bundle = JSON.parse(JSON.stringify(source)) as BlueprintProjectBundle;
    bundle.screens.pages = [{ id: 'all', name: 'All 52', description: 'Dense multi-screen overview.' }];
    const baseScreens = bundle.screens.screens.slice(0, 4).map(screen => ({
      ...screen,
      prototype: {
        ...screen.prototype,
        reviewConditions: screen.prototype.reviewConditions.slice(0, 1)
      }
    }));
    bundle.screens.screens = Array.from({ length: 13 }, (_, copy) => baseScreens.map(screen => ({
      ...structuredClone(screen),
      id: `${screen.id}-gpu-${copy + 1}`,
      name: `${screen.name} ${copy + 1}`,
      page: 'all',
      productionRelationship: { kind: 'new-route' as const, notes: [], ...screen.productionRelationship, routePath: `/gpu-${Math.floor(copy / 3)}` }
    }))).flat();

    const gpuBrowser = await chromium.launch({
      executablePath: CHROME_156_PATH,
      headless: true,
      ignoreDefaultArgs: ['--disable-gpu'],
      args: ['--headless=new', '--enable-features=CanvasDrawElement', '--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=metal']
    });
    const errors: string[] = [];
    try {
      const page = await gpuBrowser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on('pageerror', err => errors.push(err.message));
      await page.addInitScript(projectBundle => {
        Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
      }, bundle);
      await page.goto(`${baseUrl}/?board=screens&renderer=gpu`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => window.__BLUEPRINT_RENDERER__?.mode === 'webgpu' && (window.__BLUEPRINT_RENDERER__?.screens ?? 0) > 0,
        undefined,
        { timeout: 15_000 }
      );
      await page.keyboard.press('Shift+Digit1');
      await page.waitForFunction(
        () => (window.__BLUEPRINT_RENDERER__?.screens ?? 0) >= 52
          && document.querySelectorAll('.frame[data-gpu-backed="true"]').length >= 52,
        undefined,
        { timeout: 25_000 }
      );

      await page.waitForFunction(() => (window.__BLUEPRINT_RENDERER__?.frameCount ?? 0) >= 2, undefined, { timeout: 10_000 });
      await page.waitForFunction(() => {
        const current = window.__BLUEPRINT_RENDERER__?.frameCount ?? 0;
        const w = window as unknown as { __idleSample?: { at: number; frame: number } };
        const now = performance.now();
        if (!w.__idleSample || w.__idleSample.frame !== current) {
          w.__idleSample = { at: now, frame: current };
          return false;
        }
        return now - w.__idleSample.at >= 250;
      }, undefined, { timeout: 15_000 });

      const idleStart = await page.evaluate(() => window.__BLUEPRINT_RENDERER__?.frameCount ?? 0);
      await page.waitForTimeout(450);
      const status = await page.evaluate(() => ({
        renderer: window.__BLUEPRINT_RENDERER__,
        gpuBacked: document.querySelectorAll('.frame[data-gpu-backed="true"]').length,
        worldSurfaces: document.querySelectorAll('.board-screens .canonical-prototype-surface').length
      }));

      assert.equal(status.renderer?.mode, 'webgpu');
      assert.ok(status.gpuBacked >= 52, `Expected >= 52 WebGPU-backed screens, got ${status.gpuBacked}`);
      assert.equal(status.worldSurfaces, 0, 'WebGPU mode must mount screen surfaces directly inside GPU macro-pages rather than #world');
      assert.ok(
        (status.renderer?.frameCount ?? 0) - idleStart <= 2,
        `WebGPU backend kept spinning while idle: ${idleStart} -> ${status.renderer?.frameCount}`
      );

      await page.locator('#viewport').dispatchEvent('wheel', { deltaX: 240, deltaY: 160, bubbles: true });
      await page.waitForTimeout(200);
      assert.equal(errors.length, 0, `Unexpected page errors in 52-screen WebGPU mode: ${errors.join('; ')}`);
    } finally {
      await gpuBrowser.close();
    }
  });
});
