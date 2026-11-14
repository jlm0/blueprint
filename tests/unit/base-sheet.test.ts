import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import type { PrototypeCompileTarget } from '../../src/prototype/compiler';
import { compilePrototypeDocument } from '../../src/prototype/compiler';
import { validateProject } from '../../src/prototype/validate-project';
import { withProjectCopy } from '../support/project-copies';

const STARTER = 'starter/design/blueprint';
const BASE = 'prototype/base.css';
const HOME: PrototypeCompileTarget = { kind: 'screen', id: 'home' };
const BUTTON: PrototypeCompileTarget = { kind: 'primitive', id: 'button' };
const MOTION = '@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms; transition-duration: 0.01ms; } }';

async function editManifest(root: string, edit: (manifest: Record<string, unknown>) => void): Promise<void> {
  const file = path.join(root, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  edit(manifest);
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function withBaseSheet<T>(css: string, run: (root: string) => Promise<T>): Promise<T> {
  return withProjectCopy(async root => {
    await writeFile(path.join(root, BASE), `${css}\n`);
    await editManifest(root, manifest => {
      manifest.baseSheet = BASE;
    });
    return run(root);
  }, STARTER);
}

async function compiled(root: string, target: PrototypeCompileTarget): Promise<string> {
  return compilePrototypeDocument({ bundle: await loadProjectFromFs(root), target }).html;
}

async function errorsWith(css: string): Promise<string[]> {
  return withBaseSheet(css, async root => validateProject(await loadProjectFromFs(root)).errors);
}

function layerAround(html: string, text: string): string | undefined {
  const at = html.indexOf(text);
  return at < 0 ? undefined : [...html.slice(0, at).matchAll(/@layer ([\w-]+)\{/g)].at(-1)?.[1];
}

describe('screen base sheet', () => {
  it('loads the base sheet in the document layer of each screen and each specimen', async () => {
    await withBaseSheet('body { color: var(--app-color-foreground); }', async root => {
      for (const target of [HOME, BUTTON]) {
        const html = await compiled(root, target);
        assert.equal(layerAround(html, 'body { color: var(--app-color-foreground); }'), 'blueprint-document', `${target.kind} ${target.id}`);
      }
      const specimen = await compiled(root, BUTTON);
      assert.ok(specimen.indexOf('body { color: var(--app-color-foreground); }') < specimen.indexOf('@layer blueprint-reusable{'));
    });
  });

  it('gives the document defaults to the base sheet, and keeps the specimen canvas after it', async () => {
    await withBaseSheet('body { margin: 0; }', async root => {
      const screen = await compiled(root, HOME);
      assert.equal(screen.includes('html,body{margin:0;min-width:100%;min-height:100%;}'), false);
      const specimen = await compiled(root, BUTTON);
      assert.ok(specimen.includes('html,body{background:var(--app-color-background);}body{box-sizing:border-box;padding:12px;}'), specimen.slice(0, 1200));
      assert.ok(specimen.indexOf('body { margin: 0; }') < specimen.indexOf('html,body{background:var(--app-color-background);}'));
    });
  });

  it('moves each reduced-motion block of the base sheet to a layer after the screen layer', async () => {
    await withBaseSheet(`* { margin: 0; }\n${MOTION}`, async root => {
      for (const target of [HOME, BUTTON]) {
        const html = await compiled(root, target);
        assert.equal(layerAround(html, '* { margin: 0; }'), 'blueprint-document');
        const motion = html.indexOf('@layer blueprint-motion{');
        assert.ok(motion > html.lastIndexOf('@layer blueprint-screen{') && motion > html.lastIndexOf('@layer blueprint-reusable{'), html.slice(0, 1600));
        assert.equal(html.indexOf(MOTION) > motion, true);
        assert.equal(html.indexOf(MOTION), html.lastIndexOf(MOTION));
      }
    });
  });

  it('accepts each documented form, and skips the selector-root and reach rules', async () => {
    assert.deepEqual(await errorsWith([
      ':root { color-scheme: light; }',
      'html { background: var(--app-color-background); }',
      'body, p::first-line { color: var(--app-color-foreground); font-family: var(--app-font-sans); }',
      '*, *::before, *::after { box-sizing: border-box; }',
      ':where(h1, h2) p { margin: 0; }',
      'ul > li + li { margin-block-start: 0; }',
      '@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none; transition: none; scroll-behavior: auto; } }'
    ].join('\n')), []);
  });

  for (const { css, error } of [
    { css: '.card { margin: 0; }', error: 'project.root prototype/base.css selector ".card" selects a class. A base sheet selects only :root, html, body, type selectors, *, and their pseudo-elements. Fix: move this rule to a sheet of the reusable or the screen that owns the element.' },
    { css: '#app { margin: 0; }', error: 'project.root prototype/base.css selector "#app" selects an id.' },
    { css: '[data-blueprint-screen="home"] { margin: 0; }', error: 'project.root prototype/base.css selector "[data-blueprint-screen="home"]" selects an attribute.' },
    { css: 'a:hover { color: var(--app-color-foreground); }', error: 'project.root prototype/base.css selector "a:hover" selects the pseudo-class ":hover".' },
    { css: '@media (min-width: 600px) { body { margin: 0; } }', error: 'project.root prototype/base.css holds "@media (min-width: 600px)". A base sheet holds only rules and "@media (prefers-reduced-motion: reduce)" blocks. Fix: move this block to a sheet of a screen, or delete it.' },
    { css: '@media (prefers-reduced-motion: reduce) { body { color: var(--app-color-foreground); } }', error: 'project.root prototype/base.css sets color in "@media (prefers-reduced-motion: reduce)". This block can set only animation, transition, and scroll-behavior properties. Fix: move the color declaration out of this block.' },
    { css: 'body { margin: var(--missing); }', error: 'project.root prototype/base.css margin: "var(--missing)" reads --missing, which no token declares.' },
    { css: 'body { --gutter: 4px; }', error: 'project.root prototype/base.css declares the custom property --gutter.' },
    { css: 'body { color: var(--app-color-foreground) !important; }', error: 'project.root prototype/base.css color: "var(--app-color-foreground) !important" uses !important.' },
    { css: 'body { color: #123456; }', error: 'project.root prototype/base.css color: "#123456" uses a literal color; use a token custom property. Fix: replace "#123456" with var() of a color token in prototype/base.css.' }
  ]) {
    it(`refuses ${css}`, async () => {
      const errors = await errorsWith(css);
      assert.ok(errors.some(found => found.startsWith(error) && found.includes('Fix: ')), errors.join('\n'));
      assert.equal(errors.some(found => found.includes('localValueExceptions')), false, errors.join('\n'));
    });
  }

  for (const { ref, error } of [
    { ref: 'prototype/missing.css', error: 'manifest.baseSheet "prototype/missing.css" does not exist. Fix: add the file "prototype/missing.css" to the project, or change this ref to a file that exists.' },
    { ref: 'base.css', error: 'manifest.baseSheet "base.css" is not a .css file under prototype/. Fix: set baseSheet to a path such as "prototype/base.css", or to "" for no base sheet.' },
    { ref: 'prototype/screens/home.css', error: 'manifest.baseSheet "prototype/screens/home.css" is also a stylesheet of screen.home. Fix: list the base sheet only in manifest.json, and delete it from prototype.styles of screen.home.' }
  ]) {
    it(`refuses the base sheet ref "${ref}"`, async () => {
      await withProjectCopy(async root => {
        await writeFile(path.join(root, 'base.css'), 'body { margin: 0; }\n');
        await editManifest(root, manifest => {
          manifest.baseSheet = ref;
        });
        const { contractErrors } = validateProject(await loadProjectFromFs(root));
        assert.ok(contractErrors.includes(error), contractErrors.join('\n'));
      }, STARTER);
    });
  }

  it('compiles no base sheet when baseSheet is ""', async () => {
    await withProjectCopy(async root => {
      await editManifest(root, manifest => {
        manifest.baseSheet = '';
      });
      const bundle = await loadProjectFromFs(root);
      assert.deepEqual(validateProject(bundle).errors, []);
      assert.ok(compilePrototypeDocument({ bundle, target: HOME }).html.includes('html,body{margin:0;min-width:100%;min-height:100%;}'));
    }, STARTER);
  });
});
