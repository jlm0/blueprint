import { checkSidecars } from './sidecar-check';
import { ACCEPT_SIDECARS, CHECK_SIDECARS_COMMAND } from './sidecar-rules';
import { sidecarStore } from './sidecar-store';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter(arg => arg !== ACCEPT_SIDECARS);
  if (unknown.length > 0) {
    console.error(`check:sidecars does not know the arguments ${unknown.join(' ')}. Fix: run ${CHECK_SIDECARS_COMMAND} with no argument, or with -- ${ACCEPT_SIDECARS}.`);
    process.exitCode = 2;
    return;
  }
  const root = process.cwd();
  const { decision } = await checkSidecars({ root, store: sidecarStore(root), accept: args.includes(ACCEPT_SIDECARS), print: line => console.log(line) });
  if (decision.status === 'skipped') console.log(`skipped: ${decision.reason}`);
  if (decision.status === 'fail') {
    for (const problem of decision.problems) console.log(`- ${problem}`);
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
