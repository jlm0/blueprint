import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateBlueprint } from '../../src/mcp/operations';
import { validateOutputSchema } from '../../src/mcp/schemas';

const starterRoot = 'starter/design/blueprint';

describe('foundation hygiene MCP validation integration', () => {
  it('returns non-blocking hygiene advisories from validate in baseline and readiness modes', async () => {
    const baseline = validateOutputSchema.parse(await validateBlueprint({ project: starterRoot, mode: 'baseline' }));
    assert.equal(baseline.ok, true);
    assert.ok(baseline.hygiene.length > 0);
    assert.ok(baseline.hygiene.some(item => item.rule === 'unused-token' || item.rule === 'single-use-token'));

    const readiness = validateOutputSchema.parse(await validateBlueprint({ project: starterRoot, mode: 'readiness' }));
    assert.ok(readiness.hygiene.length > 0);
  });
});
