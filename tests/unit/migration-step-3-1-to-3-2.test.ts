import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { step } from '../../src/core/migrations/3.1.0-to-3.2.0';

function project(extra: Record<string, unknown> = {}): Map<string, string> {
  const files: Record<string, unknown> = {
    'manifest.json': { schemaVersion: '3.1.0', project: { id: 'demo' } },
    'tokens.json': {
      schemaVersion: '3.1.0',
      projectId: 'demo',
      tokenGroups: [
        { id: 'color', name: 'Color', description: 'Colors.', styleRefs: [], notes: [], tokens: [] },
        { id: 'shape', name: 'Shape', description: 'Shapes.', styleRefs: [], notes: [], tokens: [] },
        { id: 'typography', name: 'Typography', description: 'Type.', styleRefs: [], notes: [], tokens: [] }
      ]
    },
    'screens.json': { schemaVersion: '3.1.0', projectId: 'demo', pages: [], screens: [] },
    'primitives.json': { schemaVersion: '3.1.0', projectId: 'demo', primitives: [] },
    'components.json': { schemaVersion: '3.1.0', projectId: 'demo', groups: [], components: [] },
    ...extra
  };
  return new Map(Object.entries(files).map(([file, value]) => [file, JSON.stringify(value)]));
}

function read(files: ReadonlyMap<string, string>, file: string): any {
  return JSON.parse(files.get(file)!);
}

describe('step 3.1.0 to 3.2.0', () => {
  it('seeds the default stroke token group after shape and stamps 3.2.0 across files and saved records', () => {
    const { files, changes, stamped } = step.run(project({
      'brand.json': { schemaVersion: '3.1.0', projectId: 'demo' },
      'explorations/a.json': { schemaVersion: '3.1.0', exploration: { id: 'a' } },
      'history/home-v1.json': { schemaVersion: '3.1.0', entry: { version: 1 } }
    }));
    const tokens = read(files, 'tokens.json');
    assert.deepEqual(tokens.tokenGroups.map((group: { id: string }) => group.id), ['color', 'shape', 'stroke', 'typography']);
    const strokeGroup = tokens.tokenGroups[2];
    assert.deepEqual(
      strokeGroup.tokens.map((token: { id: string; value: string; styleRef: string }) => [token.id, token.value, token.styleRef]),
      [
        ['width', '1px', '--app-stroke-width'],
        ['width-strong', '2px', '--app-stroke-width-strong'],
        ['width-accent', '3px', '--app-stroke-width-accent'],
        ['width-focus', '2px', '--app-stroke-width-focus'],
        ['style', 'solid', '--app-stroke-style'],
        ['style-divider', 'solid', '--app-stroke-style-divider']
      ]
    );
    assert.deepEqual(changes, ['tokens.json: added the default "stroke" token group for border, outline, and divider rules.']);
    assert.deepEqual([...stamped.files].sort(), ['brand.json', 'components.json', 'manifest.json', 'primitives.json', 'screens.json', 'tokens.json']);
    assert.deepEqual([...stamped.records].sort(), ['explorations/a.json', 'history/home-v1.json']);
    for (const file of [...stamped.files, ...stamped.records]) {
      assert.equal(read(files, file).schemaVersion, '3.2.0', file);
    }
  });

  it('skips seeding when stroke tokens, a stroke group, or canonical stroke styleRefs already exist', () => {
    const withStrokeToken = step.run(project({
      'tokens.json': {
        schemaVersion: '3.1.0',
        projectId: 'demo',
        tokenGroups: [
          {
            id: 'shape',
            name: 'Shape',
            description: 'Shape.',
            styleRefs: [],
            notes: [],
            tokens: [{ id: 'border-w', name: 'Border width', type: 'stroke', value: '1px', description: 'Width.', styleRef: '--app-stroke-width' }]
          }
        ]
      }
    }));
    assert.deepEqual(withStrokeToken.changes, []);
    assert.equal(read(withStrokeToken.files, 'tokens.json').tokenGroups.length, 1);
    assert.equal(read(withStrokeToken.files, 'tokens.json').schemaVersion, '3.2.0');

    const withStrokeGroup = step.run(project({
      'tokens.json': {
        schemaVersion: '3.1.0',
        projectId: 'demo',
        tokenGroups: [{ id: 'stroke', name: 'Stroke', description: 'Custom.', styleRefs: [], notes: [], tokens: [] }]
      }
    }));
    assert.deepEqual(withStrokeGroup.changes, []);
  });

  it('appends the stroke group when shape is absent and leaves non-array tokenGroups untouched', () => {
    const noShape = step.run(project({
      'tokens.json': {
        schemaVersion: '3.1.0',
        projectId: 'demo',
        tokenGroups: [{ id: 'color', name: 'Color', description: 'Colors.', styleRefs: [], notes: [], tokens: [] }]
      }
    }));
    assert.deepEqual(read(noShape.files, 'tokens.json').tokenGroups.map((group: { id: string }) => group.id), ['color', 'stroke']);

    const badGroups = step.run(project({
      'tokens.json': { schemaVersion: '3.1.0', projectId: 'demo', tokenGroups: null }
    }));
    assert.deepEqual(badGroups.changes, []);
    assert.equal(read(badGroups.files, 'tokens.json').tokenGroups, null);
  });

  it('keeps files already past 3.1.0 untouched and unstamped', () => {
    const { files, changes, stamped } = step.run(project({
      'tokens.json': { schemaVersion: '3.2.0', projectId: 'demo', tokenGroups: [] }
    }));
    assert.equal(read(files, 'tokens.json').schemaVersion, '3.2.0');
    assert.deepEqual(changes, []);
    assert.ok(!stamped.files.includes('tokens.json'));
  });
});
