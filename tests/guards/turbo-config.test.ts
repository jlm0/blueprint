import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { collectTurboConfigFailures, turboRunTasks, type TurboSetup } from './turbo-config';

function readSetup(): TurboSetup {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  const { tasks } = JSON.parse(readFileSync('turbo.json', 'utf8')) as Pick<TurboSetup, 'tasks'>;
  return { scripts, tasks };
}

function replaced(text: string, from: string, to: string): string {
  assert.ok(text.includes(from), `The must-fail row needs the text "${from}". Fix: update this row to the current script.`);
  return text.replace(from, to);
}

const MUST_FAIL: ReadonlyArray<{ name: string; mutate: (setup: TurboSetup) => TurboSetup; reports: string }> = [
  {
    name: 'a task of verify that has no script',
    mutate: ({ scripts, tasks }) => ({ scripts: { ...scripts, verify: replaced(scripts.verify, ' scan:scope', ' scan:scopes') }, tasks }),
    reports: 'verify runs the turbo task "scan:scopes", and package.json has no script "scan:scopes".'
  },
  {
    name: 'a test script that verify does not run',
    mutate: ({ scripts, tasks }) => ({ scripts: { ...scripts, verify: replaced(scripts.verify, ' test:integration', '') }, tasks }),
    reports: 'package.json has the test script "test:integration", and verify does not run it.'
  },
  {
    name: 'a new test script that verify does not run',
    mutate: ({ scripts, tasks }) => ({ scripts: { ...scripts, 'test:fuzz': 'node --test tests/fuzz/*.test.ts' }, tasks }),
    reports: 'package.json has the test script "test:fuzz", and verify does not run it.'
  },
  {
    name: 'a task of verify with no cache',
    mutate: ({ scripts, tasks }) => ({ scripts: { ...scripts, verify: replaced(scripts.verify, ' scan:scope', ' scan:scope check:sidecars') }, tasks }),
    reports: 'verify runs the turbo task "check:sidecars", and turbo.json sets "cache": false on it'
  },
  {
    name: 'a script that calls turbo with telemetry on',
    mutate: ({ scripts, tasks }) => ({ scripts: { ...scripts, verify: replaced(scripts.verify, 'TURBO_TELEMETRY_DISABLED=1 ', '') }, tasks }),
    reports: 'The script "verify" calls turbo and does not set TURBO_TELEMETRY_DISABLED=1.'
  },
  {
    name: 'a task that lists inputs without $TURBO_DEFAULT$',
    mutate: ({ scripts, tasks }) => ({ scripts, tasks: { ...tasks, 'test:unit': { inputs: ['src/**', 'tests/unit/**'] } } }),
    reports: 'The turbo task "test:unit" lists inputs without $TURBO_DEFAULT$'
  },
  {
    name: 'a build task with no dist output',
    mutate: ({ scripts, tasks }) => ({ scripts, tasks: { ...tasks, build: { ...tasks.build, outputs: [] } } }),
    reports: 'The turbo task "build" does not list "dist/**" in its outputs'
  },
  {
    name: 'no build task',
    mutate: ({ scripts, tasks }) => ({ scripts, tasks: Object.fromEntries(Object.entries(tasks).filter(([name]) => name !== 'build')) }),
    reports: 'The turbo task "build" does not list "dist/**" in its outputs'
  },
  {
    name: 'an integration task that does not depend on the build',
    mutate: ({ scripts, tasks }) => ({ scripts, tasks: { ...tasks, 'test:integration': { ...tasks['test:integration'], dependsOn: [] } } }),
    reports: 'The turbo task "test:integration" reads dist/ and does not depend on "build"'
  }
];

describe('the turbo setup of verify', () => {
  const setup = readSetup();

  it('runs each test suite except e2e, keeps telemetry off, and keeps the default inputs of each task', () => {
    assert.deepEqual(collectTurboConfigFailures(setup), [], 'Fix: change package.json or turbo.json so that each listed rule holds.');
  });

  it('declares check:sidecars with no cache, and verify does not run it', () => {
    assert.equal(setup.tasks['check:sidecars']?.cache, false, 'Fix: declare the task "check:sidecars" in turbo.json with "cache": false.');
    assert.ok(!turboRunTasks(setup.scripts.verify).includes('check:sidecars'), 'Fix: remove check:sidecars from the task list of verify.');
  });

  it('accepts a task with no inputs list', () => {
    const tasks = { ...setup.tasks, lint: {} };
    assert.deepEqual(collectTurboConfigFailures({ ...setup, tasks }), [], 'A task with no inputs list takes the default inputs. Fix: accept a task with no inputs key in collectTurboConfigFailures.');
  });

  for (const { name, mutate, reports } of MUST_FAIL) {
    it(`reports ${name}`, () => {
      const failures = collectTurboConfigFailures(mutate(setup));
      assert.ok(
        failures.some(failure => failure.includes(reports) && /Fix: [^\n]+\.$/.test(failure)),
        `Expected a failure with "${reports}" that ends with a Fix: sentence. Received:\n${failures.join('\n')}\nFix: restore this rule in tests/guards/turbo-config.ts.`
      );
    });
  }
});
