import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { step } from '../../src/core/migrations/3.0.0-to-3.1.0';

const PROTOTYPE = { source: 'prototype/a.html', styles: [], localValueExceptions: [] };

function project(extra: Record<string, unknown> = {}): Map<string, string> {
  const files: Record<string, unknown> = {
    'manifest.json': { schemaVersion: '3.0.0', project: { id: 'demo' }, prototypeHost: { mode: 'static' }, boards: [] },
    'tokens.json': { schemaVersion: '3.0.0', projectId: 'demo', tokenGroups: [] },
    'screens.json': { schemaVersion: '3.0.0', projectId: 'demo', pages: [], screens: [] },
    'primitives.json': { schemaVersion: '3.0.0', projectId: 'demo', primitives: [{ id: 'button', slots: [], prototype: PROTOTYPE }] },
    'components.json': { schemaVersion: '3.0.0', projectId: 'demo', groups: [], components: [{ id: 'card', slots: [], prototype: PROTOTYPE }, { id: 'row', slots: [] }] },
    ...extra
  };
  return new Map(Object.entries(files).map(([file, value]) => [file, JSON.stringify(value)]));
}

function read(files: ReadonlyMap<string, string>, file: string): any {
  return JSON.parse(files.get(file)!);
}

describe('step 3.0.0 to 3.1.0', () => {
  it('adds an empty base sheet after prototypeHost, and empty params after slots', () => {
    const { files, changes, stamped } = step.run(project());
    assert.deepEqual(Object.keys(read(files, 'manifest.json')), ['schemaVersion', 'project', 'prototypeHost', 'baseSheet', 'boards']);
    assert.equal(read(files, 'manifest.json').baseSheet, '');
    assert.deepEqual(Object.keys(read(files, 'primitives.json').primitives[0]), ['id', 'slots', 'params', 'prototype']);
    assert.deepEqual(read(files, 'components.json').components.map((component: object) => Object.keys(component)), [['id', 'slots', 'params', 'prototype'], ['id', 'slots', 'params']]);
    assert.deepEqual(read(files, 'components.json').components[0].params, []);
    assert.deepEqual(changes, [
      'manifest.json: added "baseSheet": "", so the documents load no base sheet.',
      'primitives.json: added "params": [] to 1 primitive.',
      'components.json: added "params": [] to 2 components.'
    ]);
    assert.deepEqual([...stamped.files].sort(), ['components.json', 'manifest.json', 'primitives.json', 'screens.json', 'tokens.json']);
    for (const file of stamped.files) assert.equal(read(files, file).schemaVersion, '3.1.0', file);
  });

  it('keeps a base sheet and params that a file already holds', () => {
    const params = [{ id: 'gap', name: 'Gap', description: 'Sets the gap.', type: 'length' }];
    const { files, changes } = step.run(project({
      'manifest.json': { schemaVersion: '3.0.0', prototypeHost: { mode: 'static' }, baseSheet: 'prototype/base.css' },
      'primitives.json': { schemaVersion: '3.0.0', primitives: [{ id: 'button', slots: [], params }] }
    }));
    assert.equal(read(files, 'manifest.json').baseSheet, 'prototype/base.css');
    assert.deepEqual(read(files, 'primitives.json').primitives[0].params, params);
    assert.deepEqual(changes, ['components.json: added "params": [] to 2 components.']);
  });

  it('adds each field at the end when its neighbour is missing, and does not assume a list', () => {
    const { files, changes } = step.run(project({
      'manifest.json': { schemaVersion: '3.0.0', project: { id: 'demo' } },
      'primitives.json': { schemaVersion: '3.0.0', primitives: [{ id: 'button' }, 'text'] },
      'components.json': { schemaVersion: '3.0.0', components: null }
    }));
    assert.deepEqual(Object.keys(read(files, 'manifest.json')), ['schemaVersion', 'project', 'baseSheet']);
    assert.deepEqual(read(files, 'primitives.json').primitives, [{ id: 'button', params: [] }, 'text']);
    assert.equal(read(files, 'components.json').components, null);
    assert.deepEqual(changes, ['manifest.json: added "baseSheet": "", so the documents load no base sheet.', 'primitives.json: added "params": [] to 1 primitive.']);
  });

  it('keeps the version of a file that is already past 3.0.0', () => {
    const { files, stamped } = step.run(project({ 'tokens.json': { schemaVersion: '3.1.0', projectId: 'demo', tokenGroups: [] } }));
    assert.equal(read(files, 'tokens.json').schemaVersion, '3.1.0');
    assert.ok(!stamped.files.includes('tokens.json'));
  });
});
