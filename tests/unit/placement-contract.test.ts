import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BASE_PRIMITIVE_TEXT } from '../../src/core/base-primitive-text';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle, ReusableAxis, ReusableDefinition } from '../../src/core/types';
import { compilePrototypeDocument } from '../../src/prototype/compiler';
import { validateProject } from '../../src/prototype/validate-project';

const STARTER = 'starter/design/blueprint';
const CLUSTER = { kind: 'component' as const, id: 'action-cluster' };
const ROW = { kind: 'component' as const, id: 'action-row' };
const CLUSTER_HTML = 'prototype/components/action-cluster.html';
const ROW_HTML = 'prototype/components/action-row.html';

function axisOf(...ids: string[]): ReusableAxis {
  return { default: ids[0], values: ids.map(id => ({ id, name: id, description: `The ${id} value.` })) };
}

function component(bundle: BlueprintProjectBundle, id: string): ReusableDefinition {
  const found = bundle.components.components.find(candidate => candidate.id === id);
  assert.ok(found, `expected component ${id}`);
  return found;
}

function rootTag(html: string, boundary: string): string {
  return html.match(new RegExp(`<[a-z]+[^>]*data-blueprint-${boundary}[^>]*>`))?.[0] ?? '';
}

/** The cluster takes two sizes and two states of the button, and forwards both. */
async function forwardingCluster(): Promise<BlueprintProjectBundle> {
  const bundle = await loadProjectFromFs(STARTER);
  const cluster = component(bundle, 'action-cluster');
  cluster.sizes = axisOf('md', 'sm');
  cluster.states = axisOf('normal', 'hover');
  bundle.prototypeSourceContents[CLUSTER_HTML] = '<div data-blueprint-component="action-cluster" data-blueprint-slot="actions"><blueprint-use kind="primitive" ref="button" size="@size" state="@state"><span slot="label">Go</span></blueprint-use></div>';
  return bundle;
}

/** A row that places the cluster, so that a forwarded axis passes through two placements. */
function addRow(bundle: BlueprintProjectBundle, markup: string, uses: ReusableDefinition['uses']): void {
  const row = structuredClone(component(bundle, 'action-cluster'));
  Object.assign(row, { id: 'action-row', name: 'Action row', uses, slots: [], sizes: axisOf('md', 'sm'), states: axisOf('normal', 'hover') });
  row.prototype = { ...row.prototype, source: ROW_HTML, styles: [] };
  bundle.components.components.push(row);
  bundle.prototypeSourceContents[ROW_HTML] = markup;
}

