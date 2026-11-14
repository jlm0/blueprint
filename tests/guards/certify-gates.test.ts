import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { GATES } from '../../src/scripts/certify-gates';
import { collectCertifyGateFailures, type CertifySetup } from './certify-gates';

function readSetup(): CertifySetup {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as Pick<CertifySetup, 'scripts'>;
  const { tasks } = JSON.parse(readFileSync('turbo.json', 'utf8')) as Pick<CertifySetup, 'tasks'>;
  return { scripts, tasks, gates: GATES };
}

function replaced(text: string, from: string, to: string): string {
  assert.ok(text.includes(from), `The must-fail row needs the text "${from}". Fix: update this row to the current script.`);
  return text.replace(from, to);
}

const MUST_FAIL: ReadonlyArray<{ name: string; mutate: (setup: CertifySetup) => CertifySetup; reports: string }> = [
  {
    name: 'a task of verify that is not a gate',
    mutate: setup => ({ ...setup, gates: setup.gates.filter(gate => gate.name !== 'scan:scope') }),
    reports: 'verify runs the task "scan:scope", and certify has no gate "scan:scope".'
  },
  {
    name: 'a new task of verify that is not a gate',
    mutate: setup => ({ ...setup, scripts: { ...setup.scripts, verify: replaced(setup.scripts.verify, ' scan:scope', ' scan:scope test:property') } }),
    reports: 'verify runs the task "test:property", and certify has no gate "test:property".'
  },
  {
    name: 'a script of e2e that is not a gate',
    mutate: setup => ({ ...setup, gates: setup.gates.filter(gate => gate.name !== 'smoke') }),
    reports: 'e2e runs the script "smoke", and certify has no gate "smoke".'
  },
  {
    name: 'a new script of e2e that is not a gate',
    mutate: setup => ({ ...setup, scripts: { ...setup.scripts, e2e: `${setup.scripts.e2e} && npm run test:visual` } }),
    reports: 'e2e runs the script "test:visual", and certify has no gate "test:visual".'
  },
  {
    name: 'a gate with no script',
    mutate: setup => ({ ...setup, gates: [...setup.gates, { name: 'test:sidecars', mode: 'cached', tests: true }] }),
    reports: 'certify has the gate "test:sidecars", and package.json has no script "test:sidecars".'
  },
  {
    name: 'a gate that turbo.json does not declare',
    mutate: setup => ({ ...setup, tasks: Object.fromEntries(Object.entries(setup.tasks).filter(([name]) => name !== 'smoke')) }),
    reports: 'certify has the gate "smoke", and turbo.json does not declare it'
  }
];

describe('the gates of certify', () => {
  const setup = readSetup();

  it('hold each task of verify and each script of e2e, and each gate has a script and a turbo task', () => {
    assert.deepEqual(collectCertifyGateFailures(setup), [], 'Fix: change GATES in src/scripts/certify-gates.ts, package.json, or turbo.json so that each listed rule holds.');
  });

  for (const { name, mutate, reports } of MUST_FAIL) {
    it(`reports ${name}`, () => {
      const failures = collectCertifyGateFailures(mutate(setup));
      assert.ok(
        failures.some(failure => failure.includes(reports) && /Fix: [^\n]+\.$/.test(failure)),
        `Expected a failure with "${reports}" that ends with a Fix: sentence. Received:\n${failures.join('\n')}\nFix: restore this rule in tests/guards/certify-gates.ts.`
      );
    });
  }
});
