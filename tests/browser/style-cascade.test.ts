import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type Browser, chromium } from 'playwright';
import { loadProjectFromFs } from '../../src/core/load';
import { compilePrototypeDocument, type PrototypeCompileTarget } from '../../src/prototype/compiler';
import { withProjectCopy } from '../support/project-copies';

const PASS_TRACK_BADGE = '[data-blueprint-component="pass-track"] [data-blueprint-primitive="badge"]';
const PASS_TRACK_ICON = '[data-blueprint-component="pass-track"] [data-blueprint-primitive="icon"]';

async function appendCss(project: string, sheet: string, css: string): Promise<void> {
  await appendFile(path.join(project, sheet), `\n${css}\n`);
}

describe('style cascade of a compiled document', () => {
  let browser: Browser;

  before(async () => {
    browser = await chromium.launch();
  });

  after(async () => {
    await browser.close();
  });

  async function readStyle(project: string, target: PrototypeCompileTarget, selector: string, property: string): Promise<string> {
    const bundle = await loadProjectFromFs(project);
    const { html } = compilePrototypeDocument({ bundle, target });
    const page = await browser.newPage();
    try {
      await page.setContent(html, { waitUntil: 'domcontentloaded' });
      return await page.locator(selector).first().evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
    } finally {
      await page.close();
    }
  }

  async function readSpecimenAndScreen(project: string, selector: string): Promise<{ specimen: string; screen: string }> {
    return {
      specimen: await readStyle(project, { kind: 'component', id: 'pass-track' }, selector, 'margin-inline-start'),
      screen: await readStyle(project, { kind: 'screen', id: 'hub' }, selector, 'margin-inline-start')
    };
  }

  it('gives each tie to the placer, in a specimen and in a screen', async () => {
    await withProjectCopy(async project => {
      await appendCss(project, 'prototype/primitives/badge.css', '[data-blueprint-primitive="badge"] { margin-inline-start: 1px; }');
      await appendCss(project, 'prototype/primitives/icon.css', '[data-blueprint-primitive="icon"][data-blueprint-variant~="inherit"] { margin-inline-start: 1px; }');
      await appendCss(project, 'prototype/components/pass-track.css', '.pass-track__badge, .pass-track__rail [data-blueprint-primitive="icon"] { margin-inline-start: 7px; }');
      assert.deepEqual(
        { badge: await readSpecimenAndScreen(project, PASS_TRACK_BADGE), icon: await readSpecimenAndScreen(project, PASS_TRACK_ICON) },
        { badge: { specimen: '7px', screen: '7px' }, icon: { specimen: '7px', screen: '7px' } }
      );
    });
  });

  it('keeps the more specific rule of a placed reusable over its placer', async () => {
    await withProjectCopy(async project => {
      await appendCss(project, 'prototype/primitives/badge.css', '[data-blueprint-primitive="badge"][data-blueprint-variant~="accent"] { margin-inline-start: 1px; }');
      await appendCss(project, 'prototype/components/pass-track.css', '.pass-track__badge { margin-inline-start: 7px; }');
      assert.deepEqual(await readSpecimenAndScreen(project, PASS_TRACK_BADGE), { specimen: '1px', screen: '1px' });
    });
  });

  it('gives a screen rule precedence over each reusable rule', async () => {
    await withProjectCopy(async project => {
      await appendCss(project, 'prototype/components/pass-track.css', '[data-blueprint-component="pass-track"][data-blueprint-surface] { margin-block-start: 2px; }');
      await appendCss(project, 'prototype/screens/hub.css', '.season__pass { margin-block-start: 9px; }');
      assert.equal(await readStyle(project, { kind: 'screen', id: 'hub' }, '[data-blueprint-component="pass-track"]', 'margin-block-start'), '9px');
    });
  });

  it('keeps the document and specimen canvas defaults under each sheet rule', async () => {
    await withProjectCopy(async project => {
      await appendCss(project, 'prototype/components/pass-track.css', ':where(body) { padding: 3px; }');
      assert.equal(await readStyle(project, { kind: 'component', id: 'pass-track' }, 'body', 'padding-top'), '3px');
    });
  });
});
