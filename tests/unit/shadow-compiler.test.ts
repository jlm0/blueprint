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
