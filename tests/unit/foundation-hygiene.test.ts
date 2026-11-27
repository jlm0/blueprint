import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectDesignFindings } from '../../src/core/findings';
import {
  collectFoundationHygiene,
  REUSABLE_EXCEPTION_COUNT_THRESHOLD,
  SCREEN_DENSITY_MIN_COUNT,
  SCREEN_EXCEPTION_COUNT_THRESHOLD,
  SCREEN_EXCEPTION_DENSITY_THRESHOLD
} from '../../src/core/foundation-hygiene';
import { loadProjectFromFs } from '../../src/core/load';
import { collectProseAdvisories } from '../../src/core/prose-advisories';
import { validateOutputSchema } from '../../src/mcp/schemas';
import { validateProject } from '../../src/prototype/validate-project';

const starterRoot = 'starter/design/blueprint';

describe('foundation hygiene checks', () => {
  it('flags high exception density on reusables at threshold without blocking validation', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const button = bundle.primitives.primitives.find(item => item.id === 'button')!;
    const styleRef = button.prototype.styles[0];

    bundle.prototypeSourceContents[styleRef] += '\n.button__custom-a { color: #112233; }\n';
    button.prototype.localValueExceptions = [
      { property: 'color', value: '#112233', reason: 'One deliberate exception below reusable threshold.' }
    ];
    assert.equal(REUSABLE_EXCEPTION_COUNT_THRESHOLD, 2);
    assert.equal(
      collectFoundationHygiene(bundle).some(item => item.rule === 'high-exception-density' && item.localId === 'button'),
      false
    );

    bundle.prototypeSourceContents[styleRef] += '\n.button__custom-b { padding: 13px; }\n';
    button.prototype.localValueExceptions.push({
      property: 'padding',
      value: '13px',
      reason: 'Second deliberate exception triggers reusable density advisory.'
    });

    const validation = validateProject(bundle);
    assert.equal(validation.ok, true);
    assert.deepEqual(validation.errors, []);

    const density = validation.hygiene.find(item => item.rule === 'high-exception-density' && item.localId === 'button');
    assert.ok(density);
    assert.equal(density.kind, 'primitive');
    assert.equal(density.count, 2);
    assert.ok((density.total ?? 0) > 0);
    assert.equal(density.location, 'prototype.localValueExceptions');
  });

  it('flags screens exceeding exception count or density ratio thresholds', async () => {
    assert.equal(SCREEN_EXCEPTION_COUNT_THRESHOLD, 5);
    assert.equal(SCREEN_DENSITY_MIN_COUNT, 3);
    assert.equal(SCREEN_EXCEPTION_DENSITY_THRESHOLD, 0.25);

    const bundle = await loadProjectFromFs(starterRoot);
    const home = bundle.screens.screens.find(item => item.id === 'home')!;
    const homeCss = home.prototype.styles[0];

    // 2 exceptions across sparse screen CSS stay below SCREEN_DENSITY_MIN_COUNT (3)
    bundle.prototypeSourceContents[homeCss] = `
[data-blueprint-screen="home"] {
  color: #101010;
  background: #f0f0f0;
  border-color: var(--app-color-border);
  box-shadow: var(--app-shadow-sm);
  border-radius: var(--app-radius-md);
  font-weight: var(--app-type-body-weight);
  line-height: var(--app-type-body-line-height);
  letter-spacing: var(--app-type-body-tracking);
  text-transform: var(--app-type-body-case);
  outline: none;
}`;
    home.prototype.localValueExceptions = [
      { property: 'color', value: '#101010', reason: 'Screen test 1.' },
      { property: 'background', value: '#f0f0f0', reason: 'Screen test 2.' }
    ];
    assert.equal(
      collectFoundationHygiene(bundle).some(item => item.rule === 'high-exception-density' && item.localId === 'home'),
      false
    );

    // 3rd exception gives 3 / 10 = 0.30 >= 0.25 -> flagged via density ratio
    bundle.prototypeSourceContents[homeCss] = bundle.prototypeSourceContents[homeCss].replace(
      'border-radius: var(--app-radius-md);',
      'border-radius: 9px;'
    );
    home.prototype.localValueExceptions.push({
      property: 'border-radius',
      value: '9px',
      reason: 'Screen test 3 pushes ratio to 30%.'
    });

    const validation = validateProject(bundle);
    assert.equal(validation.ok, true);
    const advisory = validation.hygiene.find(item => item.rule === 'high-exception-density' && item.localId === 'home');
    assert.ok(advisory);
    assert.equal(advisory.kind, 'screen');
    assert.equal(advisory.count, 3);
    assert.equal(advisory.total, 10);
    assert.equal(advisory.ratio, 0.3);
  });

  it('audits unused and single-use tokens with transitive composite, SVG, param, brand, and canvas counting', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const colorGroup = bundle.tokens.tokenGroups.find(group => group.id === 'color')!;
    const spaceGroup = bundle.tokens.tokenGroups.find(group => group.id === 'space')!;
    const typeGroup = bundle.tokens.tokenGroups.find(group => group.id === 'typography')!;

    colorGroup.tokens.push(
      { id: 'dead-tone', name: 'Dead tone', type: 'color', value: '#334455', description: 'Unused test token.', styleRef: '--app-color-dead-tone' },
      { id: 'solo-tone', name: 'Solo tone', type: 'color', value: '#445566', description: 'Single-use test token.', styleRef: '--app-color-solo-tone' },
      { id: 'chain-a', name: 'Chain A', type: 'color', value: 'oklch(from var(--app-color-chain-b) l c h)', description: 'Dead chain head.', styleRef: '--app-color-chain-a' },
      { id: 'chain-b', name: 'Chain B', type: 'color', value: 'oklch(from var(--app-color-chain-a) l c h)', description: 'Cyclic dead chain tail.', styleRef: '--app-color-chain-b' },
      { id: 'svg-tone', name: 'SVG tone', type: 'color', value: '#223344', description: 'Referenced via SVG attributes.', styleRef: '--app-color-svg-tone' },
      { id: 'param-tone', name: 'Param tone', type: 'color', value: '#556677', description: 'Referenced via blueprint-use params.', styleRef: '--app-color-param-tone' }
    );
    spaceGroup.tokens.push(
      { id: 'part-leaf', name: 'Part leaf', type: 'space', value: '3px', description: 'Sub-token consumed twice through composite.', styleRef: '--app-space-part-leaf' }
    );
    typeGroup.tokens.push(
      { id: 'derived-size', name: 'Derived size', type: 'typography', value: 'var(--app-space-part-leaf)', description: 'Composite token used twice.', styleRef: '--app-type-derived-size' }
    );

    const home = bundle.screens.screens.find(item => item.id === 'home')!;
    const homeCss = home.prototype.styles[0];
    const homeHtml = home.prototype.source;
    const iconHtml = bundle.primitives.primitives.find(item => item.id === 'icon')!.prototype.source;

    bundle.prototypeSourceContents[homeCss] = `
[data-blueprint-screen="home"] {
  color: var(--app-color-solo-tone);
  margin: var(--app-type-derived-size);
  padding: var(--app-type-derived-size);
}`;
    bundle.prototypeSourceContents[homeHtml] = `
<main data-blueprint-screen="home">
  <blueprint-use kind="primitive" ref="badge" param-tone="color.param-tone"></blueprint-use>
  <blueprint-use kind="primitive" ref="badge" param-other="color.param-tone"></blueprint-use>
</main>`;
    bundle.prototypeSourceContents[iconHtml] += '\n<svg viewBox="0 0 1 1" fill="var(--app-color-svg-tone)" stroke="var(--app-color-svg-tone)"></svg>';

    const advisories = collectFoundationHygiene(bundle);
    const bySubject = new Map(advisories.map(item => [item.subject, item]));

    assert.equal(bySubject.get('--app-color-dead-tone')?.rule, 'unused-token');
    assert.equal(bySubject.get('--app-color-dead-tone')?.count, 0);
    assert.equal(bySubject.get('--app-color-chain-a')?.rule, 'unused-token');
    assert.equal(bySubject.get('--app-color-chain-b')?.rule, 'unused-token');
    assert.equal(bySubject.get('--app-color-solo-tone')?.rule, 'single-use-token');
    assert.equal(bySubject.get('--app-color-solo-tone')?.count, 1);

    // Transitive composite, SVG paint, and blueprint-use params hit >= 2 uses, so none are flagged.
    assert.equal(bySubject.has('--app-space-part-leaf'), false);
    assert.equal(bySubject.has('--app-type-derived-size'), false);
    assert.equal(bySubject.has('--app-color-svg-tone'), false);
    assert.equal(bySubject.has('--app-color-param-tone'), false);
  });

  it('matches MCP validateOutputSchema with non-blocking hygiene advisories in-process', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const result = validateProject(bundle);
    const parsed = validateOutputSchema.parse({
      command: 'validate',
      project: starterRoot,
      projectId: bundle.manifest.project.id,
      mode: 'baseline',
      ok: result.ok,
      errors: result.errors,
      diagnostics: result.diagnostics,
      findings: collectDesignFindings(bundle),
      prose: collectProseAdvisories(bundle),
      hygiene: result.hygiene
    });
    assert.equal(parsed.ok, true);
    assert.ok(Array.isArray(parsed.hygiene));
    assert.ok(parsed.hygiene.length > 0);
  });

  it('includes repeated-screen-markup advisories in collectFoundationHygiene', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const block = '<section class="dup"><header><h2>Title</h2><span>Sub</span></header><div><p>Body</p><span>Meta</span></div></section>';
    bundle.screens.pages.push({ id: 'extra', name: 'Extra', description: 'Extra page.' });
    bundle.screens.screens.push({
      ...structuredClone(bundle.screens.screens[0]!),
      id: 'extra-screen',
      name: 'Extra frame',
      page: 'extra',
      prototype: {
        ...structuredClone(bundle.screens.screens[0]!.prototype),
        source: 'prototype/screens/extra-screen.html',
        styles: ['prototype/screens/home.css']
      }
    });
    bundle.prototypeSourceContents['prototype/screens/home.html'] = `<main data-blueprint-screen="home">${block}</main>`;
    bundle.prototypeSourceContents['prototype/screens/web-home.html'] = `<main data-blueprint-screen="web-home">${block}</main>`;
    bundle.prototypeSourceContents['prototype/screens/extra-screen.html'] = `<main data-blueprint-screen="extra-screen">${block}</main>`;

    const advisories = collectFoundationHygiene(bundle);
    assert.ok(advisories.some(item => item.rule === 'repeated-screen-markup' && item.count === 3));
  });
});
