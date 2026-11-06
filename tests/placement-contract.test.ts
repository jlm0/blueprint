import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadProjectFromFs } from '../src/core/load';
import type { BlueprintProjectBundle, ReusableAxis, ReusableDefinition } from '../src/core/types';
import { compilePrototypeDocument } from '../src/prototype/compiler';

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
