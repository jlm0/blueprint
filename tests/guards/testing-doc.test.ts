import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { collectTestingDocFailures, envVariableReads, quotedFlags, readTestingDocSetup, TESTING_DOC, type TestingDocSetup } from './testing-doc';

function replaced(text: string, from: string, to: string): string {
  assert.ok(text.includes(from), `The must-fail row needs the text "${from}". Fix: update this row to the current ${TESTING_DOC}.`);
  return text.split(from).join(to);
}

const MUST_FAIL: ReadonlyArray<{ name: string; mutate: (setup: TestingDocSetup) => TestingDocSetup; reports: string }> = [
  {
    name: 'a script that package.json does not hold',
    mutate: setup => ({ ...setup, doc: `${setup.doc}\nRun \`npm run test:fuzz\` to explore.\n` }),
    reports: `${TESTING_DOC} names "npm run test:fuzz", and package.json has no script "test:fuzz".`
  },
  {
    name: 'a root command that the file does not name',
    mutate: setup => ({ ...setup, doc: replaced(setup.doc, 'npm run e2e', 'the e2e command') }),
    reports: `${TESTING_DOC} does not name the root command "npm run e2e".`
  },
  {
    name: 'a certify flag that the code does not read',
    mutate: setup => ({ ...setup, doc: `${setup.doc}\nAdd \`-- --skip-e2e\` to skip the browser tests.\n` }),
    reports: `${TESTING_DOC} names the flag "--skip-e2e", and certify, check:sidecars, and mutate do not read it.`
  },
  {
    name: 'a test folder that does not exist',
    mutate: setup => ({ ...setup, doc: `${setup.doc}\nPut fuzz tests in \`tests/fuzz\`.\n` }),
    reports: `${TESTING_DOC} names the folder "tests/fuzz", which does not exist.`
  },
  {
    name: 'a folder with test files that the file does not name',
    mutate: setup => ({ ...setup, folders: [...setup.folders, 'visual'], testFolders: [...setup.testFolders, 'visual'] }),
    reports: 'The folder "tests/visual" holds test files, and TESTING.md does not name it.'
  },
  {
    name: 'a BLUEPRINT variable that no code reads',
    mutate: setup => ({ ...setup, doc: replaced(setup.doc, 'BLUEPRINT_PROPERTY_RUNS', 'BLUEPRINT_PROPERTY_COUNT') }),
    reports: `${TESTING_DOC} names the variable "BLUEPRINT_PROPERTY_COUNT", and no file under src/ or tests/ reads it.`
  }
];

describe(`the ${TESTING_DOC} guard`, () => {
  it('passes on the current file', () => {
    assert.deepEqual(collectTestingDocFailures(readTestingDocSetup()), []);
  });

  it('finds the file in git', () => {
    const result = spawnSync('git', ['ls-files', '--error-unmatch', TESTING_DOC], { encoding: 'utf8' });
    assert.equal(result.status, 0, `git does not track ${TESTING_DOC}. Fix: run git add ${TESTING_DOC}, and commit it.`);
  });

  it('reads the flags and the environment variables that the code reads', () => {
    const setup = readTestingDocSetup();
    assert.deepEqual([...setup.certifyFlags].sort(), ['--accept-sidecars', '--accepted', '--all', '--concurrency', '--keep-going', '--since']);
    assert.ok(setup.envReads.includes('BLUEPRINT_PROPERTY_SEED'), 'Fix: make envVariableReads find the read of BLUEPRINT_PROPERTY_SEED in tests/support/property.ts.');
    assert.deepEqual(quotedFlags(`const A = '--keep-going'; const B = "--force";`), ['--keep-going', '--force']);
    assert.deepEqual(envVariableReads(`process.env.BLUEPRINT_A; env['BLUEPRINT_B']; read(env, 'BLUEPRINT_C'); const BLUEPRINT_D = 1;`), ['BLUEPRINT_A', 'BLUEPRINT_B', 'BLUEPRINT_C']);
  });

  for (const { name, mutate, reports } of MUST_FAIL) {
    it(`fails on ${name}`, () => {
      const failures = collectTestingDocFailures(mutate(readTestingDocSetup()));
      assert.equal(failures.length, 1, `The guard reported ${failures.length} failures: ${failures.join(' | ')}`);
      assert.ok(failures[0].startsWith(reports), failures[0]);
      assert.match(failures[0], /\. Fix: \S.*\.$/);
    });
  }
});
