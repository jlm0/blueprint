import assert from 'node:assert/strict';
import test from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle } from '../../src/core/types';
import {
  compilePrototypeDocument,
  compilePrototypeShadow,
  createCompileSession
} from '../../src/prototype/compiler';

const umbraProjectPromise = loadProjectFromFs('fixtures/valid/umbra-gaming/design/blueprint');

async function withScreenCss(extraCss: string, screenHtml?: string): Promise<BlueprintProjectBundle> {
  const base: BlueprintProjectBundle = structuredClone(await umbraProjectPromise);
  const firstScreen = base.screens.screens[0]!;
  const stylesheetRef = firstScreen.prototype!.styles[0]!;
  base.prototypeSourceContents[stylesheetRef] = `${base.prototypeSourceContents[stylesheetRef]}\n${extraCss}`;
  if (screenHtml) {
    base.prototypeSourceContents[firstScreen.prototype!.source] = screenHtml;
  }
  return base;
}

test('compilePrototypeShadow produces CSS, token overrides, extracted fonts, and body markup for screens and specimens', async () => {
  const umbraGamingProject = await umbraProjectPromise;
  const session = createCompileSession();
  const screen = umbraGamingProject.screens.screens[0]!;
  const phone = umbraGamingProject.manifest.framePresets.find(preset => preset.type === 'mobile')!;
  const compiled = compilePrototypeShadow({
    bundle: umbraGamingProject,
    target: { kind: 'screen', id: screen.id },
    framePreset: phone,
    viewportWidth: phone.width,
    viewportHeight: phone.height,
    session
  });

  assert.ok(compiled.bodyHtml.length > 0);
  assert.doesNotMatch(compiled.bodyHtml, /<html|<!doctype|<body/i);
  assert.match(compiled.css, /@layer blueprint-document/);
  assert.match(compiled.tokenCss, /:host,\s*\.bp-shadow-root/);
  assert.ok(compiled.observedUses.length > 0);

  const reusable = umbraGamingProject.primitives.primitives[0];
  assert.ok(reusable);
  const specimen = compilePrototypeShadow({
    bundle: umbraGamingProject,
    target: { kind: 'primitive', id: reusable.id },
    session
  });
  assert.ok(specimen.bodyHtml.length > 0);
  assert.doesNotMatch(specimen.css, /min-height:\s*800px/);
});

test('compilePrototypeShadow scopes viewport media queries and extracts @font-face rules per preset', async () => {
  const bundle = await withScreenCss(`
    @font-face {
      font-family: "UmbraTestDisplay";
      src: url("../assets/fonts/unbounded.woff2") format("woff2");
    }
    @media (max-width: 500px) {
      .adaptive-banner { width: 100vw; }
    }
    @media (min-width: 1000px) {
      .adaptive-banner { width: 50vw; }
    }
  `);
  const screen = bundle.screens.screens[0]!;
  const phone = bundle.manifest.framePresets.find(preset => preset.type === 'mobile')!;
  const desktop = bundle.manifest.framePresets.find(preset => preset.type === 'desktop')!;

  const phoneShadow = compilePrototypeShadow({
    bundle,
    target: { kind: 'screen', id: screen.id },
    framePreset: phone
  });
  const desktopShadow = compilePrototypeShadow({
    bundle,
    target: { kind: 'screen', id: screen.id },
    framePreset: desktop
  });

  assert.ok(phoneShadow.fontFaces.some(face => face.includes('UmbraTestDisplay')));
  assert.doesNotMatch(phoneShadow.css, /@font-face/);
  assert.match(phoneShadow.css, new RegExp(`width:\\s*${phone.width}px`));
  assert.doesNotMatch(phoneShadow.css, new RegExp(`width:\\s*${desktop.width / 2}px`));
  assert.match(desktopShadow.css, new RegExp(`width:\\s*${desktop.width / 2}px`));
  assert.doesNotMatch(desktopShadow.css, new RegExp(`width:\\s*${phone.width}px`));
});

test('compilePrototypeShadow enforces the exact same executable-markup security policy as compilePrototypeDocument', async () => {
  const unsafeBundle = await withScreenCss('', '<div><script>alert(1)</script></div>');
  const screen = unsafeBundle.screens.screens[0]!;
  assert.throws(() => compilePrototypeDocument({ bundle: unsafeBundle, target: { kind: 'screen', id: screen.id } }));
  assert.throws(() => compilePrototypeShadow({ bundle: unsafeBundle, target: { kind: 'screen', id: screen.id } }));
});

