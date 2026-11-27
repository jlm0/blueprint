import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import { lintLocalStyleValues } from '../../src/core/style-lint';
import { collectStyleRuleIssues } from '../../src/core/style-rules';
import { createReadinessReport, validateProject } from '../../src/prototype/validate-project';

const meridianRoot = 'fixtures/valid/meridian-finance/design/blueprint';
const starterRoot = 'starter/design/blueprint';
const screenCss = 'prototype/screens/transactions.css';

describe('local style value lint', () => {
  it('keeps token-driven screen and component CSS clean', async () => {
    assert.deepEqual(lintLocalStyleValues(await loadProjectFromFs(meridianRoot)), []);
  });

  it('flags literal colors, restated tokens, and screen visual chrome, while permitting unique screen spacing and structural dimensions', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += `
.drift {
  color: #ff0000;
  padding: 20px 3px;
  border-radius: 5px;
  gap: 5px;
  width: 320px;
  min-height: 180px;
  background: var(--app-color-background, #fff);
  mask-image: linear-gradient(#000 0 0);
}`;
    assert.deepEqual(
      lintLocalStyleValues(bundle).map(issue => [issue.rule, issue.property, issue.category, issue.tokenStyleRef]),
      [
        ['literal-color', 'color', 'color', undefined],
        ['restated-token', 'padding', 'spacing', '--app-space-5'],
        ['untokenized-value', 'border-radius', 'radius', undefined]
      ]
    );

    const strict = validateProject(bundle, { mode: 'strict' });
    assert.equal(strict.ok, false);
    assert.match(strict.errors.join('\n'), /screen\.transactions prototype\/screens\/transactions\.css color: "#ff0000" uses a literal color/);
    assert.match(strict.errors.join('\n'), /padding: "20px 3px" restates token --app-space-5; use var\(--app-space-5\)/);
    assert.match(strict.errors.join('\n'), /border-radius: "5px" uses an untokenized radius value \(5px\)/);
    const baseline = validateProject(bundle);
    assert.match(baseline.errors.join('\n'), /color: "#ff0000" uses a literal color/);
    assert.match(baseline.errors.join('\n'), /border-radius: "5px" uses an untokenized radius value/);
    assert.doesNotMatch(baseline.errors.join('\n'), /gap: "5px"|width|min-height/);
    const readiness = createReadinessReport(bundle);
    assert.equal(readiness.tier, 'blocked');
    assert.ok(readiness.blockers.some(item => item.path === `screen.transactions.localValues.${screenCss}.color`));
    assert.ok(readiness.blockers.some(item => item.path === `screen.transactions.localValues.${screenCss}.border-radius`));
  });

  it('enforces tokens across spacing, radius, stroke, shadow, and typography in primitives, components, and baseSheet', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    bundle.manifest.baseSheet = 'prototype/base.css';
    bundle.prototypeSourceContents['prototype/base.css'] = 'body { color: var(--app-color-foreground); margin: 7px; font-weight: 600; }';
    bundle.prototypeSourceContents['prototype/primitives/button.css'] += `
.button__bad {
  gap: 13px;
  border-radius: 50%;
  border: var(--app-stroke-width) solid var(--app-color-border);
  outline-style: dashed;
  box-shadow: 0 2px 8px var(--app-color-shadow);
  font-size: calc(var(--app-type-body-size) + 2ch);
  font-weight: bold;
  line-height: 1.45;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.button__ok {
  gap: calc(var(--app-space-1) * 1.5);
  padding: 0 var(--app-space-2);
  border-radius: max(0px, calc(var(--app-radius-md) - var(--app-space-1)));
  border: var(--app-stroke-width) var(--app-stroke-style) oklch(from var(--app-color-surface) calc(l - 0.04) c h);
  box-shadow: inset var(--app-stroke-width) 0 0 var(--app-color-primary);
  font-weight: calc(var(--app-type-label-weight) + 100);
  line-height: var(--app-type-body-line-height);
  letter-spacing: 0;
  text-transform: none;
}`;
    const issues = lintLocalStyleValues(bundle);
    assert.deepEqual(
      issues.map(issue => [issue.boundary, issue.rule, issue.category, issue.property]),
      [
        ['primitive.button', 'untokenized-value', 'spacing', 'gap'],
        ['primitive.button', 'untokenized-value', 'radius', 'border-radius'],
        ['primitive.button', 'untokenized-value', 'stroke', 'border'],
        ['primitive.button', 'untokenized-value', 'stroke', 'outline-style'],
        ['primitive.button', 'untokenized-value', 'shadow', 'box-shadow'],
        ['primitive.button', 'raw-font-size', 'typography', 'font-size'],
        ['primitive.button', 'untokenized-value', 'typography', 'font-weight'],
        ['primitive.button', 'untokenized-value', 'typography', 'line-height'],
        ['primitive.button', 'untokenized-value', 'typography', 'letter-spacing'],
        ['primitive.button', 'untokenized-value', 'typography', 'text-transform'],
        ['project.root', 'untokenized-value', 'spacing', 'margin'],
        ['project.root', 'untokenized-value', 'typography', 'font-weight']
      ]
    );
    assert.equal(issues.filter(issue => issue.boundary === 'project.root').every(issue => issue.noExceptions === true), true);
  });

  it('allows token math and relative colors on screens while flagging untokenized screen chrome and active exploration candidates', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += `
.screen__ok {
  width: 240px;
  height: calc(100vh - 64px);
  padding: var(--app-space-4) 21px;
  background: oklch(from var(--app-color-surface) calc(l - 0.03) c h);
  border-radius: clamp(var(--app-radius-sm), var(--app-radius-md), var(--app-radius-lg));
  line-height: 0;
}
.screen__bad {
  border-width: thin;
  line-height: 1.42;
  letter-spacing: -0.02em;
  text-transform: capitalize;
  text-shadow: 0 2px 4px currentColor;
}`;
    assert.deepEqual(
      lintLocalStyleValues(bundle).map(issue => [issue.rule, issue.property, issue.category]),
      [
        ['untokenized-value', 'border-width', 'stroke'],
        ['untokenized-value', 'line-height', 'typography'],
        ['restated-token', 'letter-spacing', 'typography'],
        ['untokenized-value', 'text-transform', 'typography'],
        ['untokenized-value', 'text-shadow', 'shadow']
      ]
    );

    const active = bundle.explorations.explorations.find(exp => exp.lifecycle === 'active');
    assert.ok(active);
    const candidateSheet = active.candidates[0].prototype.styles.find(ref => ref.endsWith('transactions.css') || ref.includes('exploration'))!;
    const targetSheet = active.candidates[0].prototype.styles.find(ref => ref.includes('transactions.exploration-'))!;
    assert.ok(candidateSheet && targetSheet);
    bundle.prototypeSourceContents[targetSheet] += '\n[data-blueprint-screen="transactions"] .candidate__drift { text-transform: uppercase; }\n';
    const validated = validateProject(bundle);
    assert.equal(validated.ok, false);
    assert.ok(validated.errors.some(err => err.includes(`candidate.${active.candidates[0].id}`) && err.includes('text-transform')));
  });

  it('tells the agent to replace only the part of a value that restates a token', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += '\n.part { padding: 3px 20px; margin: 20px; }';
    const errors = validateProject(bundle, { mode: 'strict' }).errors.join('\n');
    assert.match(errors, /padding: "3px 20px" restates token --app-space-5; use var\(--app-space-5\) or declare the literal in prototype\.localValueExceptions\. Fix: replace "20px" in "3px 20px" with var\(--app-space-5\) in prototype\/screens\/transactions\.css\./);
    assert.match(errors, /margin: "20px" restates token --app-space-5; use var\(--app-space-5\) or declare the literal in prototype\.localValueExceptions\. Fix: replace "20px" with var\(--app-space-5\) in prototype\/screens\/transactions\.css\./);
  });

  it('names a root for each owner of a stylesheet in a selector-root fix', async () => {
    const shared = async (ownerCount: number): Promise<string[]> => {
      const bundle = await loadProjectFromFs(meridianRoot);
      const screens = bundle.screens.screens.slice(0, ownerCount);
      assert.equal(screens.length, ownerCount);
      for (const screen of screens) {
        assert.ok(screen.prototype);
        screen.prototype.styles = ['prototype/shared.css'];
      }
      bundle.prototypeSourceContents['prototype/shared.css'] = '.stray { margin: 0; }';
      return collectStyleRuleIssues(bundle).filter(issue => issue.rule === 'selector-root' && issue.location === 'prototype/shared.css').map(issue => issue.message);
    };
    const root = (bundle: { screens: { screens: { id: string }[] } }, index: number): string => `[data-blueprint-screen="${bundle.screens.screens[index].id}"]`;
    const bundle = await loadProjectFromFs(meridianRoot);
    assert.deepEqual(await shared(2), [
      `selector ".stray" does not start at the root of any of the 2 boundaries that use prototype/shared.css. Fix: start this selector with one :where() that lists the root of each boundary that it styles, as in ":where(${root(bundle, 0)}, ${root(bundle, 1)}) .stray", in prototype/shared.css. Or nest this rule in a rule whose selector is that :where(). Or move this rule to the stylesheet of the boundary that it styles.`
    ]);
    assert.deepEqual(await shared(4), [
      `selector ".stray" does not start at the root of any of the 4 boundaries that use prototype/shared.css. Fix: start this selector with one :where() that lists the root of each boundary that it styles, as in ":where(${root(bundle, 0)}, ${root(bundle, 1)}, ${root(bundle, 2)}) .stray", in prototype/shared.css, with the roots of 1 more boundary that lists this stylesheet. Or nest this rule in a rule whose selector is that :where(). Or move this rule to the stylesheet of the boundary that it styles.`
    ]);
  });

  it('clears selector-root on a shared stylesheet when each owner has its own selector', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const screens = bundle.screens.screens.slice(0, 2);
    for (const screen of screens) {
      assert.ok(screen.prototype);
      screen.prototype.styles = ['prototype/shared.css'];
    }
    const selectors = screens.map(screen => `[data-blueprint-screen="${screen.id}"] .stray`).join(', ');
    bundle.prototypeSourceContents['prototype/shared.css'] = `${selectors} { margin: 0; }`;
    assert.deepEqual(collectStyleRuleIssues(bundle).filter(issue => issue.rule === 'selector-root' && issue.location === 'prototype/shared.css'), []);
  });

  it('clears selector-root on a shared stylesheet with one :where() or :is() whose each branch starts at an owner', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const screens = bundle.screens.screens.slice(0, 3);
    for (const screen of screens) {
      assert.ok(screen.prototype);
      screen.prototype.styles = ['prototype/shared.css'];
    }
    const roots = screens.map(screen => `[data-blueprint-screen="${screen.id}"]`);
    bundle.prototypeSourceContents['prototype/shared.css'] = [
      `:where(${roots.join(', ')}) .stray { margin: 0; }`,
      `:is(${roots.join(', ')}) > .other { margin: 0; }`,
      `.lead:where(${roots.join(', ')}, ${roots.map(root => `${root} *`).join(', ')}) { margin: 0; }`,
      `:where(${roots.join(', ')}) { .nested { margin: 0; } }`,
      `:where(${roots[0]}, .stray) .outside { margin: 0; }`
    ].join('\n');
    assert.deepEqual(collectStyleRuleIssues(bundle).filter(issue => issue.rule === 'selector-root' && issue.location === 'prototype/shared.css').map(issue => issue.message.split(' does not')[0]), [
      `selector ":where(${roots[0]}, .stray) .outside"`
    ]);
  });

  it('reports reach-descendant with selector-root when the rooted form of a type subject crosses into a reusable', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += '\nsvg { display: block; }\n.transactions__list { margin: 0; }\nhtml, body p, :root { margin: 0; }';
    const issues = collectStyleRuleIssues(bundle).filter(issue => issue.location === screenCss);
    const rulesOf = (selector: string): string[] => issues.filter(issue => issue.message.startsWith(`selector "${selector}"`)).map(issue => issue.rule);
    assert.deepEqual(rulesOf('svg'), ['selector-root', 'reach-descendant']);
    assert.deepEqual(rulesOf('.transactions__list'), []);
    assert.deepEqual(['html', 'body p', ':root'].map(rulesOf), [['selector-root'], ['selector-root'], ['selector-root']]);
  });

  it('reports each owner of a shared stylesheet that no selector starts at, unless no selector starts at any owner', async () => {
    const rulesFor = async (css: string): Promise<string[]> => {
      const bundle = await loadProjectFromFs(meridianRoot);
      for (const screen of bundle.screens.screens.slice(0, 3)) {
        assert.ok(screen.prototype);
        screen.prototype.styles = ['prototype/shared.css'];
      }
      bundle.prototypeSourceContents['prototype/shared.css'] = css;
      return collectStyleRuleIssues(bundle).filter(issue => issue.location === 'prototype/shared.css' || issue.location === 'prototype.styles').map(issue => `${issue.rule} ${issue.boundary}`);
    };
    const bundle = await loadProjectFromFs(meridianRoot);
    const [first, second, third] = bundle.screens.screens.map(screen => screen.id);
    assert.deepEqual(await rulesFor(`[data-blueprint-screen="${first}"] .part { margin: 0; }`), [`unnamed-owner screen.${second}`, `unnamed-owner screen.${third}`]);
    assert.deepEqual(await rulesFor(`:where([data-blueprint-screen="${first}"], [data-blueprint-screen="${second}"]) .part { margin: 0; } [data-blueprint-screen="${third}"] { margin: 0; }`), []);
    assert.deepEqual(await rulesFor('.stray { margin: 0; }'), [`selector-root screen.${first}`]);
    assert.deepEqual(await rulesFor(`@font-face { font-family: "Inter"; } [data-blueprint-screen="${first}"] .part { margin: 0; }`), []);
  });

  it('counts an owner as named when a selector names another owner with the same source', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const [first, second] = bundle.screens.screens;
    assert.ok(first.prototype && second.prototype);
    first.prototype.styles = ['prototype/shared.css'];
    second.prototype.styles = ['prototype/shared.css'];
    second.prototype.source = first.prototype.source;
    bundle.prototypeSourceContents['prototype/shared.css'] = `[data-blueprint-screen="${first.id}"] .part { margin: 0; }`;
    assert.deepEqual(collectStyleRuleIssues(bundle).filter(issue => issue.rule === 'unnamed-owner'), []);
  });

  it('checks a nested selector once for each parent selector and reports the first copy that fails', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const root = '[data-blueprint-screen="transactions"]';
    bundle.prototypeSourceContents[screenCss] += `\n:where(${root}), ${root}.alt { :not(&) { margin: 0; } .x:not(&) { margin: 0; } }\n.stray, ${root} { & .y { margin: 0; } }`;
    assert.deepEqual(collectStyleRuleIssues(bundle).filter(issue => issue.location === screenCss).map(issue => `${issue.rule} ${issue.message.split(' does not')[0]}`), [
      `selector-root selector ":not(&)" nested in ":where(${root})"`,
      `selector-root selector ".x:not(&)" nested in ":where(${root})"`,
      'selector-root selector ".stray"'
    ]);
  });

  it('allows container layout properties on reusable roots in screen stylesheets', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += '\n[data-blueprint-screen="transactions"] [data-blueprint-primitive="card"] { container: card / inline-size; container-name: card; container-type: inline-size; }\n';
    assert.deepEqual(collectStyleRuleIssues(bundle).filter(issue => issue.location === screenCss), []);
  });

  it('holds canonical primitive CSS to the same token-only rule', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    assert.deepEqual(lintLocalStyleValues(bundle), []);
    bundle.prototypeSourceContents['prototype/primitives/button.css'] += '\n.drift { color: #ffffff; gap: 8px; border-width: 1px; }';
    assert.deepEqual(
      lintLocalStyleValues(bundle).map(issue => [issue.boundary, issue.property, issue.tokenStyleRef]),
      [['primitive.button', 'color', undefined], ['primitive.button', 'gap', '--app-space-2'], ['primitive.button', 'border-width', '--app-stroke-width']]
    );
  });

  it('accepts literals declared in prototype.localValueExceptions', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += '\n.brand-mark { color: #ff0000; }';
    const screen = bundle.screens.screens.find(candidate => candidate.id === 'transactions');
    assert.ok(screen?.prototype);
    screen.prototype.localValueExceptions = [
      ...screen.prototype.localValueExceptions ?? [],
      { property: 'color', value: '#FF0000', reason: 'Partner brand mark color is contractually fixed.' }
    ];
    assert.deepEqual(lintLocalStyleValues(bundle), []);
  });

  it('does not read a literal in a CSS string as a value', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += '\n.quote::before { content: "use color: #fff here"; }\n.gap::after { content: "rgb(0, 0, 0)"; gap: 3px; }';
    assert.deepEqual(lintLocalStyleValues(bundle), []);
  });

  it('does not read a literal in a CSS comment as a value', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += '\n/* color: #fff */\n.note { /* color: #fff; */ gap: /* #fff */ 3px; }';
    assert.deepEqual(lintLocalStyleValues(bundle), []);
  });

  it('still reads a literal beside a string, a comment, or a url, and reports the value as written', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += `
.next {
  content: "a" /* b */;
  background:   url("a.png")   #FF0000 /* hero */ ;
  color: rgb(0, 0, 0) !important;
  padding: 20px;
  margin: var(--app-space-5, 20px);
  --local: #123456;
  border-color: var(--missing, rgb(0, 0, 0));
}`;
    assert.deepEqual(
      lintLocalStyleValues(bundle).map(issue => [issue.property, issue.value, issue.category, issue.tokenStyleRef]),
      [
        ['background', 'url("a.png") #FF0000', 'color', undefined],
        ['color', 'rgb(0, 0, 0) !important', 'color', undefined],
        ['padding', '20px', 'spacing', '--app-space-5'],
        ['--local', '#123456', 'color', undefined],
        ['border-color', 'var(--missing, rgb(0, 0, 0))', 'color', undefined]
      ]
    );
  });

  it('keeps reading a stylesheet that postcss cannot parse', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    bundle.prototypeSourceContents[screenCss] += '\n.open { color: #ff0000; content: "#00ff00"; gap: 8px; padding: 20px }\n.never-closed { margin: 0;';
    assert.deepEqual(
      lintLocalStyleValues(bundle).map(issue => [issue.property, issue.value, issue.category]),
      [['color', '#ff0000', 'color'], ['gap', '8px', 'spacing'], ['padding', '20px', 'spacing']]
    );
    assert.match(validateProject(bundle).errors.join('\n'), /prototype\/screens\/transactions\.css cannot be parsed, so Blueprint cannot check its rules\./);
    assert.equal(validateProject(bundle, { mode: 'strict' }).ok, false);
  });
});
