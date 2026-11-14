import { once } from 'node:events';
import { createServer } from 'node:http';
import { it } from 'node:test';

it('listens on a server', async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.close();
  await once(server, 'close');
});