test('compilePrototypeShadow caches scoped CSS cleanly across repeated calls', async () => {
  const umbraGamingProject = await umbraProjectPromise;
  const screen = umbraGamingProject.screens.screens[0]!;
  const phone = umbraGamingProject.manifest.framePresets.find(preset => preset.type === 'mobile')!;
  const session = createCompileSession();

  const first = compilePrototypeShadow({
    bundle: umbraGamingProject,
    target: { kind: 'screen', id: screen.id },
    framePreset: phone,
    session
  });
  const cachedEntries = session.scopedCss?.size ?? 0;
  const second = compilePrototypeShadow({
    bundle: umbraGamingProject,
    target: { kind: 'screen', id: screen.id },
    framePreset: phone,
    session
  });
  const thirdFreshSession = compilePrototypeShadow({
    bundle: umbraGamingProject,
    target: { kind: 'screen', id: screen.id },
    framePreset: phone
  });

  assert.ok(cachedEntries >= 2);
  assert.equal(second.css, first.css);
  assert.equal(second.tokenCss, first.tokenCss);
  assert.equal(thirdFreshSession.css, first.css);
});

test('compilePrototypeShadow prunes provably display:none branches while preserving conservative overrides', async () => {
  const bundle = await withScreenCss(`
    .branch { display: none; }
    [data-blueprint-state="default"] .branch--active { display: block; }
    [data-blueprint-state="other"] .branch--other { display: block; }
    .has-sibling-show + .branch--sibling { display: block; }
    .container:has(.trigger) .branch--has { display: block; }
    @media (max-width: 500px) { .branch--mobile-only { display: block; } }
    @media (prefers-contrast: more) { .branch--contrast { display: block; } }
  `, `
    <main data-blueprint-screen="screen">
      <div class="container">
        <div class="branch branch--active"><p>Active</p></div>
        <div class="branch branch--other"><p>Other</p></div>
        <div class="has-sibling-show"></div>
        <div class="branch branch--sibling"><p>Sibling</p></div>
        <div class="branch branch--has"><p>Has</p></div>
        <div class="branch branch--mobile-only"><p>Mobile</p></div>
        <div class="branch branch--contrast"><p>Contrast</p></div>
        <div class="branch" style="display: flex"><p>Inline</p></div>
      </div>
    </main>
  `);
  const screen = bundle.screens.screens[0]!;
  screen.sections = [];
  if (screen.prototype) screen.prototype.renderedUses = [];
  const phone = bundle.manifest.framePresets.find(preset => preset.type === 'mobile')!;
  const desktop = bundle.manifest.framePresets.find(preset => preset.type === 'desktop')!;

  const phoneShadow = compilePrototypeShadow({ bundle, target: { kind: 'screen', id: screen.id }, framePreset: phone });
  assert.match(phoneShadow.bodyHtml, />Active</);
  assert.doesNotMatch(phoneShadow.bodyHtml, />Other</);
  assert.match(phoneShadow.bodyHtml, />Sibling</);
  assert.match(phoneShadow.bodyHtml, />Has</);
  assert.match(phoneShadow.bodyHtml, />Mobile</);
  assert.match(phoneShadow.bodyHtml, />Contrast</);
  assert.match(phoneShadow.bodyHtml, />Inline</);

  const desktopShadow = compilePrototypeShadow({ bundle, target: { kind: 'screen', id: screen.id }, framePreset: desktop });
  assert.doesNotMatch(desktopShadow.bodyHtml, />Mobile</);
  assert.doesNotMatch(desktopShadow.bodyHtml, />Other</);

  const doc = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: screen.id }, framePreset: phone });
  assert.match(doc.html, />Other</);
});

test('compilePrototypeShadow preserves declared section markers and content inside hidden subtrees while pruning non-section bloat', async () => {
  const bundle = await withScreenCss(`
    .hidden-section, .hidden-wrapper { display: none; }
  `, `
    <main data-blueprint-screen="screen">
      <div class="hidden-section">Pruned sibling</div>
      <section class="hidden-section" data-blueprint-section="hero"><div class="heavy-child">Hidden hero</div></section>
      <div class="hidden-wrapper"><section data-blueprint-section="nested"><p>Nested child</p></section></div>
    </main>
  `);
  const screen = bundle.screens.screens[0]!;
  const templateSection = screen.sections[0]!;
  assert.ok(templateSection);
  screen.sections = [
    { ...templateSection, id: 'hero', name: 'Hero', description: 'Hero section' },
    { ...templateSection, id: 'nested', name: 'Nested', description: 'Nested section' }
  ];
  if (screen.prototype) screen.prototype.renderedUses = [];
  const phone = bundle.manifest.framePresets.find(preset => preset.type === 'mobile')!;

  const compiled = compilePrototypeShadow({ bundle, target: { kind: 'screen', id: screen.id }, framePreset: phone });
  assert.doesNotMatch(compiled.bodyHtml, /Pruned sibling/);
  assert.match(compiled.bodyHtml, />Hidden hero</);
  assert.match(compiled.bodyHtml, />Nested child</);
  assert.match(compiled.bodyHtml, /data-blueprint-section-boundary-id="umbra-gaming\/section\/[^/]+\/hero"/);
  assert.match(compiled.bodyHtml, /data-blueprint-section-boundary-id="umbra-gaming\/section\/[^/]+\/nested"/);
});
