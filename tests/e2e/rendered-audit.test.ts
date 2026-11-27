import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle } from '../../src/core/types';
import { closeSharedBrowserPool, SharedBrowserPool } from '../../src/mcp/browser-pool';
import { validateBlueprint } from '../../src/mcp/operations';
import { runRenderedAudit } from '../../src/mcp/rendered-audit';
import { withProjectCopy } from '../support/project-copies';
import { applyReferenceFoundation, loadReferenceFoundationSuites } from '../support/reference-foundations';

const AUDIT_TIMEOUT_MS = 120_000;

function cloneWithScreenPatch(
  starter: BlueprintProjectBundle,
  screenId: 'home' | 'web-home',
  html: string,
  css: string
): BlueprintProjectBundle {
  const bundle = structuredClone(starter);
  const screen = bundle.screens.screens.find(s => s.id === screenId)!;
  bundle.prototypeSourceContents[screen.prototype.source] = html;
  bundle.prototypeSourceContents[screen.prototype.styles[0]] = css;
  return bundle;
}

describe('rendered audit e2e in Chromium', () => {
  after(async () => {
    await closeSharedBrowserPool();
  });

  it('enforces bearer path isolation on the loopback browser pool server', async () => {
    const pool = new SharedBrowserPool({ maxPages: 1, idleTtlMs: 60_000 });
    try {
      let origin = '';
      let docUrl = '';
      await pool.withPage({ width: 320, height: 200 }, async handle => {
        origin = handle.serverOrigin;
        const doc = handle.registerDocument('<!doctype html><html><body><p>ok</p></body></html>');
        docUrl = doc.url;
        await handle.page.goto(docUrl, { waitUntil: 'load' });
        const text = await handle.page.textContent('p');
        assert.equal(text, 'ok');
        const unauth = await fetch(`${origin}/wrong-bearer/doc/1.html`);
        assert.equal(unauth.status, 404);
        doc.release();
      });
    } finally {
      await pool.close();
    }
  });

  it('catches deliberate failures for every blocking rendered rule in Chromium', async () => {
    const starter = await loadProjectFromFs('starter/design/blueprint');

    // 1. rendered-contrast (solid + gradient backdrop + background-clip: text)
    const contrastBundle = cloneWithScreenPatch(
      starter,
      'web-home',
      `<div class="scr" data-blueprint-screen="web-home" data-blueprint-state="default">
        <p class="bad-solid">Low contrast solid text</p>
        <p class="bad-grad">Low contrast over gradient</p>
        <h1 class="bad-clip">Low contrast clipped text</h1>
      </div>`,
      `[data-blueprint-screen="web-home"] { min-height: 100vh; padding: 24px; background: #ffffff; font-family: var(--app-font-body); }
      .bad-solid { color: #9a9a9a; font-size: 16px; }
      .bad-grad { padding: 12px; background: linear-gradient(90deg, #777777, #888888); color: #999999; font-size: 16px; }
      .bad-clip { margin: 12px 0; font-size: 36px; font-weight: 700; background: linear-gradient(180deg, #eaeaea, #dcdcdc); -webkit-background-clip: text; background-clip: text; color: transparent; }`
    );
    const contrastRes = await runRenderedAudit(contrastBundle, { boundary: 'screen:web-home', signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
    const contrastTargets = contrastRes.errors.filter(e => e.ruleId === 'rendered-contrast').map(e => e.target);
    assert.ok(contrastTargets.some(t => t.includes('bad-solid')), `expected bad-solid contrast error, got ${JSON.stringify(contrastRes.errors)}`);
    assert.ok(contrastTargets.some(t => t.includes('bad-grad')), `expected bad-grad contrast error, got ${JSON.stringify(contrastRes.errors)}`);
    assert.ok(contrastTargets.some(t => t.includes('bad-clip')), `expected bad-clip contrast error, got ${JSON.stringify(contrastRes.errors)}`);

    // 2. rendered-overflow & rendered-clipping (horizontal + vertical slice)
    const overflowClipBundle = cloneWithScreenPatch(
      starter,
      'web-home',
      `<div class="scr" data-blueprint-screen="web-home" data-blueprint-state="default">
        <p class="wide-out">Overflows viewport width</p>
        <p class="clip-x">Very long text that overflows horizontally inside a narrow hidden box</p>
        <p class="clip-y">First line<br>Second line sliced</p>
      </div>`,
      `[data-blueprint-screen="web-home"] { min-height: 100vh; background: var(--app-color-background); color: var(--app-color-foreground); font-family: var(--app-font-body); }
      .wide-out { width: 1600px; }
      .clip-x { width: 80px; overflow: hidden; white-space: nowrap; }
      .clip-y { width: 300px; height: 24px; line-height: 18px; font-size: 16px; overflow: hidden; }`
    );
    const ocRes = await runRenderedAudit(overflowClipBundle, { boundary: 'screen:web-home', signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
    assert.ok(ocRes.errors.some(e => e.ruleId === 'rendered-overflow' && e.target.includes('wide-out')));
    assert.ok(ocRes.errors.some(e => e.ruleId === 'rendered-clipping' && e.target.includes('clip-x')));
    assert.ok(ocRes.errors.some(e => e.ruleId === 'rendered-clipping' && e.target.includes('clip-y')));

    // 3. rendered-overlap, rendered-safe-area, rendered-touch-target, mobile-touch-target-ergonomic
    const mobileBundle = cloneWithScreenPatch(
      starter,
      'home',
      `<div class="mob" data-blueprint-screen="home" data-blueprint-state="default">
        <p class="safe-top-intruder">Inside notch</p>
        <div class="row">
          <p class="ov-a">Overlap Alpha</p>
          <p class="ov-b">Overlap Beta</p>
        </div>
        <div class="tiny-bar">
          <button type="button" class="tiny-1">A</button>
          <button type="button" class="tiny-2">B</button>
        </div>
      </div>`,
      `[data-blueprint-screen="home"] { min-height: 100vh; background: var(--app-color-background); color: var(--app-color-foreground); font-family: var(--app-font-body); }
      .safe-top-intruder { margin: 8px 16px 0; }
      .row { position: relative; margin-top: 80px; }
      .ov-a { margin: 0; }
      .ov-b { margin: -16px 0 0; }
      .tiny-bar { display: flex; gap: 2px; margin-top: 40px; }
      .tiny-1, .tiny-2 { width: 16px; height: 16px; padding: 0; border: 0; font-family: inherit; }`
    );
    const mobRes = await runRenderedAudit(mobileBundle, { boundary: 'screen:home', signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
    assert.ok(mobRes.errors.some(e => e.ruleId === 'rendered-safe-area'));
    assert.ok(mobRes.errors.some(e => e.ruleId === 'rendered-overlap'));
    assert.ok(mobRes.errors.some(e => e.ruleId === 'rendered-touch-target'));
    assert.ok(mobRes.advisories.some(a => a.rule === 'mobile-touch-target-ergonomic'));

    // 4. rendered-font-load, rendered-font-fallback, rendered-untyped-text
    const fontBundle = cloneWithScreenPatch(
      starter,
      'web-home',
      `<div class="scr" data-blueprint-screen="web-home" data-blueprint-state="default">
        <p class="missing-asset-font">Asset font fallback text</p>
        <p class="untyped-times">Untyped serif default text</p>
      </div>`,
      `[data-blueprint-screen="web-home"] { min-height: 100vh; padding: 24px; background: var(--app-color-background); color: var(--app-color-foreground); }
      .missing-asset-font { font-family: "MissingBrandFace", sans-serif; }
      .untyped-times { font-family: Times; }`
    );
    fontBundle.brand!.fonts.push({
      family: 'MissingBrandFace',
      source: 'asset',
      assets: ['prototype/assets/fonts/corrupt.woff2']
    });
    fontBundle.prototypeAssetContents['prototype/assets/fonts/corrupt.woff2'] = {
      mediaType: 'font/woff2',
      base64: Buffer.from('not-a-valid-woff2').toString('base64')
    };
    const fontRes = await runRenderedAudit(fontBundle, { boundary: 'screen:web-home', signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
    assert.ok(fontRes.errors.some(e => e.ruleId === 'rendered-font-load'));
    assert.ok(fontRes.errors.some(e => e.ruleId === 'rendered-font-fallback'));
    assert.ok(fontRes.errors.some(e => e.ruleId === 'rendered-untyped-text'));

    // 5. rendered-brand-min-size & advisories (brand-clear-space, prose-measure, gestalt-proximity, visual-scale-contrast, brand-accent-coverage)
    const brandAndAdvisoriesBundle = cloneWithScreenPatch(
      starter,
      'web-home',
      `<div class="scr" data-blueprint-screen="web-home" data-blueprint-state="default">
        <header style="display:flex;align-items:center;">
          <a class="brand-link" href="/"><blueprint-use kind="brand-mark" ref="wordmark" variant="default"></blueprint-use></a><span class="intruder">Adjacent Nav</span>
        </header>
        <section>
          <p class="long-prose">${'long prose verification word '.repeat(14).trim()}</p>
          <div class="orphan-wrap">
            <p class="prev-item">Previous block</p>
            <h2 class="orphan-h2">Orphan Heading</h2>
            <p class="next-item">Next block</p>
          </div>
          <div class="flat-runs">
            <p>Item one sample copy</p><p>Item two sample copy</p><p>Item three sample copy</p>
            <p>Item four sample copy</p><p>Item five sample copy</p><p>Item six sample copy</p>
            <p>Item seven sample copy</p><p>Item eight sample copy</p>
          </div>
          <div class="big-accent"></div>
        </section>
      </div>`,
      `[data-blueprint-screen="web-home"] { min-height: 100vh; padding: 24px; background: var(--app-color-background); color: var(--app-color-foreground); font-family: var(--app-font-body); font-size: 16px; }
      .brand-link { display: inline-flex; }
      .brand-link svg { width: 48px; height: 12px; }
      .intruder { margin-left: 1px; }
      .long-prose { width: 1100px; font-size: 16px; }
      .orphan-wrap { display: flex; flex-direction: column; }
      .prev-item { margin: 0 0 2px; }
      .orphan-h2 { margin: 0 0 24px; font-size: 16px; font-weight: 400; }
      .next-item { margin: 0; }
      .big-accent { width: 100%; height: 420px; background: #2563eb; }`
    );
    brandAndAdvisoriesBundle.screens.screens.find(s => s.id === 'web-home')!.prototype.renderedUses = [];
    const baRes = await runRenderedAudit(brandAndAdvisoriesBundle, {
      boundary: 'screen:web-home',
      signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS)
    });
    assert.ok(baRes.errors.some(e => e.ruleId === 'rendered-brand-min-size'));
    assert.ok(baRes.advisories.some(a => a.rule === 'brand-clear-space'));
    assert.ok(baRes.advisories.some(a => a.rule === 'prose-measure'));
    assert.ok(baRes.advisories.some(a => a.rule === 'gestalt-proximity'));
    assert.ok(baRes.advisories.some(a => a.rule === 'visual-scale-contrast'));
    assert.ok(baRes.advisories.some(a => a.rule === 'brand-accent-coverage'));
  });

  it('audits multi-width reusable specimens, stress checks, and hits SHA-256 cache on repeat runs', async () => {
    const starter = await loadProjectFromFs('starter/design/blueprint');
    const first = await runRenderedAudit(starter, { boundary: 'primitive:card', signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
    assert.equal(first.ok, true, JSON.stringify(first.errors));
    assert.ok(first.targets.some(t => t.conditionId === 'width-narrow'));
    assert.ok(first.targets.some(t => t.conditionId === 'width-default'));
    assert.ok(first.targets.some(t => t.conditionId === 'width-wide'));
    assert.ok(first.targets.some(t => t.stressVariant === 'extreme-copy-prose'));
    assert.ok(first.targets.some(t => t.stressVariant === 'extreme-copy-token'));
    assert.ok(first.targets.some(t => t.stressVariant === 'empty-slot'));

    const second = await runRenderedAudit(starter, { boundary: 'primitive:card', signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
    assert.equal(second.cacheHits, second.targetsAudited);
  });

  for (const fixtureName of ['mira-ai', 'umbra-gaming', 'meridian-finance'] as const) {
    it(`passes structural, font, layout, and brand positive controls on ${fixtureName}`, async () => {
      const bundle = await loadProjectFromFs(`fixtures/valid/${fixtureName}/design/blueprint`);
      const report = await runRenderedAudit(bundle, { signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
      assert.ok(report.targetsAudited > 0);
      assert.equal(report.ok, true, `${fixtureName} rendered errors: ${JSON.stringify(report.errors, null, 2)}`);
      assert.deepEqual(report.errors, [], `${fixtureName} had unexpected rendered errors: ${JSON.stringify(report.errors, null, 2)}`);
    });
  }

  it('wires rendered audit and boundary filtering into validateBlueprint', async () => {
    const clean = await validateBlueprint({
      project: 'starter/design/blueprint',
      mode: 'baseline',
      rendered: true,
      boundary: 'primitive:card'
    }, AbortSignal.timeout(AUDIT_TIMEOUT_MS));
    assert.equal(clean.ok, true, JSON.stringify(clean.errors));
    assert.ok(clean.rendered);
    assert.equal(clean.rendered.ok, true);
    assert.ok(clean.rendered.targetsAudited > 0);
    assert.ok(clean.rendered.targets.every(t => t.boundaryId.endsWith('/primitive/card')));

    await assert.rejects(
      validateBlueprint({ project: 'starter/design/blueprint', mode: 'baseline', boundary: 'primitive:card' }),
      /Boundary applies only when rendered is true\. Fix:/
    );

    await withProjectCopy(async project => {
      const fs = await import('node:fs/promises');
      const pathMod = await import('node:path');
      const cssPath = pathMod.join(project, 'prototype/screens/web-home.css');
      const original = await fs.readFile(cssPath, 'utf8');
      await fs.writeFile(cssPath, `${original}\n[data-blueprint-screen="web-home"] .overflow-bad { width: 2200px; }\n`, 'utf8');
      const htmlPath = pathMod.join(project, 'prototype/screens/web-home.html');
      const originalHtml = await fs.readFile(htmlPath, 'utf8');
      await fs.writeFile(
        htmlPath,
        originalHtml.replace('</main>', '<p class="overflow-bad">Too wide</p></main>'),
        'utf8'
      );

      const failed = await validateBlueprint({
        project,
        mode: 'baseline',
        rendered: true,
        boundary: 'screen:web-home'
      }, AbortSignal.timeout(AUDIT_TIMEOUT_MS));
      assert.equal(failed.ok, false);
      assert.ok(failed.rendered);
      assert.equal(failed.rendered.ok, false);
      assert.ok(failed.rendered.errors.some(e => e.ruleId === 'rendered-overflow'));
      assert.ok(failed.diagnostics.some(d => d.ruleId === 'rendered-overflow'));
      assert.ok(failed.errors.some(e => e.includes('overflows')));
    }, 'starter/design/blueprint');
  });

  it('passes zero-blocking rendered audit on minimal/bold/editorial and catches only context-menu contrast on glassmorphic', async () => {
    const starter = await loadProjectFromFs('starter/design/blueprint');
    const suites = await loadReferenceFoundationSuites();
    for (const suite of suites) {
      const bundle = applyReferenceFoundation(starter, suite);
      const report = await runRenderedAudit(bundle, { signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS) });
      if (suite.id === 'glassmorphic') {
        assert.ok(report.errors.length > 0);
        assert.ok(
          report.errors.every(e => e.ruleId === 'rendered-contrast' && e.boundary.endsWith('/primitive/context-menu')),
          `glassmorphic unexpected errors: ${JSON.stringify(report.errors, null, 2)}`
        );
      } else {
        assert.equal(report.ok, true, `${suite.id} had blocking rendered errors: ${JSON.stringify(report.errors, null, 2)}`);
      }
    }
  });
});
