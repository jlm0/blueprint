import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { screenRoutePath } from '../../src/core/screen-naming';
import type { SavedScreen } from '../../src/core/types';

function screen(id: string, routePath?: string): SavedScreen {
  return {
    id,
    name: 'Home',
    ...(routePath === undefined ? {} : { productionRelationship: { kind: 'existing-route', routePath, notes: [] } })
  } as unknown as SavedScreen;
}

describe('screenRoutePath', () => {
  it('strips trailing slashes and trailing whitespace together while keeping root /', () => {
    assert.equal(screenRoutePath(screen('home', '/a /')), '/a');
    assert.equal(screenRoutePath(screen('home', '/a\t/b/ /')), '/a\t/b');
    assert.equal(screenRoutePath(screen('home', '/')), '/');
    assert.equal(screenRoutePath(screen('home', '/ /')), '/');
    assert.equal(screenRoutePath(screen('home', '   ')), '/home');
    assert.equal(screenRoutePath(screen('home', 'a//b///')), '/a/b');
  });
});
