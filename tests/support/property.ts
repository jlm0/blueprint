import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it, type TestContext } from 'node:test';
import fc from 'fast-check';

export const DEFAULT_PROPERTY_SEED = 20261114;
export const CHEAP_PROPERTY_RUNS = 200;
export const MIGRATE_PROPERTY_RUNS = 50;

function envInteger(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const text = env[name];
  if (text === undefined || text === '') return undefined;
  const value = Number(text);
  assert.ok(Number.isSafeInteger(value) && value >= 0, `${name} is "${text}", which is not a whole number. Fix: set ${name} to a whole number, or unset it.`);
  return value;
}

export interface PropertySettings {
  seed: number;
  numRuns: number;
}

export function propertySettings(defaultRuns: number, env: NodeJS.ProcessEnv = process.env): PropertySettings {
  return {
    seed: envInteger(env, 'BLUEPRINT_PROPERTY_SEED') ?? DEFAULT_PROPERTY_SEED,
    numRuns: envInteger(env, 'BLUEPRINT_PROPERTY_RUNS') ?? defaultRuns
  };
}

/** A property that takes the implementation under test, so that one test runs it on the real code and one on a seeded defect. */
export interface PropertyCase<Impl, Input> {
  name: string;
  arbitrary: fc.Arbitrary<Input>;
  holds: (impl: Impl) => (input: Input) => void;
  real: Impl;
  defect: Impl;
  defectName: string;
  runs?: number;
}

function recording<Input>(property: fc.IRawProperty<[Input]>): { property: fc.IRawProperty<[Input]>; digest: () => string } {
  const hash = createHash('sha256');
  const wrapped: fc.IRawProperty<[Input]> = {
    isAsync: () => property.isAsync(),
    generate: (random, runId) => {
      const value = property.generate(random, runId);
      hash.update(`${fc.stringify(value.value_)}\n`);
      return value;
    },
    shrink: value => property.shrink(value),
    run: value => property.run(value),
    runBeforeEach: () => property.runBeforeEach(),
    runAfterEach: () => property.runAfterEach()
  } as fc.IRawProperty<[Input]>;
  return { property: wrapped, digest: () => hash.digest('hex').slice(0, 12) };
}

function nameHash(name: string): number {
  let hash = 0x811c9dc5;
  for (const character of name) hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193);
  return hash >>> 1;
}

export function checkProperty<Impl, Input>(spec: PropertyCase<Impl, Input>): void {
  const base = propertySettings(spec.runs ?? CHEAP_PROPERTY_RUNS);
  const settings = { ...base, seed: (base.seed + nameHash(spec.name)) % 0x7fffffff };
  const propertyOf = (impl: Impl): fc.IRawProperty<[Input]> => fc.property(spec.arbitrary, spec.holds(impl));

  it(spec.name, (context: TestContext) => {
    const run = recording(propertyOf(spec.real));
    fc.assert(run.property, settings);
    context.diagnostic(`seed ${settings.seed}, ${settings.numRuns} runs, inputs ${run.digest()}`);
  });

  it(`${spec.name}, and fails on the seeded defect: ${spec.defectName}`, () => {
    assert.throws(
      () => fc.assert(propertyOf(spec.defect), { ...settings, endOnFailure: true }),
      `The property passed on the seeded defect "${spec.defectName}", so it cannot fail. Fix: make the property assert the behavior that the defect breaks.`
    );
  });
}
