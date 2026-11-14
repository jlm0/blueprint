import { constants } from 'node:os';
import { runMutate, stopActiveRun } from './mutation-run';
import { parseArguments } from './mutation-rules';

const STOP_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

async function main(): Promise<void> {
  const parsed = parseArguments(process.argv.slice(2));
  if ('problem' in parsed) {
    console.error(parsed.problem);
    process.exitCode = 2;
    return;
  }
  for (const signal of STOP_SIGNALS) {
    process.on(signal, () => {
      stopActiveRun(signal);
      process.exit(128 + constants.signals[signal]);
    });
  }
  const outcome = await runMutate({ ...parsed.options, root: process.cwd(), print: line => console.log(line) });
  process.exitCode = outcome.exitCode;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
