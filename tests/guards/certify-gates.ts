import type { Gate } from '../../src/scripts/certify-gates';
import { turboRunTasks, type TurboSetup } from './turbo-config';

export interface CertifySetup extends TurboSetup {
  gates: readonly Gate[];
}

const GATE_LIST = 'GATES in src/scripts/certify-gates.ts';

function npmRunScripts(command: string): string[] {
  return [...command.matchAll(/\bnpm run ([a-z][a-z0-9:-]*)/g)].map(match => match[1]);
}

export function collectCertifyGateFailures({ scripts, tasks, gates }: CertifySetup): string[] {
  const names = new Set(gates.map(gate => gate.name));
  const verifyTasks = turboRunTasks(scripts.verify ?? '');
  const e2eScripts = npmRunScripts(scripts.e2e ?? '');
  const runElsewhere = (name: string): boolean => verifyTasks.includes(name) || e2eScripts.includes(name);
  return [
    ...gates.filter(gate => gate.certifyOnly !== true && !runElsewhere(gate.name)).map(gate => (
      `certify has the gate "${gate.name}", and neither verify nor e2e runs it. Fix: add "${gate.name}" to the turbo run task list of verify or to e2e, or mark the gate with "certifyOnly: true" in ${GATE_LIST}.`
    )),
    ...gates.filter(gate => gate.certifyOnly === true && runElsewhere(gate.name)).map(gate => (
      `The gate "${gate.name}" is marked certifyOnly, and verify or e2e runs it. Fix: remove "${gate.name}" from verify and e2e, or remove "certifyOnly: true" from the gate in ${GATE_LIST}.`
    )),
    ...gates.filter(gate => gate.certifyOnly === true && gate.name in tasks && tasks[gate.name].cache !== false).map(gate => (
      `The gate "${gate.name}" is marked certifyOnly, and turbo.json can replay it from the cache. Fix: set "cache": false on the task "${gate.name}" in turbo.json.`
    )),
    ...verifyTasks.filter(task => !names.has(task)).map(task => (
      `verify runs the task "${task}", and certify has no gate "${task}". Fix: add an entry "${task}" to ${GATE_LIST}.`
    )),
    ...e2eScripts.filter(script => !names.has(script)).map(script => (
      `e2e runs the script "${script}", and certify has no gate "${script}". Fix: add an entry "${script}" to ${GATE_LIST}.`
    )),
    ...gates.filter(gate => !(gate.name in scripts)).map(gate => (
      `certify has the gate "${gate.name}", and package.json has no script "${gate.name}". Fix: add the script "${gate.name}" to package.json, or remove the gate from ${GATE_LIST}.`
    )),
    ...gates.filter(gate => !(gate.name in tasks)).map(gate => (
      `certify has the gate "${gate.name}", and turbo.json does not declare it, so the gate has no input hash. Fix: declare the task "${gate.name}" in turbo.json.`
    ))
  ];
}
