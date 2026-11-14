import { closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { formatLock, parseLock, type LockHolder } from './certify-rules';
import { lockRefusal } from './mutation-rules';

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function readIfPresent(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

export function takeMutateLock(lockPath: string, holder: LockHolder, file: string): () => void {
  let descriptor: number;
  try {
    descriptor = openSync(lockPath, 'wx');
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    const current = parseLock(readIfPresent(lockPath) ?? '');
    throw new Error(lockRefusal(file, current, current !== undefined && processExists(current.pid)));
  }
  const content = formatLock(holder);
  try {
    writeSync(descriptor, content);
  } finally {
    closeSync(descriptor);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (readIfPresent(lockPath) === content) rmSync(lockPath, { force: true });
  };
}
