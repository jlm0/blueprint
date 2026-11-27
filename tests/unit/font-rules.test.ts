import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectUnusedBrandFontIssues } from '../../src/core/font-rules';
import { loadProjectFromFs } from '../../src/core/load';
import type { ValidationIssue } from '../../src/core/types';
import { createReadinessReport, validateProject } from '../../src/prototype/validate-project';

const MERIDIAN = 'fixtures/valid/meridian-finance/design/blueprint';

describe('unused brand asset font rules', () => {
  it('passes meridian-finance and checks @font-face references across screen, primitive, component, and baseSheet stylesheets', async () => {
    const meridian = await loadProjectFromFs(MERIDIAN);
    const meridianIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(meridianIssues, meridian);
    assert.deepEqual(meridianIssues, []);

    // Without brand.json or brand.fonts, returns empty.
    const noBrand = structuredClone(meridian);
    delete noBrand.brand;
    const noBrandIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(noBrandIssues, noBrand);
    assert.deepEqual(noBrandIssues, []);

    // Non-asset fonts are ignored; missing stylesheet files do not throw; unlisted stylesheets do not count.
    const withNonAssetAndMissingSheet = structuredClone(meridian);
    withNonAssetAndMissingSheet.brand!.fonts = [
      { family: 'Inter', source: 'system', assets: ['prototype/assets/fonts/ignored.woff2'] }
    ];
    withNonAssetAndMissingSheet.screens.screens[0]!.prototype.styles.push('prototype/screens/missing.css');
    const nonAssetIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(nonAssetIssues, withNonAssetAndMissingSheet);
    assert.deepEqual(nonAssetIssues, []);

    const withUnlistedSheet = structuredClone(meridian);
    withUnlistedSheet.brand!.fonts.push({ family: 'Unlisted', source: 'asset', assets: ['prototype/assets/fonts/unlisted.woff2'] });
    withUnlistedSheet.prototypeSourceContents['prototype/screens/unlisted.css'] =
      '@font-face { font-family: "Unlisted"; src: url("../assets/fonts/unlisted.woff2") format("woff2"); }\n';
    const unlistedIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(unlistedIssues, withUnlistedSheet);
    assert.equal(unlistedIssues.length, 1);
    assert.equal(unlistedIssues[0]?.ruleId, 'brand-font-unused');

    // Add an unreferenced asset font to brand.fonts -> baseline passes, strict & readiness fail.
    meridian.brand!.fonts.push({
      family: 'Fraunces',
      source: 'asset',
      assets: ['prototype/assets/fonts/fraunces.woff2']
    });
    meridian.prototypeAssetContents['prototype/assets/fonts/fraunces.woff2'] = {
      mediaType: 'font/woff2',
      base64: 'd09GRg=='
    };

    const issues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(issues, meridian);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.ruleId, 'brand-font-unused');
    assert.equal(issues[0]?.location, 'brand.json');
    assert.match(issues[0]!.message, /Fraunces.*fraunces\.woff2.*Fix:/);

    assert.equal(validateProject(meridian, { fileExists: () => true }).errors.some(e => e.includes('fraunces.woff2')), false);
    assert.ok(validateProject(meridian, { mode: 'strict', fileExists: () => true }).diagnostics.some(d => d.ruleId === 'brand-font-unused'));
    assert.ok(createReadinessReport(meridian).blockers.some(b => b.path === 'brand.fonts.unused'));

    // Empty manifest.baseSheet string does not read prototypeSourceContents[''].
    const withEmptyBaseSheet = structuredClone(meridian);
    withEmptyBaseSheet.manifest.baseSheet = '';
    withEmptyBaseSheet.prototypeSourceContents[''] =
      '@font-face { font-family: "Fraunces"; src: url("prototype/assets/fonts/fraunces.woff2") format("woff2"); }\n';
    const emptyBaseIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(emptyBaseIssues, withEmptyBaseSheet);
    assert.equal(emptyBaseIssues.length, 1);

    // Referencing in manifest.baseSheet, a primitive, component, or screen stylesheet passes.
    const withBase = structuredClone(meridian);
    withBase.manifest.baseSheet = 'prototype/base.css';
    withBase.prototypeSourceContents['prototype/base.css'] =
      '@font-face { font-family: "Fraunces"; src: url("./assets/fonts/fraunces.woff2") format("woff2"); }\n';
    const baseIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(baseIssues, withBase);
    assert.deepEqual(baseIssues, []);

    const withPrim = structuredClone(meridian);
    const primStyle = withPrim.primitives.primitives[0]!.prototype.styles[0]!;
    withPrim.prototypeSourceContents[primStyle] =
      `@font-face { font-family: "Fraunces"; src: url("../assets/fonts/fraunces.woff2") format("woff2"); }\n${withPrim.prototypeSourceContents[primStyle]}`;
    const primIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(primIssues, withPrim);
    assert.deepEqual(primIssues, []);

    const withComp = structuredClone(meridian);
    const compStyle = withComp.components.components[0]!.prototype.styles[0]!;
    withComp.prototypeSourceContents[compStyle] =
      `@font-face { font-family: "Fraunces"; src: url("../assets/fonts/fraunces.woff2") format("woff2"); }\n${withComp.prototypeSourceContents[compStyle]}`;
    const compIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(compIssues, withComp);
    assert.deepEqual(compIssues, []);

    const withScreen = structuredClone(meridian);
    const screenOnlyStyle = 'prototype/screens/screen-only-font.css';
    withScreen.screens.screens[0]!.prototype.styles.push(screenOnlyStyle);
    withScreen.prototypeSourceContents[screenOnlyStyle] =
      '@font-face { font-family: "Fraunces"; src: url("../assets/fonts/fraunces.woff2") format("woff2"); }\n';
    const screenIssues: ValidationIssue[] = [];
    collectUnusedBrandFontIssues(screenIssues, withScreen);
    assert.deepEqual(screenIssues, []);
  });
});
