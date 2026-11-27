import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import { createReadinessReportWithSourceGraph, validateProjectWithSourceGraph } from '../../src/core/validate';
import type { BlueprintProjectBundle } from '../../src/core/types';

const STARTER_ROOT = 'starter/design/blueprint';
const MERIDIAN_ROOT = 'fixtures/valid/meridian-finance/design/blueprint';

function cloneBundle(bundle: BlueprintProjectBundle): BlueprintProjectBundle {
  return structuredClone(bundle);
}

describe('core validateProjectWithSourceGraph and readiness seams', () => {
  it('passes meridian-finance in baseline and strict modes and keeps starter clean in baseline', async () => {
    const starter = await loadProjectFromFs(STARTER_ROOT);
    const meridian = await loadProjectFromFs(MERIDIAN_ROOT);

    const starterBaseline = validateProjectWithSourceGraph(starter, {}, () => []);
    assert.equal(starterBaseline.ok, true, starterBaseline.errors.join('\n'));

    const meridianBaseline = validateProjectWithSourceGraph(meridian, { mode: 'baseline' }, () => []);
    assert.equal(meridianBaseline.ok, true, meridianBaseline.errors.join('\n'));

    const meridianStrict = validateProjectWithSourceGraph(meridian, { mode: 'strict' }, () => []);
    assert.equal(meridianStrict.ok, true, meridianStrict.errors.join('\n'));
  });

  it('threads strict mode to reusable strictValues and primitive control composition', async () => {
    const meridian = await loadProjectFromFs(MERIDIAN_ROOT);

    const missingStrictState = cloneBundle(meridian);
    const otp = missingStrictState.primitives.primitives.find(entry => entry.id === 'otp-input');
    assert.ok(otp);
    otp.states.values = otp.states.values.filter(entry => entry.id !== 'invalid');

    const baselineMissingState = validateProjectWithSourceGraph(missingStrictState, { mode: 'baseline' }, () => []);
    assert.equal(baselineMissingState.ok, true, baselineMissingState.errors.join('\n'));

    const strictMissingState = validateProjectWithSourceGraph(missingStrictState, { mode: 'strict' }, () => []);
    assert.equal(strictMissingState.ok, false);
    assert.ok(strictMissingState.diagnostics.some(item => item.message.includes('otp-input') && item.message.includes('invalid')));

    const handBuiltPrimitive = cloneBundle(meridian);
    handBuiltPrimitive.prototypeSourceContents['prototype/primitives/badge.html'] = '<span class="badge"><input type="checkbox" /><slot name="label"></slot></span>';

    const baselineControl = validateProjectWithSourceGraph(handBuiltPrimitive, { mode: 'baseline' }, () => []);
    assert.equal(baselineControl.diagnostics.some(item => item.ruleId === 'native-control' && item.boundary === 'primitive.badge'), false);

    const strictControl = validateProjectWithSourceGraph(handBuiltPrimitive, { mode: 'strict' }, () => []);
    assert.equal(strictControl.ok, false);
    assert.ok(strictControl.diagnostics.some(item => item.ruleId === 'native-control' && item.boundary === 'primitive.badge'));
  });

  it('reports starter brand placeholders, starter neutral tokens, and unused brand fonts in strict and readiness', async () => {
    const starter = await loadProjectFromFs(STARTER_ROOT);
    const strictStarter = validateProjectWithSourceGraph(starter, { mode: 'strict' }, () => []);
    assert.equal(strictStarter.ok, false);
    assert.ok(strictStarter.diagnostics.some(item => item.ruleId === 'brand-starter-placeholder'));
    assert.ok(strictStarter.diagnostics.some(item => item.ruleId === 'tokens-starter-defaults'));

    const starterReadiness = createReadinessReportWithSourceGraph(starter, () => []);
    const placeholderItem = starterReadiness.items.find(item => item.path === 'brand.starterPlaceholder');
    const neutralItem = starterReadiness.items.find(item => item.path === 'tokens.starterDefaults');
    assert.equal(placeholderItem?.severity, 'blocker');
    assert.equal(placeholderItem?.source, 'declared');
    assert.equal(neutralItem?.severity, 'blocker');
    assert.equal(neutralItem?.source, 'declared');

    const meridian = await loadProjectFromFs(MERIDIAN_ROOT);
    const cleanMeridianReadiness = createReadinessReportWithSourceGraph(meridian, () => []);
    assert.equal(cleanMeridianReadiness.items.some(item => item.path === 'brand.fonts.unused'), false);

    const missingButton = cloneBundle(meridian);
    missingButton.primitives.primitives = missingButton.primitives.primitives.filter(entry => entry.id !== 'button');
    const missingButtonResult = validateProjectWithSourceGraph(missingButton, {}, () => []);
    assert.equal(missingButtonResult.ok, false);
    assert.ok(missingButtonResult.diagnostics.some(item => item.ruleId === 'primitive-missing' && item.boundary === 'primitive.button'));

    const badFontFace = cloneBundle(meridian);
    const firstStyle = badFontFace.primitives.primitives[0]!.prototype.styles[0]!;
    badFontFace.prototypeSourceContents[firstStyle] =
      `@font-face { font-family: "Bogus"; src: url("../assets/bogus-missing.woff2") format("woff2"); }\n${badFontFace.prototypeSourceContents[firstStyle]}`;
    const badFontFaceResult = validateProjectWithSourceGraph(badFontFace, {}, () => []);
    assert.equal(badFontFaceResult.ok, false);
    assert.ok(badFontFaceResult.diagnostics.some(item => item.ruleId === 'font-face-asset'));

    const withUnusedFont = cloneBundle(meridian);
    assert.ok(withUnusedFont.brand);
    withUnusedFont.brand.fonts = [
      ...(withUnusedFont.brand.fonts ?? []),
      { family: 'Unused Display', source: 'asset', assets: ['prototype/assets/unused.woff2'] }
    ];

    const baselineUnused = validateProjectWithSourceGraph(withUnusedFont, { mode: 'baseline', fileExists: () => true }, () => []);
    assert.equal(baselineUnused.diagnostics.some(item => item.ruleId === 'brand-font-unused'), false);

    const strictUnused = validateProjectWithSourceGraph(withUnusedFont, { mode: 'strict', fileExists: () => true }, () => []);
    assert.equal(strictUnused.ok, false);
    assert.ok(strictUnused.diagnostics.some(item => item.ruleId === 'brand-font-unused'));

    const unusedReadiness = createReadinessReportWithSourceGraph(withUnusedFont, () => []);
    const unusedFontItem = unusedReadiness.items.find(item => item.path === 'brand.fonts.unused');
    assert.equal(unusedFontItem?.severity, 'blocker');
    assert.equal(unusedFontItem?.source, 'declared');

    const blockedDesign = cloneBundle(withUnusedFont);
    blockedDesign.components.components[0].prototype = 'invalid' as never;
    const blockedReadiness = createReadinessReportWithSourceGraph(blockedDesign, () => []);
    assert.equal(blockedReadiness.items.some(item => item.path === 'brand.fonts.unused'), false);
    const blockedStrict = validateProjectWithSourceGraph(blockedDesign, { mode: 'strict', fileExists: () => true }, () => []);
    assert.equal(blockedStrict.diagnostics.some(item => item.ruleId === 'brand-font-unused'), false);

    const noBrand = cloneBundle(meridian);
    noBrand.brand = undefined;
    const noBrandReadiness = createReadinessReportWithSourceGraph(noBrand, () => []);
    assert.ok(noBrandReadiness.items.some(item => item.path === 'brand' && item.severity === 'pending'));
  });
});
