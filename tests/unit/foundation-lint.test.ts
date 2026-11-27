import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  concentricRadiusCss,
  concentricRadiusPx,
  deriveSurfaceLadder,
  lintFoundationCraft,
  lintScaleMonotonicity,
  lintSurfaceProgression,
  lintTypographyLineHeights,
  oklabDistance,
  parseColorToOklch,
  resolveColor,
  stepSurfaceOklch,
  TYPOGRAPHY_LINE_HEIGHT_RANGES
} from '../../src';
import { collectDesignFindings } from '../../src/core/findings';
import { loadProjectFromFs } from '../../src/core/load';
import { createTokenCss } from '../../src/prototype/compiler';
import { createReadinessReport, validateProject } from '../../src/prototype/validate-project';
import type { BlueprintProjectBundle } from '../../src/core/types';

function cloneStarter(bundle: BlueprintProjectBundle): BlueprintProjectBundle {
  return structuredClone(bundle);
}

describe('geometric coupling and mathematical craft guardrails', () => {
  it('computes concentric inner radii clamped at 0px', () => {
    assert.equal(concentricRadiusPx(24, 12), 12);
    assert.equal(concentricRadiusPx(12, 4), 8);
    assert.equal(concentricRadiusPx(8, 16), 0);
  });

  it('emits depth-isolated concentric radius rules in compiler output', () => {
    const css = concentricRadiusCss();
    assert.match(css, /:where\(\[data-blueprint-surface\],\[data-blueprint-container\]\)/);
    assert.match(css, /--blueprint-depth-1-radius/);
    assert.match(css, /--blueprint-depth-6-radius/);
    assert.match(css, /--blueprint-radius-inner: max\(0px, calc\(var\(--blueprint-radius-outer\) - var\(--blueprint-container-padding\)\)\)/);
  });

  it('resolves CSS Color 5 relative oklch() and color-mix() expressions accurately', () => {
    const vars = new Map([
      ['--app-color-surface', '#ffffff'],
      ['--app-surface-depth-step', '-0.021']
    ]);
    const lookup = (name: string): string | undefined => vars.get(name);

    const level2 = resolveColor('oklch(from var(--app-color-surface) clamp(0, calc(l + var(--app-surface-depth-step) * 1), 1) c h)', lookup);
    assert.ok(level2);
    assert.ok(Math.abs(level2.oklch.l - 0.979) < 0.001);

    const mixed = resolveColor('color-mix(in oklch, #ffffff 80%, #000000 20%)');
    assert.ok(mixed);
    assert.ok(mixed.oklch.l > 0.7 && mixed.oklch.l < 0.9);

    const parsed = parseColorToOklch('#18181b');
    assert.ok(parsed && parsed.l < 0.3);
  });

  it('derives OKLCH surface depth progressions and falls back when surface-2..6 are omitted', async () => {
    const bundle = cloneStarter(await loadProjectFromFs('starter/design/blueprint'));
    const lightLadder = deriveSurfaceLadder('#ffffff', '-0.021');
    assert.equal(lightLadder.length, 6);
    for (let i = 1; i < lightLadder.length; i += 1) {
      assert.ok(lightLadder[i].oklch.l < lightLadder[i - 1].oklch.l);
      assert.ok(oklabDistance(lightLadder[i - 1].oklch, lightLadder[i].oklch) >= 0.015);
    }

    const darkStep = stepSurfaceOklch('#0f172a', 2);
    assert.ok(darkStep && darkStep.oklch.l > (parseColorToOklch('#0f172a')?.l ?? 0));

    const colorGroup = bundle.tokens.tokenGroups.find(group => group.id === 'color');
    assert.ok(colorGroup);
    colorGroup.tokens = colorGroup.tokens.filter(token => !/^surface-[2-6]$/.test(token.id));
    const tokenCss = createTokenCss(bundle);
    assert.match(tokenCss, /--app-color-surface-2:\s*oklch\(/);
    assert.match(tokenCss, /--app-color-surface-6:\s*oklch\(/);
    assert.deepEqual(lintSurfaceProgression(bundle), []);
  });

  it('allows expressive power-law-breaking scales while catching scale inversions', async () => {
    const starter = await loadProjectFromFs('starter/design/blueprint');

    // Heavy expressive display jump remains valid without rigid ratio enforcement.
    const expressive = cloneStarter(starter);
    const typeGroup = expressive.tokens.tokenGroups.find(group => group.id === 'typography');
    assert.ok(typeGroup);
    const displaySize = typeGroup.tokens.find(token => token.id === 'display-size');
    assert.ok(displaySize);
    displaySize.value = '88px';
    assert.deepEqual(lintFoundationCraft(expressive), []);

    // Non-monotonic spacing inversion fails both validator and findings/readiness.
    const inverted = cloneStarter(starter);
    const spaceGroup = inverted.tokens.tokenGroups.find(group => group.id === 'space');
    assert.ok(spaceGroup);
    const space2 = spaceGroup.tokens.find(token => token.id === 'space-2');
    assert.ok(space2);
    space2.value = '20px';
    assert.ok(lintScaleMonotonicity(inverted).some(issue => issue.ruleId === 'scale-monotonicity'));
    assert.ok(collectDesignFindings(inverted).some(finding => finding.rule === 'scale-monotonicity'));
    assert.equal(createReadinessReport(inverted).tier, 'blocked');
    assert.equal(validateProject(inverted).ok, false);
  });

  it('validates readable line-height ranges per typographic tier', async () => {
    const starter = await loadProjectFromFs('starter/design/blueprint');

    // Tight display headline (0.95) is valid in display tier, whereas same ratio fails in body tier.
    const tightDisplay = cloneStarter(starter);
    const typeGroup = tightDisplay.tokens.tokenGroups.find(group => group.id === 'typography')!;
    typeGroup.tokens.find(token => token.id === 'display-line-height')!.value = '0.95';
    assert.equal(TYPOGRAPHY_LINE_HEIGHT_RANGES.display.min, 0.9);
    assert.deepEqual(lintTypographyLineHeights(tightDisplay), []);

    const tightBody = cloneStarter(starter);
    tightBody.tokens.tokenGroups
      .find(group => group.id === 'typography')!
      .tokens.find(token => token.id === 'body-line-height')!.value = '1.0';
    const issues = lintTypographyLineHeights(tightBody);
    assert.ok(issues.some(issue => issue.ruleId === 'typography-line-height' && issue.message.includes('body tier')));
  });

  it('validates dark and light OKLCH surface progression and rejects reversed progression', async () => {
    const bundle = cloneStarter(await loadProjectFromFs('starter/design/blueprint'));
    const surfaceGroup = bundle.tokens.tokenGroups.find(group => group.id === 'surface')!;
    const colorGroup = bundle.tokens.tokenGroups.find(group => group.id === 'color')!;

    // Reversed light step causes surface levels to clamp at L=1.
    surfaceGroup.tokens.find(token => token.id === 'depth-step')!.value = '0.025';
    const reversed = lintSurfaceProgression(bundle);
    assert.ok(reversed.some(issue => issue.ruleId === 'surface-progression'));

    // Switching to dark surface with negative step also reverses dark progression.
    colorGroup.tokens.find(token => token.id === 'surface')!.value = '#0f172a';
    surfaceGroup.tokens.find(token => token.id === 'depth-step')!.value = '-0.025';
    assert.ok(lintSurfaceProgression(bundle).some(issue => issue.ruleId === 'surface-progression'));

    // Switching dark surface to positive step succeeds.
    surfaceGroup.tokens.find(token => token.id === 'depth-step')!.value = '0.036';
    assert.deepEqual(lintSurfaceProgression(bundle), []);
  });
});
