import assert from 'node:assert/strict';
import { describe } from 'node:test';
import fc from 'fast-check';
import { migrateProjectFiles, type MigrationInput, type MigrationOutput } from '../../src/core/migrate';
import { MIGRATIONS } from '../../src/core/migrations';
import { stampSchemaVersions, type MigrationStep, type MigrationStepResult } from '../../src/core/migrations/step';
import { serializeJson } from '../../src/core/raw-json';
import { VERSIONED_FILES } from '../../src/core/schema-version';
import { EXTRA_KEY_PREFIX, extraFields, fixtureInput, objectsWithExtras, readTextFiles, STARTER, withExtraFields } from '../support/migration-arbitraries';
import { checkProperty, MIGRATE_PROPERTY_RUNS } from '../support/property';

type Files = ReadonlyMap<string, string>;

function stepFolder(step: MigrationStep): string {
  return `${step.from}-to-${step.to}`;
}

const STEP_INPUTS = new Map(MIGRATIONS.map(step => [stepFolder(step), fixtureInput(stepFolder(step))]));
const STARTER_FILES = readTextFiles(STARTER);

function entries(files: Files): Array<[string, string]> {
  return [...files].sort(([left], [right]) => left.localeCompare(right));
}

function wrapStep(step: MigrationStep, run: (files: Files) => MigrationStepResult): MigrationStep {
  return { from: step.from, to: step.to, run };
}

function withLineBreakOnEachJsonFile(step: MigrationStep): MigrationStep {
  return wrapStep(step, files => {
    const result = step.run(files);
    for (const [file, text] of result.files) if (file.endsWith('.json')) result.files.set(file, `${text}\n`);
    return result;
  });
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, sortedKeys(child)]));
}

function withSortedKeys(step: MigrationStep): MigrationStep {
  return wrapStep(step, files => {
    const result = step.run(files);
    for (const [file, text] of result.files) if (file.endsWith('.json')) result.files.set(file, serializeJson(sortedKeys(JSON.parse(text))));
    return result;
  });
}

function writingIntoItsInput(step: MigrationStep): MigrationStep {
  return wrapStep(step, files => {
    const result = step.run(files);
    for (const [file, text] of result.files) (files as Map<string, string>).set(file, text);
    return result;
  });
}

function countingRuns(step: MigrationStep): MigrationStep {
  let runs = 0;
  return wrapStep(step, files => {
    const result = step.run(files);
    runs += 1;
    return { ...result, changes: [...result.changes, `run ${runs}`] };
  });
}

interface FoundKey {
  value: unknown;
  keys: string[];
}

function extraKeys(files: Files): Map<string, FoundKey> {
  const found = new Map<string, FoundKey>();
  for (const [file, text] of files) {
    if (!file.endsWith('.json')) continue;
    for (const { record } of objectsWithExtras(text)) {
      for (const [key, value] of Object.entries(record)) if (key.startsWith(EXTRA_KEY_PREFIX)) found.set(`${file}:${key}`, { value, keys: Object.keys(record) });
    }
  }
  return found;
}

function stepInput(step: MigrationStep): fc.Arbitrary<Map<string, string>> {
  const input = STEP_INPUTS.get(stepFolder(step))!;
  return extraFields.map(extras => withExtraFields(input, extras));
}