describe('axis forwarding', () => {
  it('gives the placed reusable the size and the state of each specimen', async () => {
    const bundle = await forwardingCluster();
    const forwarded = compilePrototypeDocument({ bundle, target: CLUSTER, size: 'sm', state: 'hover' });
    const button = rootTag(forwarded.html, 'primitive="button"');
    assert.match(button, /data-blueprint-size="sm"/);
    assert.match(button, /data-blueprint-state="hover"/);
    assert.deepEqual(forwarded.observedUses.map(use => `${use.id}:${use.size}:${use.state}`), ['button:sm:hover']);

    const defaults = compilePrototypeDocument({ bundle, target: CLUSTER });
    assert.deepEqual(defaults.observedUses.map(use => `${use.id}:${use.size}:${use.state}`), ['button:md:normal']);
  });

  it('passes a forwarded axis through a chain of placements', async () => {
    const bundle = await forwardingCluster();
    addRow(bundle, '<div data-blueprint-component="action-row"><blueprint-use kind="component" ref="action-cluster" size="@size" state="@state"></blueprint-use></div>', [{ kind: 'component', id: 'action-cluster', reason: 'The actions.' }]);
    const compiled = compilePrototypeDocument({ bundle, target: ROW, size: 'sm', state: 'hover' });
    assert.deepEqual(compiled.observedUses.map(use => `${use.id}:${use.size}:${use.state}`), ['action-cluster:sm:hover', 'button:sm:hover']);
    assert.match(rootTag(compiled.html, 'primitive="button"'), /data-blueprint-size="sm"/);
  });

  it('reads a forwarded axis in slot content from the boundary that wrote it', async () => {
    const bundle = await loadProjectFromFs(STARTER);
    addRow(
      bundle,
      '<div data-blueprint-component="action-row"><blueprint-use kind="component" ref="action-cluster"><span slot="actions"><blueprint-use kind="primitive" ref="button" size="@size" state="@state"><span slot="label">Go</span></blueprint-use></span></blueprint-use></div>',
      [{ kind: 'component', id: 'action-cluster', reason: 'The actions.' }]
    );
    const compiled = compilePrototypeDocument({ bundle, target: ROW, size: 'sm', state: 'hover' });
    assert.deepEqual(compiled.observedUses.map(use => `${use.id}:${use.size}:${use.state}`), ['action-cluster:default:default', 'button:sm:hover']);
  });

  it('refuses a forwarded axis in a screen, and names the declared values in the Fix', async () => {
    const bundle = await loadProjectFromFs(STARTER);
    const screen = bundle.screens.screens.find(candidate => candidate.id === 'home');
    assert.ok(screen?.prototype);
    screen.sections = [{ id: 'actions', name: 'Actions', description: 'One action.', styleRefs: [], styleEvidence: [], uses: [{ kind: 'primitive', id: 'button', reason: 'One action.' }], prototypeOnly: false, notes: [], implementationHints: [], implementationTargets: [] }];
    delete screen.prototype.renderedUses;
    bundle.prototypeSourceContents[screen.prototype.source] = '<main data-blueprint-screen="home" data-blueprint-state="default"><blueprint-use kind="primitive" ref="button" size="@size"></blueprint-use></main>';
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'home' } }),
      { message: 'screen "home" places primitive "button" with size="@size", and only a primitive or a component can forward its size. Fix: set size on this <blueprint-use> in prototype/screens/home.html to a size that primitive "button" declares: "sm", "md", "lg", "icon".' }
    );
  });
});

async function clusterPlacingButton(attributes: string): Promise<BlueprintProjectBundle> {
  const bundle = await loadProjectFromFs(STARTER);
  bundle.prototypeSourceContents[CLUSTER_HTML] = `<div data-blueprint-component="action-cluster" data-blueprint-slot="actions"><blueprint-use kind="primitive" ref="button"${attributes}><span slot="label">Go</span></blueprint-use></div>`;
  return bundle;
}

const BUTTON_VARIANTS = '"primary", "secondary", "outline", "ghost", "destructive", "link"';

const SPACING_CASES: ReadonlyArray<[written: string, list: string]> = [
  ['secondary  outline', 'secondary outline'],
  [' secondary', 'secondary'],
  ['secondary\toutline', 'secondary outline'],
  ['secondary, outline', 'secondary outline'],
  ['secondary,outline', 'secondary outline'],
  ['secondary | outline', 'secondary outline']
];

