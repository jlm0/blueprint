import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import { compilePrototypeDocument } from '../../src/prototype/compiler';
import { validateProject } from '../../src/prototype/validate-project';
import { withProjectCopy } from '../support/project-copies';

const STARTER = 'starter/design/blueprint';
const CLUSTER = { kind: 'component', id: 'action-cluster' } as const;

async function withInverseVariant<T>(canvas: unknown, run: (root: string) => Promise<T>, axis: 'variants' | 'sizes' = 'variants'): Promise<T> {
  return withProjectCopy(async root => {
    const file = path.join(root, 'components.json');
    const components = JSON.parse(await readFile(file, 'utf8'));
    const cluster = components.components.find((component: { id: string }) => component.id === 'action-cluster');
    cluster[axis].values[0].description = 'Sits on the page background.';
    cluster[axis].values.push({ id: 'inverse', name: 'Inverse', description: 'Sits on the foreground color.', canvas });
    await writeFile(file, `${JSON.stringify(components, null, 2)}\n`);
    return run(root);
  }, STARTER);
}

describe('specimen canvas of a variant', () => {
  it('paints the canvas token of a variant in its specimen, and color.background for each other variant', async () => {
    await withInverseVariant('color.foreground', async root => {
      const bundle = await loadProjectFromFs(root);
      assert.deepEqual(validateProject(bundle).errors, []);
      const inverse = compilePrototypeDocument({ bundle, target: CLUSTER, variant: 'inverse' }).html;
      assert.ok(inverse.includes('html,body{background:var(--app-color-foreground);}'), inverse.slice(0, 1200));
      assert.equal(inverse.includes('background:var(--app-color-background);'), false);
      const plain = compilePrototypeDocument({ bundle, target: CLUSTER }).html;
      assert.ok(plain.includes('html,body{background:var(--app-color-background);}'));
    });
  });

  it('refuses a canvas that names no token', async () => {
    await withInverseVariant('color.missing', async root => {
      const { contractErrors } = validateProject(await loadProjectFromFs(root));
      assert.ok(contractErrors.includes('component.action-cluster.variants.inverse.canvas "color.missing" names no token in tokens.json. Fix: set canvas to the id of a color token, such as "color.surface", or delete canvas.'), contractErrors.join('\n'));
    });
  });

  it('refuses a canvas that names a token of another type', async () => {
    await withInverseVariant('space.space-1', async root => {
      const { contractErrors } = validateProject(await loadProjectFromFs(root));
      assert.ok(contractErrors.includes('component.action-cluster.variants.inverse.canvas "space.space-1" names a space token. Fix: set canvas to the id of a color token, such as "color.surface", or delete canvas.'), contractErrors.join('\n'));
    });
  });

  it('refuses a canvas on a size', async () => {
    await withInverseVariant('color.foreground', async root => {
      await assert.rejects(loadProjectFromFs(root), /canvas/);
    }, 'sizes');
  });
});
