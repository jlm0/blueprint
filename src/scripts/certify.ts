import path from 'node:path';
import { GATES } from './certify-gates';
import { certifyCommand, turboHost } from './certify-runner';

const KEEP_GOING = '--keep-going';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter(arg => arg !== KEEP_GOING);
  if (unknown.length > 0) {
    console.error(`certify does not know the arguments ${unknown.join(' ')}. Fix: run npm run certify with no argument, or with -- ${KEEP_GOING}.`);
    process.exitCode = 2;
    return;
  }
  const cwd = process.cwd();
  process.exitCode = await certifyCommand({
    gates: GATES,
    host: turboHost(cwd),
    directory: path.join(cwd, '.blueprint-artifacts', 'certification'),
    cwd,
    keepGoing: args.includes(KEEP_GOING),
    print: line => console.log(line)
  }, line => console.error(line));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
