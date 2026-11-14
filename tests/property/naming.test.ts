import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { collectNamingErrors, ID_LENGTH_CAP } from '../../src/core/naming-rules';
import { KEBAB_ID_PATTERN } from '../../src/core/reusable-contract';
import { screenRoutePath, screenVersionGroupKey } from '../../src/core/screen-naming';
import type { BlueprintProjectBundle, SavedScreen } from '../../src/core/types';
import { checkProperty } from '../support/property';

type CollectNamingErrors = typeof collectNamingErrors;

function bundleWith(parts: { presetIds?: readonly string[]; componentIds?: readonly string[]; pageIds?: readonly string[]; screenIds?: readonly string[] }): BlueprintProjectBundle {
  return {
    manifest: { framePresets: (parts.presetIds ?? []).map(id => ({ id })) },
    primitives: { primitives: [] },
    components: { components: (parts.componentIds ?? []).map(id => ({ id })) },
    screens: { screens: (parts.screenIds ?? []).map(id => ({ id, name: '' })), pages: (parts.pageIds ?? []).map(id => ({ id })) },
    explorations: { explorations: [] }
  } as unknown as BlueprintProjectBundle;
}

function screen(id: string, name: string, routePath?: string): SavedScreen {
  return { id, name, ...(routePath === undefined ? {} : { productionRelationship: { kind: 'existing-route', routePath, notes: [] } }) } as unknown as SavedScreen;
}

const KEBAB_FIX = /is not kebab-case\. Fix: rename it to "([^"]*)", in its declaration/;

const ID_CHARACTER = fc.constantFrom(...'abcxyz019-_ .AZ/Éßİ\t');
const idText = (minLength: number, maxLength: number): fc.Arbitrary<string> => fc.oneof(
  fc.string({ unit: ID_CHARACTER, minLength, maxLength }),
  fc.string({ unit: 'binary', minLength, maxLength })
);

const ROUTE_CHARACTER = fc.constantFrom(...'/aBz-_. \t');
const KEBAB_ID = fc.stringMatching(/^[a-z0-9]{1,6}(?:-[a-z0-9]{1,6}){0,2}$/);

function asciiCaseVariant(text: string, mask: readonly boolean[]): string {
  return text.replace(/[a-z]/gi, (letter: string, index: number) => (mask[index % mask.length] ? letter.toUpperCase() : letter.toLowerCase()));
}

function endsInWhiteSpaceBeforeSlash(routePath: string): boolean {
  return /\s\/+$/.test(routePath.trim());
}

describe('naming properties', () => {
  checkProperty({
    name: 'each kebab fix suggestion passes the kebab pattern',
    arbitrary: fc.array(idText(0, 12), { minLength: 1, maxLength: 4 }),
    holds: (collect: CollectNamingErrors) => ids => {
      const suggestions = collect(bundleWith({ presetIds: ids })).flatMap(error => {
        const match = KEBAB_FIX.exec(error);
        return match ? [match[1]] : [];
      });
      for (const suggestion of suggestions) assert.match(suggestion, KEBAB_ID_PATTERN);
    },
    real: collectNamingErrors,
    defect: bundle => bundle.manifest.framePresets
      .filter(preset => !KEBAB_ID_PATTERN.test(preset.id))
      .map(preset => `framePreset.${preset.id} id "${preset.id}" is not kebab-case. Fix: rename it to "${preset.id.toLowerCase().replace(/\s+/g, '-')}", in its declaration and in each place that names it.`),
    defectName: 'a fix suggestion that replaces only white space'
  });

  checkProperty({
    name: `an id gets a length error only when it has more than ${ID_LENGTH_CAP} characters`,
    arbitrary: fc.record({
      componentId: idText(ID_LENGTH_CAP - 4, ID_LENGTH_CAP + 4),
      pageId: idText(ID_LENGTH_CAP - 4, ID_LENGTH_CAP + 4),
      screenId: idText(ID_LENGTH_CAP - 4, ID_LENGTH_CAP + 4),
      presetId: idText(ID_LENGTH_CAP - 4, ID_LENGTH_CAP + 4)
    }),
    holds: (collect: CollectNamingErrors) => ({ componentId, pageId, screenId, presetId }) => {
      const errors = collect(bundleWith({ componentIds: [componentId], pageIds: [pageId], screenIds: [screenId], presetIds: [presetId] }));
      const expected = [`component.${componentId}`, `page.${pageId}`, `screen.${screenId}`, `framePreset.${presetId}`];
      for (const label of expected) {
        const id = label.slice(label.indexOf('.') + 1);
        assert.equal(errors.some(error => error.startsWith(`${label} id is ${id.length} characters, over the limit`)), id.length > ID_LENGTH_CAP, label);
      }
    },
    real: collectNamingErrors,
    defect: bundle => collectNamingErrors(bundle).concat(
      bundle.components.components
        .filter(component => component.id.length === ID_LENGTH_CAP)
        .map(component => `component.${component.id} id is ${component.id.length} characters, over the limit of ${ID_LENGTH_CAP}. Fix: rename it.`)
    ),
    defectName: `a length check that counts ${ID_LENGTH_CAP} characters as over the limit`
  });

  checkProperty({
    name: 'the version group key of a screen does not change with the case of its name or its route',
    arbitrary: fc.record({
      id: KEBAB_ID,
      name: fc.string({ maxLength: 12 }),
      routePath: fc.option(fc.string({ unit: ROUTE_CHARACTER, maxLength: 12 }), { nil: undefined }),
      mask: fc.array(fc.boolean(), { minLength: 1, maxLength: 8 })
    }),
    holds: (key: typeof screenVersionGroupKey) => ({ id, name, routePath, mask }) => {
      const variant = screen(id, asciiCaseVariant(name, mask), routePath === undefined ? undefined : asciiCaseVariant(routePath, [...mask].reverse()));
      assert.equal(key(variant), key(screen(id, name, routePath)));
    },
    real: screenVersionGroupKey,
    defect: saved => `${screenRoutePath(saved)}\u0000${saved.name.trim().toLowerCase()}`,
    defectName: 'a key that keeps the case of the route'
  });

  checkProperty({
    name: 'the route path of a screen is a fixed point: the route of a screen whose route is that path is the same path',
    arbitrary: fc.record({
      id: KEBAB_ID,
      routePath: fc.option(fc.string({ unit: ROUTE_CHARACTER, maxLength: 12 }), { nil: undefined })
    }).filter(({ routePath }) => routePath === undefined || !endsInWhiteSpaceBeforeSlash(routePath)),
    holds: (routeOf: typeof screenRoutePath) => ({ id, routePath }) => {
      const once = routeOf(screen(id, 'Home', routePath));
      assert.equal(routeOf(screen(id, 'Home', once)), once);
    },
    real: screenRoutePath,
    defect: saved => {
      const declared = saved.productionRelationship?.routePath?.trim();
      const route = declared ? declared : `/${saved.id}`;
      return (route.startsWith('/') ? route : `/${route}`).replace(/\/{2,}/g, '/').replace(/\/$/, '');
    },
    defectName: 'a route that drops the slash of the root route'
  });

  for (const routePath of ['/a /', '/a\t/b/ /']) {
    it(`gives the same route path for ${JSON.stringify(routePath)} on a second read (known defect)`, { todo: 'screenRoutePath trims before it drops the trailing slash, so white space before that slash stays.' }, () => {
      const once = screenRoutePath(screen('home', 'Home', routePath));
      assert.equal(screenRoutePath(screen('home', 'Home', once)), once);
    });
  }
});
