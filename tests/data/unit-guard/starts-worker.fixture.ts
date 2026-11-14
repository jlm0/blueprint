import { once } from 'node:events';
import { it } from 'node:test';
import { Worker } from 'node:worker_threads';

it('starts a worker thread', async () => {
  const worker = new Worker('process.exit(0)', { eval: true });
  await once(worker, 'exit');
});
