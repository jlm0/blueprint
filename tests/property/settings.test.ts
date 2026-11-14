import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { DEFAULT_PROPERTY_SEED, propertySettings } from '../support/property';

describe('the settings of the property suite', () => {
  it('use the fixed seed and the default run count when no env variable is set', () => {
    assert.deepEqual(propertySettings(200, {}), { seed: DEFAULT_PROPERTY_SEED, numRuns: 200 });
  });

  it('take the seed and the run count of an exploration run from the env variables', () => {
    const env = { BLUEPRINT_PROPERTY_SEED: '7', BLUEPRINT_PROPERTY_RUNS: '1000' };
    assert.deepEqual(propertySettings(200, env), { seed: 7, numRuns: 1000 });
  });

  it('refuse a run count that is not a whole number', () => {
    assert.throws(() => propertySettings(200, { BLUEPRINT_PROPERTY_RUNS: 'many' }), /Fix: set BLUEPRINT_PROPERTY_RUNS to a whole number, or unset it\./);
  });

  it('generate the same inputs on each run, because the cache replays a pass by hash', () => {
    const settings = propertySettings(50, {});
    const arbitrary = fc.tuple(fc.string(), fc.integer(), fc.array(fc.boolean()));
    assert.deepEqual(fc.sample(arbitrary, settings), fc.sample(arbitrary, settings));
  });
});