describe('migration properties', () => {
  for (const step of MIGRATIONS) {
    const label = `step ${step.from} to ${step.to}`;

    checkProperty({
      name: `${label} gives the same files when it runs again on its output`,
      arbitrary: stepInput(step),
      holds: (run: MigrationStep) => files => {
        const once = run.run(files).files;
        assert.deepEqual(entries(run.run(once).files), entries(once));
      },
      real: step,
      defect: withLineBreakOnEachJsonFile(step),
      defectName: 'a step that adds a line break to each JSON file',
      runs: MIGRATE_PROPERTY_RUNS
    });

    checkProperty({
      name: `${label} keeps each unknown field with its value, and keeps the unknown fields of a record in their order`,
      arbitrary: stepInput(step),
      holds: (run: MigrationStep) => files => {
        const after = extraKeys(run.run(files).files);
        for (const [where, before] of extraKeys(files)) {
          const kept = after.get(where);
          assert.ok(kept, `${where} is gone`);
          assert.deepEqual(kept.value, before.value, `${where} has another value`);
          const unknown = (keys: readonly string[]): string[] => keys.filter(key => key.startsWith(EXTRA_KEY_PREFIX));
          assert.deepEqual(unknown(kept.keys), unknown(before.keys), `the unknown fields next to ${where} are in another order`);
        }
      },
      real: step,
      defect: withSortedKeys(step),
      defectName: 'a step that writes the fields of each JSON file in sorted order',
      runs: MIGRATE_PROPERTY_RUNS
    });

    checkProperty({
      name: `${label} does not change the file set that it gets`,
      arbitrary: stepInput(step),
      holds: (run: MigrationStep) => files => {
        const before = entries(files);
        run.run(files);
        assert.deepEqual(entries(files), before);
      },
      real: step,
      defect: writingIntoItsInput(step),
      defectName: 'a step that writes its output into the map that it gets',
      runs: MIGRATE_PROPERTY_RUNS
    });

    checkProperty({
      name: `${label} gives the same output for the same input`,
      arbitrary: stepInput(step),
      holds: (run: MigrationStep) => files => {
        const first = run.run(new Map(files));
        const second = run.run(new Map(files));
        assert.deepEqual(entries(second.files), entries(first.files));
        assert.deepEqual(second.changes, first.changes);
        assert.deepEqual(second.stamped, first.stamped);
      },
      real: step,
      defect: countingRuns(step),
      defectName: 'a step that numbers each run in its changes',
      runs: MIGRATE_PROPERTY_RUNS
    });
  }

  const VERSIONS = ['1.0.0', '2.0.0', '3.0.0', '3.1.0', '3.2.0', '9.9.9'];
  const RECORD_FILES = ['explorations/a.json', 'explorations/b-c.json', 'history/home.json'];
  const versionedFile = fc.record({ version: fc.option(fc.constantFrom(...VERSIONS), { nil: undefined }), body: fc.dictionary(fc.stringMatching(/^[a-z]{1,5}$/), fc.jsonValue({ maxDepth: 1 }), { maxKeys: 3 }) });

  checkProperty({
    name: 'stamping schema versions leaves each file on another version as written',
    arbitrary: fc.record({
      from: fc.constantFrom(...VERSIONS.slice(0, 4)),
      files: fc.dictionary(fc.constantFrom(...VERSIONED_FILES, ...RECORD_FILES), versionedFile)
    }),
    holds: (stamp: typeof stampSchemaVersions) => ({ from, files }) => {
      const input = new Map(Object.entries(files).map(([file, { version, body }]) => [file, JSON.stringify(version === undefined ? body : { ...body, schemaVersion: version })]));
      const stamped = new Map(input);
      stamp(stamped, from, 'next');
      for (const [file, { version }] of Object.entries(files)) {
        if (version !== undefined && version !== from) assert.equal(stamped.get(file), input.get(file), `${file} on ${version} changed`);
      }
    },
    real: stampSchemaVersions,
    defect: (files, from, to) => {
      const stamped = stampSchemaVersions(files, from, to);
      for (const [file, text] of files) files.set(file, serializeJson(JSON.parse(text)));
      return stamped;
    },
    defectName: 'a stamp that writes each file again'
  });

  const FULL_INPUTS = [...STEP_INPUTS.values()];

  checkProperty({
    name: 'a second migrate on the written files reports upToDate with no change',
    arbitrary: fc.record({ fixture: fc.nat({ max: FULL_INPUTS.length - 1 }), extras: extraFields }),
    holds: (migrate: (input: MigrationInput) => MigrationOutput) => ({ fixture, extras }) => {
      const files = withExtraFields(FULL_INPUTS[fixture], extras);
      const first = migrate({ files, starterFiles: STARTER_FILES });
      const written = new Map([...files, ...first.writes]);
      const second = migrate({ files: written, starterFiles: STARTER_FILES });
      assert.deepEqual({ upToDate: second.upToDate, writes: [...second.writes.keys()], changes: second.changes }, { upToDate: true, writes: [], changes: [] });
    },
    real: migrateProjectFiles,
    defect: input => {
      const output = migrateProjectFiles(input);
      const agents = `${input.files.get('AGENTS.md') ?? ''}\n`;
      return { ...output, upToDate: false, writes: new Map([...output.writes, ['AGENTS.md', agents]]), changes: [...output.changes, 'AGENTS.md: added a line break.'] };
    },
    defectName: 'a migrate that adds a line break to AGENTS.md on each run',
    runs: MIGRATE_PROPERTY_RUNS
  });
});
