import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const DIGEST_ROOTS: readonly string[] = ['src', 'tests', 'fixtures', 'starter', 'package-lock.json'];

export function isDigestInput(file: string): boolean {
  return !file.endsWith('.test.ts') && DIGEST_ROOTS.some(root => file === root || file.startsWith(`${root}/`));
}

export interface DigestInput {
  file: string;
  hash: string;
}

export function hashInputs(root: string, files: readonly string[]): DigestInput[] {
  return [...new Set(files)].filter(isDigestInput).sort().map(file => {
    const full = path.join(root, file);
    return { file, hash: existsSync(full) ? createHash('sha256').update(readFileSync(full)).digest('hex') : 'missing' };
  });
}

export function targetDigest(inputs: readonly DigestInput[], target: string): string {
  const digest = createHash('sha256');
  for (const input of inputs) if (input.file !== target) digest.update(`${input.file}\0${input.hash}\n`);
  return digest.digest('hex');
}
