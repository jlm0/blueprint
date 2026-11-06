import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { chromium } from 'playwright';
import { captureBlueprint, waitForPrototypeCaptureReadiness } from '../../src/mcp/capture';
import { withProjectCopy } from '../support/project-copies';

const CAPTURE_LIMIT_MS = 30_000;

async function addHubAsset(project: string, name: string, content: string): Promise<void> {
  await writeFile(path.join(project, 'prototype/assets/art', name), content);
  const screensPath = path.join(project, 'screens.json');
  const screens = JSON.parse(await readFile(screensPath, 'utf8'));
  screens.screens.find((screen: { id: string }) => screen.id === 'hub').prototype.assetRefs.push(`prototype/assets/art/${name}`);
  await writeFile(screensPath, JSON.stringify(screens, null, 2));
}

async function appendToHub(project: string, markup: string, css: string): Promise<void> {
  const source = path.join(project, 'prototype/screens/hub.html');
  const html = await readFile(source, 'utf8');
  const close = html.lastIndexOf('</div>');
  await writeFile(source, `${html.slice(0, close)}${markup}\n${html.slice(close)}`);
  await writeFile(path.join(project, 'prototype/screens/hub.css'), `${await readFile(path.join(project, 'prototype/screens/hub.css'), 'utf8')}\n${css}\n`);
}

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
      await addHubAsset(project, 'large.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#336699"/><!-- ${'x'.repeat(2 * 1024 * 1024)} --></svg>`);
      await appendToHub(project, `<div class="hub__grid">${'<img class="hub__tile" src="../assets/art/large.svg" alt="" width="40" height="40">'.repeat(60)}</div>`, '');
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

