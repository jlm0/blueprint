import assert from 'node:assert/strict';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import { compilePrototypeDocument } from '../../src/prototype/compiler';
import { validateProject } from '../../src/prototype/validate-project';
import { withProjectCopy } from '../support/project-copies';

const STARTER = 'starter/design/blueprint';
const CLUSTER_CSS = 'prototype/components/action-cluster.css';
const CLUSTER_ROOT = '[data-blueprint-component="action-cluster"]';

const PARAMS = [
  { id: 'gap', name: 'Gap', description: 'Sets the space between the buttons.', type: 'length' },
  { id: 'tone', name: 'Tone', description: 'Sets the color of the cluster edge.', type: 'color' }
];

async function editJson(root: string, file: string, edit: (value: any) => void): Promise<void> {
  const target = path.join(root, file);
  const value = JSON.parse(await readFile(target, 'utf8'));
  edit(value);
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`);
}

/** Declares the params on the starter component and places it once in the home screen with the attributes. */
async function placeCluster(root: string, attributes: string, params: unknown[] = PARAMS): Promise<void> {
  await editJson(root, 'components.json', value => {
    value.components.find((component: { id: string }) => component.id === 'action-cluster').params = params;
  });
  await appendFile(path.join(root, CLUSTER_CSS), `\n${CLUSTER_ROOT} { gap: var(--param-gap, var(--app-space-2)); border-color: var(--param-tone, currentColor); }\n`);
  await writeFile(path.join(root, 'prototype/screens/home.html'), `<main data-blueprint-screen="home" data-blueprint-state="default"><section data-blueprint-section="actions"><blueprint-use kind="component" ref="action-cluster"${attributes}></blueprint-use></section></main>\n`);
  await editJson(root, 'screens.json', value => {
    const home = value.screens.find((screen: { id: string }) => screen.id === 'home');
    home.sections.push({
      id: 'actions',
      name: 'Actions',
      description: 'Holds one action cluster for the param test.',
      styleRefs: [],
      styleEvidence: [],
      uses: [{ kind: 'component', id: 'action-cluster', reason: 'Holds the actions.' }],
      prototypeOnly: false,
      notes: [],
      implementationHints: [],
      implementationTargets: []
    });
    home.prototype.renderedUses.push({ kind: 'component', id: 'action-cluster' });
  });
}

async function resultWith(attributes: string, params?: unknown[]) {
  return withProjectCopy(async root => {
    await placeCluster(root, attributes, params);
    return validateProject(await loadProjectFromFs(root));
  }, STARTER);
}

function rootTag(html: string): string {
  return html.match(/<div[^>]*data-blueprint-component="action-cluster"[^>]*>/)?.[0] ?? '';
}

describe('values for one instance', () => {
  it('sets each passed param on the placed root, and initial for each omitted param', async () => {
    await withProjectCopy(async root => {
      await placeCluster(root, ' param-gap="12px" param-tone="color.foreground"');
      const bundle = await loadProjectFromFs(root);
      assert.deepEqual(validateProject(bundle).errors, []);
      const screen = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'home' } }).html;
      assert.match(rootTag(screen), / style="--param-gap:12px;--param-tone:var\(--app-color-foreground\)"/);
      assert.equal(rootTag(screen).includes('param-gap='), false);
      const specimen = compilePrototypeDocument({ bundle, target: { kind: 'component', id: 'action-cluster' } }).html;
      assert.match(rootTag(specimen), / style="--param-gap:initial;--param-tone:initial"/);
    }, STARTER);
  });

  it('accepts each param type in its own form', async () => {
    const params = [
      { id: 'gap', name: 'Gap', description: 'Sets the space between the buttons.', type: 'length' },
      { id: 'fill', name: 'Fill', description: 'Sets how much of the track is full.', type: 'percentage' },
      { id: 'count', name: 'Count', description: 'Sets the number of columns.', type: 'number' },
      { id: 'turn', name: 'Turn', description: 'Sets the angle of the mark.', type: 'angle' },
      { id: 'tone', name: 'Tone', description: 'Sets the color of the cluster edge.', type: 'color' }
    ];
    const result = await resultWith(' param-gap="0" param-fill="40%" param-count="3" param-turn="45deg" param-tone="color.foreground"', params);
    assert.deepEqual(result.errors, []);
  });

  for (const { attributes, error } of [
    { attributes: ' tone="accent"', error: 'component "action-cluster" received unsupported <blueprint-use> attribute "tone". Fix: remove "tone" from this <blueprint-use>. It takes kind, ref, state, class, variant, size, href, data-blueprint-section, param-<id>.' },
    { attributes: ' param-size="2"', error: 'component "action-cluster" received param-size, which it does not declare. Fix: add { "id": "size", "name", "description", "type" } to params of component "action-cluster", or remove param-size from this <blueprint-use>.' },
    { attributes: ' param-gap="wide"', error: 'component "action-cluster" received param-gap="wide", which is not a length. Fix: set param-gap to a length, such as "12px".' },
    { attributes: ' param-gap="var(--app-space-2)"', error: 'component "action-cluster" received param-gap="var(--app-space-2)", which is not a length. Fix: set param-gap to a length, such as "12px".' },
    { attributes: ' param-tone="#ffffff"', error: 'component "action-cluster" received param-tone="#ffffff", which names no color token. Fix: set param-tone to the id of a color token, such as "color.surface".' },
    { attributes: ' param-tone="space.space-1"', error: 'component "action-cluster" received param-tone="space.space-1", which names no color token. Fix: set param-tone to the id of a color token, such as "color.surface".' }
  ]) {
    it(`refuses a placement with${attributes}`, async () => {
      const { contractErrors } = await resultWith(attributes);
      assert.ok(contractErrors.some(found => found.includes(error)), contractErrors.join('\n'));
    });
  }

  it('refuses var() of a param that the reusable does not declare', async () => {
    const { styleErrors } = await withProjectCopy(async root => {
      await placeCluster(root, '');
      await appendFile(path.join(root, CLUSTER_CSS), `${CLUSTER_ROOT} { padding: var(--param-pad, 0); }\n`);
      await appendFile(path.join(root, 'prototype/screens/home.css'), '[data-blueprint-screen="home"] { margin: var(--param-gap, 0); }\n');
      return validateProject(await loadProjectFromFs(root));
    }, STARTER);
    assert.ok(styleErrors.includes('component.action-cluster prototype/components/action-cluster.css padding: "var(--param-pad, 0)" reads --param-pad, which no param of component.action-cluster declares. Fix: add { "id": "pad", "name", "description", "type" } to params of component.action-cluster, or replace var(--param-pad) with var() of a token.'), styleErrors.join('\n'));
    assert.ok(styleErrors.includes('screen.home prototype/screens/home.css margin: "var(--param-gap, 0)" reads --param-gap, which no param of screen.home declares. Fix: read --param-gap only in a sheet of a reusable that declares the param, or replace var(--param-gap) with var() of a token.'), styleErrors.join('\n'));
  });

  it('refuses a param declared twice', async () => {
    const { contractErrors } = await resultWith('', [PARAMS[0], PARAMS[0]]);
    assert.ok(contractErrors.includes('component.action-cluster.params lists "gap" twice. Fix: keep one entry per param.'), contractErrors.join('\n'));
  });

  for (const { params, names } of [
    { params: [{ ...PARAMS[0], type: 'size' }], names: /params\.0\.type|params\[0\]\.type/ },
    { params: [{ ...PARAMS[0], unit: 'px' }], names: /unit/ }
  ]) {
    it(`refuses the param shape ${JSON.stringify(params[0]).slice(-24)}`, async () => {
      await withProjectCopy(async root => {
        await placeCluster(root, '', params);
        await assert.rejects(loadProjectFromFs(root), (error: Error) => names.test(error.message) && /Fix: /.test(error.message));
      }, STARTER);
    });
  }
});
