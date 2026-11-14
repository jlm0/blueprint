import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { missingListReason, sidecarInputDigest, SIDECAR_LIST_FILE } from './sidecar-rules';

export const CERTIFICATION_DIRECTORY = path.join('.blueprint-artifacts', 'certification');

export function sidecarStore(root: string): string {
  return path.join(root, CERTIFICATION_DIRECTORY, 'sidecars');
}

export function frozenCopyPath(store: string, name: string): string {
  return path.join(store, name);
}

export function baselinePath(store: string, name: string): string {
  return path.join(store, `${name}.baseline.json`);
}

function filesUnder(directory: string, prefix = ''): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return filesUnder(path.join(directory, entry.name), relative);
    return entry.isFile() ? [relative] : [];
  });
}

export function sidecarPlanInputs(root: string): { digest: string; skip?: string } {
  const listPath = path.join(root, SIDECAR_LIST_FILE);
  const listText = existsSync(listPath) ? readFileSync(listPath, 'utf8') : undefined;
  const store = sidecarStore(root);
  const frozen = filesUnder(store).map(file => ({ file, digest: createHash('sha256').update(readFileSync(path.join(store, file))).digest('hex') }));
  const digest = sidecarInputDigest(listText, frozen);
  return listText === undefined ? { digest, skip: missingListReason() } : { digest };
}
