export interface TurboTask {
  inputs?: readonly string[];
}

export interface TurboSetup {
  scripts: Readonly<Record<string, string>>;
  tasks: Readonly<Record<string, TurboTask>>;
}

const TELEMETRY_OFF = /(^|\s)TURBO_TELEMETRY_DISABLED=1\s/;
const CALLS_TURBO = /(^|[\s;&|])turbo\s/;

export function turboRunTasks(command: string): string[] {
  const words = command.split(/\s+/);
  const start = words.findIndex((word, index) => word === 'run' && words[index - 1] === 'turbo');
  if (start < 0) return [];
  const rest = words.slice(start + 1);
  const end = rest.findIndex(word => word.startsWith('-') || word === '&&');
  return end < 0 ? rest : rest.slice(0, end);
}

export function collectTurboConfigFailures({ scripts, tasks }: TurboSetup): string[] {
  const verifyTasks = turboRunTasks(scripts.verify ?? '');
  return [
    ...verifyTasks.filter(task => !(task in scripts)).map(task => (
      `verify runs the turbo task "${task}", and package.json has no script "${task}". Fix: add the script "${task}" to package.json, or remove "${task}" from the task list of verify.`
    )),
    ...Object.keys(scripts).filter(name => name.startsWith('test:') && name !== 'test:e2e' && !verifyTasks.includes(name)).map(name => (
      `package.json has the test script "${name}", and verify does not run it. Fix: add "${name}" to the turbo run task list of verify, and declare it in turbo.json.`
    )),
    ...Object.entries(scripts).filter(([, command]) => CALLS_TURBO.test(command) && !TELEMETRY_OFF.test(command)).map(([name]) => (
      `The script "${name}" calls turbo and does not set TURBO_TELEMETRY_DISABLED=1. Fix: start the script with "TURBO_TELEMETRY_DISABLED=1 turbo".`
    )),
    ...Object.entries(tasks).filter(([, task]) => task.inputs !== undefined && !task.inputs.includes('$TURBO_DEFAULT$')).map(([name]) => (
      `The turbo task "${name}" lists inputs without $TURBO_DEFAULT$, so a change to a file that the list does not name replays a stale result. Fix: add "$TURBO_DEFAULT$" as the first input of "${name}" in turbo.json.`
    ))
  ];
}