describe('a list of variants on a placement', () => {
  it('stamps each variant on the root in the order of the list', async () => {
    const compiled = compilePrototypeDocument({ bundle: await clusterPlacingButton(' variant="outline secondary"'), target: CLUSTER });
    assert.match(rootTag(compiled.html, 'primitive="button"'), /data-blueprint-variant="outline secondary"/);
    assert.deepEqual(compiled.observedUses.map(use => `${use.id}:${use.variant}`), ['button:outline secondary']);
  });

  it('names each variant of a list that the reusable does not declare', async () => {
    const bundle = await clusterPlacingButton(' variant="secondary glass halo"');
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: CLUSTER }),
      { message: `primitive "button" does not declare the variants "glass", "halo" of variant="secondary glass halo"; it declares ${BUTTON_VARIANTS}. Fix: remove "glass", "halo" from this variant list, or add them to variants.values of primitive "button".` }
    );
  });

  it('refuses a variant that the list repeats', async () => {
    const bundle = await clusterPlacingButton(' variant="secondary outline secondary"');
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: CLUSTER }),
      { message: 'primitive "button" receives variant="secondary outline secondary", which lists "secondary" twice. Fix: write each variant once in this list, as variant="secondary outline".' }
    );
  });

  it('refuses a list that is not separated by one space', async () => {
    for (const [written, list] of SPACING_CASES) {
      const bundle = await clusterPlacingButton(` variant="${written}"`);
      assert.throws(
        () => compilePrototypeDocument({ bundle, target: CLUSTER }),
        { message: `primitive "button" receives variant="${written}". Fix: separate the variants with one space, as variant="${list}".` }
      );
    }
  });

  it('refuses a variant of the list that unsupported takes out of the placed state', async () => {
    const bundle = await clusterPlacingButton(' variant="secondary link" state="loading"');
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button);
    button.unsupported = [{ axis: 'variant', value: 'link', state: 'loading', reason: 'A link shows no spinner.' }];
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: CLUSTER }),
      { message: 'primitive "button" does not support variant "link" in state "loading": A link shows no spinner. Fix: pass another variant or state, or remove this pair from unsupported on primitive "button".' }
    );
  });
});

const MERIDIAN = 'fixtures/valid/meridian-finance/design/blueprint';
const TITLE_BINDING = 'screen.overview.section.title.uses.primitive.button.binding';
const MERIDIAN_BUTTON_VARIANTS = '"primary", "secondary", "outline", "ghost", "destructive", "link", "pill", "pill-wide", "pill-outline", "pill-ghost", "pill-reversed", "pill-reversed-outline", "ghost-muted", "ghost-reversed"';

async function titleBindingErrors(variant: string): Promise<string[]> {
  const bundle = await loadProjectFromFs(MERIDIAN);
  const section = bundle.screens.screens.find(screen => screen.id === 'overview')?.sections.find(candidate => candidate.id === 'title');
  const use = section?.uses.find(candidate => candidate.kind === 'primitive' && candidate.id === 'button');
  assert.ok(use?.binding, 'expected a binding on the button of section overview/title');
  use.binding.variant = variant;
  return validateProject(bundle).contractErrors.filter(error => error.startsWith(TITLE_BINDING));
}

describe('one variant for a specimen and a capture', () => {
  it('names the single form when the variant of a specimen is a list', async () => {
    const bundle = await loadProjectFromFs(STARTER);
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: { kind: 'primitive', id: 'button' }, variant: 'primary secondary' }),
      { message: `primitive "button" renders one variant in a specimen and a capture, and "primary secondary" is a list. Fix: pass one of ${BUTTON_VARIANTS}, and capture each variant in its own call.` }
    );
  });
});

describe('a list of variants in a section binding', () => {
  it('accepts declared variants with one space between them', async () => {
    assert.deepEqual(await titleBindingErrors('pill-outline pill-wide'), []);
    assert.deepEqual(await titleBindingErrors('pill'), []);
  });

  it('refuses a list that is not separated by one space', async () => {
    for (const [written, list] of SPACING_CASES) {
      assert.deepEqual(await titleBindingErrors(written), [
        `${TITLE_BINDING}: primitive "button" receives "variant": "${written}". Fix: separate the variants with one space, as "variant": "${list}".`
      ]);
    }
  });

  it('refuses a variant that the list repeats', async () => {
    assert.deepEqual(await titleBindingErrors('pill-wide pill-outline pill-wide'), [
      `${TITLE_BINDING}: primitive "button" receives "variant": "pill-wide pill-outline pill-wide", which lists "pill-wide" twice. Fix: write each variant once in this list, as "variant": "pill-wide pill-outline".`
    ]);
  });

  it('names each variant of the list that the reusable does not declare', async () => {
    assert.deepEqual(await titleBindingErrors('pill glass halo'), [
      `${TITLE_BINDING}: primitive "button" does not declare the variants "glass", "halo" of "variant": "pill glass halo"; it declares ${MERIDIAN_BUTTON_VARIANTS}. Fix: remove "glass", "halo" from this variant list, or add them to variants.values of primitive "button".`
    ]);
    assert.deepEqual(await titleBindingErrors('inherit'), [
      `${TITLE_BINDING}: primitive "button" does not declare the variant "inherit" of "variant": "inherit"; it declares ${MERIDIAN_BUTTON_VARIANTS}. Fix: remove "inherit" from this variant list, or add it to variants.values of primitive "button".`
    ]);
  });
});

