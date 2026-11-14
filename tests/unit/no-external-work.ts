import { createRequire, syncBuiltinESMExports } from 'node:module';
import type * as ChildProcess from 'node:child_process';
import type * as Net from 'node:net';
import type * as WorkerThreads from 'node:worker_threads';

const require = createRequire(import.meta.url);
const childProcess = require('node:child_process') as typeof ChildProcess;
const net = require('node:net') as typeof Net;
const workerThreads = require('node:worker_threads') as typeof WorkerThreads;

const FIX = 'Fix: move this test file to tests/integration, or pass an in-process option where one exists, such as inProcessValidator for the core operations.';
const TYPESCRIPT_LOADER_FRAME = '/node_modules/tsx/';

export class ExternalWorkInUnitTestError extends Error {
  constructor(action: string) {
    super(`A unit test ${action}. The unit suite runs in one process with no worker, child process, or server. ${FIX}`);
    this.name = 'ExternalWorkInUnitTestError';
  }
}

function calledByTypeScriptLoader(): boolean {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = Infinity;
  const stack = new Error().stack ?? '';
  Error.stackTraceLimit = limit;
  return stack.includes(TYPESCRIPT_LOADER_FRAME);
}

function describeTarget(target: unknown): string {
  if (target instanceof URL) return target.href;
  return String(target);
}

const BLOCKED_CHILD_PROCESS_CALLS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const;

for (const name of BLOCKED_CHILD_PROCESS_CALLS) {
  const original = childProcess[name] as (...args: unknown[]) => unknown;
  Object.defineProperty(childProcess, name, {
    configurable: true,
    enumerable: true,
    writable: true,
    value: function blockedChildProcessCall(this: unknown, ...args: unknown[]): unknown {
      if (!calledByTypeScriptLoader()) throw new ExternalWorkInUnitTestError(`called child_process.${name}("${describeTarget(args[0])}")`);
      return original.apply(this, args);
    }
  });
}

const OriginalWorker = workerThreads.Worker;

class BlockedWorker extends OriginalWorker {
  constructor(...args: ConstructorParameters<typeof OriginalWorker>) {
    if (!calledByTypeScriptLoader()) throw new ExternalWorkInUnitTestError(`constructed a worker_threads Worker for "${describeTarget(args[0])}"`);
    super(...args);
  }
}

Object.defineProperty(workerThreads, 'Worker', { configurable: true, enumerable: true, writable: true, value: BlockedWorker });

const originalListen = net.Server.prototype.listen as (...args: unknown[]) => Net.Server;

net.Server.prototype.listen = function blockedListen(this: Net.Server, ...args: unknown[]): Net.Server {
  if (!calledByTypeScriptLoader()) throw new ExternalWorkInUnitTestError('called listen on a net server (node:http and node:https servers are net servers)');
  return originalListen.apply(this, args);
};

syncBuiltinESMExports();
