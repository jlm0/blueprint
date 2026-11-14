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
  return [
    ...turboRunTasks(scripts.verify ?? '').filter(task => !names.has(task)).map(task => (
      `verify runs the task "${task}", and certify has no gate "${task}". Fix: add an entry "${task}" to ${GATE_LIST}.`
    )),
    ...npmRunScripts(scripts.e2e ?? '').filter(script => !names.has(script)).map(script => (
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
