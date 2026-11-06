import assert from 'node:assert/strict';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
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

async function useBaseSheet(project: string, css: string): Promise<void> {
  await writeFile(path.join(project, 'prototype/base.css'), `${css}\n`);
  const manifestPath = path.join(project, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.baseSheet = 'prototype/base.css';
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

describe('style cascade of a compiled document', () => {
  let browser: Browser;

  before(async () => {
    browser = await chromium.launch();
  });

  after(async () => {
    await browser.close();
  });

  async function readStyle(project: string, target: PrototypeCompileTarget, selector: string, property: string, reducedMotion: 'reduce' | 'no-preference' = 'no-preference'): Promise<string> {
    const bundle = await loadProjectFromFs(project);
    const { html } = compilePrototypeDocument({ bundle, target });
    const page = await browser.newPage({ reducedMotion });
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

  it('keeps the base sheet under each reusable rule and each screen rule', async () => {
    await withProjectCopy(async project => {
      await useBaseSheet(project, '* { margin-block-start: 5px; } body { color: var(--app-color-muted); }');
      await appendCss(project, 'prototype/components/pass-track.css', '[data-blueprint-component="pass-track"] { margin-block-start: 6px; }');
      assert.equal(await readStyle(project, { kind: 'screen', id: 'hub' }, '[data-blueprint-component="pass-track"]', 'margin-block-start'), '6px');
      await appendCss(project, 'prototype/screens/hub.css', '.season__pass { margin-block-start: 9px; }');
      assert.equal(await readStyle(project, { kind: 'screen', id: 'hub' }, '[data-blueprint-component="pass-track"]', 'margin-block-start'), '9px');
      assert.equal(await readStyle(project, { kind: 'screen', id: 'hub' }, 'html', 'margin-block-start'), '5px');
    });
  });

  it('paints the specimen canvas over a base sheet background', async () => {
    await withProjectCopy(async project => {
      await useBaseSheet(project, 'html, body { background: var(--app-color-primary); }');
      const canvas = await readStyle(project, { kind: 'component', id: 'pass-track' }, 'body', 'background-color');
      const screen = await readStyle(project, { kind: 'screen', id: 'hub' }, 'body', 'background-color');
      assert.notEqual(screen, 'rgba(0, 0, 0, 0)');
      assert.notEqual(canvas, screen);
    });
  });

  it('stops each transition of a reusable under reduced motion with a base sheet block', async () => {
    await withProjectCopy(async project => {
      await useBaseSheet(project, '@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0.01ms; } }');
      await appendCss(project, 'prototype/components/pass-track.css', '[data-blueprint-component="pass-track"] { transition: opacity 300ms; }');
      const read = (motion: 'reduce' | 'no-preference') => readStyle(project, { kind: 'screen', id: 'hub' }, '[data-blueprint-component="pass-track"]', 'transition-duration', motion);
      assert.deepEqual({ reduce: await read('reduce'), full: await read('no-preference') }, { reduce: '1e-05s', full: '0.3s' });
    });
  });

  it('starts no transition in a starter document under reduced motion when a size changes', async () => {
    const bundle = await loadProjectFromFs('starter/design/blueprint');
    for (const target of [{ kind: 'primitive', id: 'button' }, { kind: 'screen', id: 'home' }] as const) {
      const { html } = compilePrototypeDocument({ bundle, target });
      const page = await browser.newPage({ reducedMotion: 'reduce' });
      try {
        await page.setContent(html, { waitUntil: 'domcontentloaded' });
        const read = await page.evaluate(() => {
          document.body.style.minHeight = '200px';
          const minHeight = getComputedStyle(document.body).minHeight;
          return { minHeight, transitions: document.getAnimations().map(animation => animation.constructor.name) };
        });
        assert.deepEqual(read, { minHeight: '200px', transitions: [] }, `${target.kind} ${target.id}`);
      } finally {
        await page.close();
      }
    }
  });

  it('reads a param fallback in a specimen, and not the value of an outer element, because the specimen root holds initial', async () => {
    await withProjectCopy(async project => {
      const file = path.join(project, 'components.json');
      const components = JSON.parse(await readFile(file, 'utf8'));
      components.components[0].params = [{ id: 'gap', name: 'Gap', description: 'Sets the space between the buttons.', type: 'length' }];
      await writeFile(file, `${JSON.stringify(components, null, 2)}\n`);
      await appendCss(project, 'prototype/components/action-cluster.css', 'body { --param-gap: 30px; } [data-blueprint-component="action-cluster"] { gap: var(--param-gap, var(--app-space-2)); }');
      assert.equal(await readStyle(project, { kind: 'component', id: 'action-cluster' }, '[data-blueprint-component="action-cluster"]', 'column-gap'), '8px');
    }, 'starter/design/blueprint');
  });

  it('applies a media value of a token only when its query matches', async () => {
    await withProjectCopy(async project => {
      const file = path.join(project, 'tokens.json');
      const tokens = JSON.parse(await readFile(file, 'utf8'));
      const token = (id: string) => tokens.tokenGroups.flatMap((group: { tokens: Array<{ id: string }> }) => group.tokens).find((candidate: { id: string }) => candidate.id === id);
      token('space-4').media = [{ query: '(min-width: 600px)', value: '24px' }];
      token('space-6').media = [{ query: '(max-width: 599px)', value: '4px' }];
      await writeFile(file, `${JSON.stringify(tokens, null, 2)}\n`);
      const read = (ref: string) => readStyle(project, { kind: 'screen', id: 'home' }, 'html', ref);
      assert.deepEqual({ wide: await read('--app-space-4'), narrow: await read('--app-space-6') }, { wide: '24px', narrow: '24px' });
    }, 'starter/design/blueprint');
  });

  it('keeps the document and specimen canvas defaults under each sheet rule', async () => {
    await withProjectCopy(async project => {
      await appendCss(project, 'prototype/components/pass-track.css', ':where(body) { padding: 3px; }');
      assert.equal(await readStyle(project, { kind: 'component', id: 'pass-track' }, 'body', 'padding-top'), '3px');
    });
  });
});
