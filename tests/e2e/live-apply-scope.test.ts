import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type Browser, type Page, chromium } from 'playwright';
import { type BlueprintServeHandle, serveBlueprint } from '../../src/mcp/operations';
import { settleFileEvents } from '../support/serve-watched';

const PAGE_ID = 'mobile';
const SCREEN_IDS = ['live-a', 'live-b', 'live-c', 'live-d'];

async function writeProject(project: string): Promise<void> {
  await cp(path.resolve('starter/design/blueprint'), project, { recursive: true });
  const screensPath = path.join(project, 'screens.json');
  const screens = JSON.parse(await readFile(screensPath, 'utf8'));
  for (const id of SCREEN_IDS) {
    screens.screens.push({
      id,
      name: `Screen ${id}`,
      description: `The ${id} screen.`,
      framePresetId: 'phone',
      page: PAGE_ID,
      styleRefs: [],
      styleEvidence: [],
      notes: [],
      prototypeOnly: true,
      implementationHints: [],
      implementationTargets: [],
      prototype: {
        source: `prototype/screens/${id}.html`,
        styles: [`prototype/screens/${id}.css`],
        assetRefs: [],
        states: ['default'],
        reviewConditions: [{ id: 'phone-default', framePresetId: 'phone', state: 'default' }],
        renderedUses: []
      },
      sections: [{
        id: 'copy',
        name: 'Copy',
        description: 'The copy.',
        styleRefs: [],
        styleEvidence: [],
        uses: [],
        prototypeOnly: false,
        notes: [],
        implementationHints: [],
        implementationTargets: []
      }]
    });
    await writeFile(path.join(project, 'prototype/screens', `${id}.html`),
      `<main data-blueprint-screen="${id}" data-blueprint-state="default">\n  <section data-blueprint-section="copy">\n    <p>First copy</p>\n  </section>\n</main>\n`);
    await writeFile(path.join(project, 'prototype/screens', `${id}.css`), `[data-blueprint-screen="${id}"] {\n  padding: var(--app-space-6);\n}\n`);
  }
  await writeFile(screensPath, `${JSON.stringify(screens, null, 2)}\n`);
}

interface SeenEvents {
  paths: string[][];
}