async function clusterPlacingIcon(attributes: string): Promise<BlueprintProjectBundle> {
  const bundle = await loadProjectFromFs(STARTER);
  bundle.prototypeSourceContents[CLUSTER_HTML] = `<div data-blueprint-component="action-cluster" data-blueprint-slot="actions"><blueprint-use kind="primitive" ref="icon"${attributes}><svg viewBox="0 0 1 1"></svg></blueprint-use></div>`;
  component(bundle, 'action-cluster').uses = [{ kind: 'primitive', id: 'icon', reason: 'The test draws a glyph.' }];
  return bundle;
}

describe('a labelled drawing', () => {
  it('moves role and aria-label to the icon root, and removes aria-hidden from that root', async () => {
    const compiled = compilePrototypeDocument({ bundle: await clusterPlacingIcon(' role="img" aria-label="Upload complete"'), target: CLUSTER });
    const root = rootTag(compiled.html, 'primitive="icon"');
    assert.match(root, /role="img"/);
    assert.match(root, /aria-label="Upload complete"/);
    assert.doesNotMatch(root, /aria-hidden/);
  });

  it('keeps aria-hidden on the root of an icon with no label', async () => {
    const compiled = compilePrototypeDocument({ bundle: await clusterPlacingIcon(''), target: CLUSTER });
    const root = rootTag(compiled.html, 'primitive="icon"');
    assert.match(root, /aria-hidden="true"/);
    assert.doesNotMatch(root, /role=|aria-label=/);
  });

  it('refuses another role, an empty label, and a role or a label alone', async () => {
    const cases: Array<[string, string]> = [
      [' role="presentation" aria-label="Upload"', 'primitive "icon" receives role="presentation". Fix: set role="img" on this <blueprint-use>, with an aria-label that names the drawing, or remove role and aria-label when the drawing is decorative.'],
      [' role="img" aria-label=" "', 'primitive "icon" receives an empty aria-label. Fix: write the name of the drawing in aria-label, as aria-label="Upload complete", or remove role and aria-label when the drawing is decorative.'],
      [' role="img"', 'primitive "icon" receives role="img" with no aria-label. Fix: add aria-label="<name of the drawing>" to this <blueprint-use>, or remove role when the drawing is decorative.'],
      [' aria-label="Upload"', 'primitive "icon" receives aria-label="Upload" with no role. Fix: add role="img" to this <blueprint-use>, or remove aria-label when the drawing is decorative.']
    ];
    for (const [attributes, message] of cases) {
      const bundle = await clusterPlacingIcon(attributes);
      assert.throws(() => compilePrototypeDocument({ bundle, target: CLUSTER }), { message });
    }
  });

  it('names the hidden default and the labelled form in the icon text that each sidecar carries', () => {
    const text = BASE_PRIMITIVE_TEXT.icon.accessibility;
    assert.match(text, /hidden from screen readers by default/);
    assert.match(text, /`role="img"` and an `aria-label`/);
    assert.doesNotMatch(text, /decorative/);
  });

  it('refuses a label on a primitive other than icon', async () => {
    const bundle = await clusterPlacingButton(' role="img" aria-label="Go"');
    assert.throws(() => compilePrototypeDocument({ bundle, target: CLUSTER }), /primitive "button" received unsupported <blueprint-use> attribute "role"\. Fix: remove "role" from this <blueprint-use>\./);
  });
});
