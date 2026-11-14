export interface TurboTask {
  inputs?: readonly string[];
  outputs?: readonly string[];
  dependsOn?: readonly string[];
  cache?: boolean;
}

export interface TurboSetup {
  scripts: Readonly<Record<string, string>>;
  tasks: Readonly<Record<string, TurboTask>>;
}

const TELEMETRY_OFF = /(^|\s)TURBO_TELEMETRY_DISABLED=1\s/;
const CALLS_TURBO = /(^|[\s;&|])turbo\s/;
const BUILD_OUTPUT = 'dist/**';
const BUILD_READERS: readonly string[] = ['test:integration'];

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
    )),
    ...verifyTasks.filter(task => tasks[task]?.cache === false).map(task => (
      `verify runs the turbo task "${task}", and turbo.json sets "cache": false on it, so verify runs it on each call. Fix: remove "${task}" from the task list of verify, and run it through npm run certify.`
    )),
    ...(tasks.build?.outputs?.includes(BUILD_OUTPUT) ? [] : [
      `The turbo task "build" does not list "${BUILD_OUTPUT}" in its outputs, so a replay does not restore the build. Fix: declare the task "build" in turbo.json with "outputs": ["${BUILD_OUTPUT}"].`
    ]),
    ...BUILD_READERS.filter(name => !(tasks[name]?.dependsOn ?? []).includes('build')).map(name => (
      `The turbo task "${name}" reads dist/ and does not depend on "build", so verify fails on a clone with no build. Fix: add "dependsOn": ["build"] to "${name}" in turbo.json.`
    ))
  ];
}