describe('the live reconcile of the screens board', () => {
  let root: string;
  let project: string;
  let served: BlueprintServeHandle;
  let browser: Browser;
  let page: Page;
  let holdSnapshots = false;
  let heldSnapshots = 0;
  let releaseSnapshots: () => void = () => undefined;

  const events = (): Promise<string[][]> => page.evaluate(() => (globalThis as unknown as { guardSeen: SeenEvents }).guardSeen.paths);

  async function waitForEvents(count: number): Promise<string[][]> {
    await page.waitForFunction(wanted => (globalThis as unknown as { guardSeen: SeenEvents }).guardSeen.paths.length >= wanted, count, { timeout: 30_000 });
    return events();
  }

  async function editCopy(id: string, copy: string): Promise<void> {
    const file = path.join(project, 'prototype/screens', `${id}.html`);
    await writeFile(file, (await readFile(file, 'utf8')).replace(/<p>[^<]*<\/p>/, `<p>${copy}</p>`), 'utf8');
  }

  function stampFrames(stamp: string): Promise<void> {
    return page.evaluate(value => {
      for (const slot of document.querySelectorAll<HTMLElement>('.frame-slot[data-live-frame-key]')) {
        slot.dataset.guardStamp = value;
        const surface = slot.querySelector<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)');
        if (surface) surface.dataset.guardStamp = `${value}:${surface.dataset.liveApplyCount ?? '0'}`;
      }
    }, stamp);
  }

  async function rebuiltFramesOnceShown(stamp: string, copy: string, ids: string[]): Promise<string[]> {
    await page.waitForFunction(({ wanted, text }) => wanted.every(id => (
      (document.querySelector<HTMLElement>(`.frame[data-screen-id="${id}"] .canonical-prototype-surface:not(.bp-chrome-before-surface)`)?.shadowRoot?.innerHTML ?? '').includes(text)
    )), { wanted: ids, text: copy }, { timeout: 30_000 });
    await page.waitForFunction(() => {
      const bar = document.querySelector<HTMLElement>('.bp-chrome-changes');
      return Boolean(bar && !bar.hidden && bar.dataset.marks !== 'pending')
        && document.querySelectorAll('.bp-chrome-live-frame-updating').length === 0;
    }, undefined, { timeout: 30_000 });
    return page.evaluate(value => [...document.querySelectorAll<HTMLElement>('.frame-slot[data-live-frame-key]')]
      .filter(slot => {
        const surface = slot.querySelector<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)');
        const expected = `${value}:${surface?.dataset.liveApplyCount ?? '0'}`;
        return slot.dataset.guardStamp !== value || surface?.dataset.guardStamp !== expected;
      })
      .map(slot => slot.querySelector<HTMLElement>('.frame')?.dataset.screenId ?? '')
      .sort(), stamp);
  }

  async function dismissChanges(): Promise<void> {
    await page.locator('.bp-chrome-changes-dismiss').click();
    await page.locator('.bp-chrome-changes').waitFor({ state: 'hidden' });
  }

  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'blueprint-live-apply-'));
    project = path.join(root, 'design/blueprint');
    await writeProject(project);
    await settleFileEvents(project);
    served = await serveBlueprint({ project, port: 0 });
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1200, height: 4000 } });
    await page.addInitScript({ content: 'globalThis.__name = target => target;' });
    await page.route('**/__blueprint/project**', async route => {
      if (holdSnapshots) {
        heldSnapshots += 1;
        await new Promise<void>(resolve => {
          releaseSnapshots = resolve;
        });
      }
      await route.continue();
    });
    await page.goto(`${served.url}?board=screens&page=${PAGE_ID}`);
    await page.waitForFunction(count => document.querySelectorAll('.frame-slot .canonical-prototype-surface[data-blueprint-ready="true"]').length === count, SCREEN_IDS.length + 1, { timeout: 30_000 });
    await page.evaluate(() => {
      const seen: SeenEvents = { paths: [] };
      (globalThis as unknown as { guardSeen: SeenEvents }).guardSeen = seen;
      const runtime = (window as unknown as { __BLUEPRINT_LIVE_RUNTIME__: { eventsPath: string } }).__BLUEPRINT_LIVE_RUNTIME__;
      new EventSource(runtime.eventsPath).addEventListener('project-changed', message => {
        seen.paths.push((JSON.parse((message as MessageEvent<string>).data) as { changedPaths: string[] }).changedPaths);
      });
    });
  });

  after(async () => {
    holdSnapshots = false;
    releaseSnapshots();
    await browser?.close();
    await served?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('rebuilds only the edited frame when the event also names a file whose content did not change', { timeout: 120_000 }, async () => {
    await stampFrames('unchanged-path');
    const seen = (await events()).length;
    const screensPath = path.join(project, 'screens.json');
    await writeFile(screensPath, await readFile(screensPath));
    await editCopy('live-a', 'Copy beside an unchanged file');
    const paths = (await waitForEvents(seen + 1))[seen];
    assert.ok(paths.includes('screens.json'), `The event must name screens.json, or this test proves nothing. It names ${paths.join(', ')}.`);
    assert.deepEqual(await rebuiltFramesOnceShown('unchanged-path', 'Copy beside an unchanged file', ['live-a']), ['live-a']);
    await dismissChanges();
  });

  it('rebuilds only the edited frames when the snapshot of an event already holds a later edit', { timeout: 120_000 }, async () => {
    await stampFrames('later-edit');
    const seen = (await events()).length;
    holdSnapshots = true;
    try {
      await editCopy('live-b', 'Copy of two edits');
      await waitForEvents(seen + 1);
      const deadline = Date.now() + 30_000;
      while (heldSnapshots === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(heldSnapshots, 1, 'The canvas must ask for the snapshot of the first edit before the second edit, or this test proves nothing.');
      await editCopy('live-c', 'Copy of two edits');
      await waitForEvents(seen + 2);
    } finally {
      holdSnapshots = false;
      releaseSnapshots();
    }
    assert.deepEqual(await rebuiltFramesOnceShown('later-edit', 'Copy of two edits', ['live-b', 'live-c']), ['live-b', 'live-c']);
    await dismissChanges();
  });
});
