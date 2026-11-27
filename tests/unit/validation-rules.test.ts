import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONTRACT_RULES } from '../../src/core/contract-rules';
import { loadProjectFromFs } from '../../src/core/load';
import { isValidationRuleId, VALIDATION_RULE_IDS, VALIDATION_RULES } from '../../src/core/validation-rules';
import { validateProject } from '../../src/prototype/validate-project';
import { withProjectCopy } from '../support/project-copies';

const STARTER = 'starter/design/blueprint';

describe('validation rule catalog', () => {
  it('assigns valid kebab-case identifiers and descriptions to every rule', () => {
    assert.equal(new Set(VALIDATION_RULE_IDS).size, VALIDATION_RULE_IDS.length);
    for (const id of VALIDATION_RULE_IDS) {
      assert.match(id, /^[a-z][a-z0-9-]*$/, `invalid ruleId format: ${id}`);
      assert.ok(isValidationRuleId(id));
      const meta = VALIDATION_RULES[id];
      assert.ok(meta.description.trim().length > 0, `empty description for ${id}`);
    }
    assert.equal(isValidationRuleId('not-a-real-rule'), false);
  });

  it('includes every contract rule id', () => {
    for (const rule of CONTRACT_RULES) {
      assert.ok(isValidationRuleId(rule), `CONTRACT_RULES entry missing from VALIDATION_RULES: ${rule}`);
    }
  });

  it('aligns diagnostics 1:1 with errors and emits expected ruleIds across core and compiler checks', async () => {
    await withProjectCopy(async root => {
      const clean = validateProject(await loadProjectFromFs(root));
      assert.equal(clean.ok, true);
      assert.deepEqual(clean.errors, []);
      assert.deepEqual(clean.diagnostics, []);
    }, STARTER);

    const hostFailure = await withProjectCopy(async root => {
      const bundle = await loadProjectFromFs(root);
      bundle.manifest.prototypeHost.network = 'allow' as unknown as 'deny';
      return validateProject(bundle);
    }, STARTER);
    assert.equal(hostFailure.ok, false);
    assert.deepEqual(hostFailure.diagnostics.map(d => d.message), hostFailure.errors);
    assert.ok(hostFailure.diagnostics.some(d => d.ruleId === 'prototype-host-policy' && d.category === 'contract'));

    const schemaFailure = await withProjectCopy(async root => {
      const bundle = await loadProjectFromFs(root);
      bundle.tokens.schemaVersion = '0.0.1' as typeof bundle.tokens.schemaVersion;
      return validateProject(bundle);
    }, STARTER);
    assert.equal(schemaFailure.ok, false);
    assert.deepEqual(schemaFailure.diagnostics.map(d => d.message), schemaFailure.errors);
    assert.equal(schemaFailure.diagnostics[0]?.ruleId, 'schema-version-outdated');

    const compilerFailure = await withProjectCopy(async root => {
      const bundle = await loadProjectFromFs(root);
      bundle.screens.screens[0].sections = [{
        id: 'status',
        name: 'Status',
        description: 'Status icon.',
        styleRefs: [],
        styleEvidence: [],
        prototypeOnly: false,
        notes: [],
        implementationHints: [],
        implementationTargets: [],
        uses: [{ kind: 'primitive', id: 'icon', reason: 'Status mark.' }]
      }];
      bundle.screens.screens[0].prototype.renderedUses = undefined;
      bundle.prototypeSourceContents['prototype/screens/home.html'] = bundle.prototypeSourceContents['prototype/screens/home.html'].replace(
        '</main>',
        '<section data-blueprint-section="status"><blueprint-use kind="primitive" ref="icon" role="img"><svg viewBox="0 0 1 1"></svg></blueprint-use></section></main>'
      );
      return validateProject(bundle);
    }, STARTER);
    assert.equal(compilerFailure.ok, false);
    assert.deepEqual(compilerFailure.diagnostics.map(d => d.message), compilerFailure.errors);
    assert.ok(compilerFailure.diagnostics.some(d => d.ruleId === 'icon-label' && d.category === 'contract'));
  });
});
