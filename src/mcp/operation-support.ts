import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const packageRoot = findPackageRoot();

function findPackageRoot(): string {
  let current = path.dirname(fileURLToPath(import.meta.url));
  while (current !== path.dirname(current)) {
    if (existsSync(path.join(current, 'package.json')) && existsSync(path.join(current, 'starter'))) {
      return current;
    }
    current = path.dirname(current);
  }
  return process.cwd();
}

export function normalize(filePath: string): string {
  return filePath.split(path.sep).join(path.posix.sep);
}

export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Blueprint tool call was cancelled. Fix: call the tool again if you still need its result.');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError(signal);
  }
}

export function withAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return operation;
  }
  if (signal.aborted) {
    operation.catch(() => undefined);
    throw abortError(signal);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export async function runInOrder<T>(
  queue: Map<string, Promise<void>>,
  key: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>
): Promise<T> {
  const previous = queue.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const finished = new Promise<void>(resolve => {
    release = resolve;
  });
  const tail = previous.then(() => finished);
  queue.set(key, tail);
  try {
    await withAbort(previous, signal);
    return await run();
  } finally {
    release();
    // An aborted call leaves earlier calls running, so the key stays until the whole tail ends.
    void tail.then(() => {
      if (queue.get(key) === tail) queue.delete(key);
    });
  }
}

export function isStarterBrandPath(starterRoot: string, source: string): boolean {
  const relative = path.relative(starterRoot, source).split(path.sep).join('/');
  return relative === 'brand.json' || relative === 'brand' || relative.startsWith('brand/');
}

export async function rewriteStarterProject(destination: string, projectId: string, name: string): Promise<void> {
  const manifestPath = path.join(destination, 'manifest.json');
  const tokensPath = path.join(destination, 'tokens.json');
  const primitivesPath = path.join(destination, 'primitives.json');
  const componentsPath = path.join(destination, 'components.json');
  const screensPath = path.join(destination, 'screens.json');

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.project.id = projectId;
  manifest.project.name = name;
  manifest.project.sourceRoot = normalize(destination);

  const tokens = JSON.parse(await readFile(tokensPath, 'utf8'));
  tokens.projectId = projectId;

  const primitives = JSON.parse(await readFile(primitivesPath, 'utf8'));
  primitives.projectId = projectId;

  const components = existsSync(componentsPath) ? JSON.parse(await readFile(componentsPath, 'utf8')) : undefined;
  if (components) {
    components.projectId = projectId;
  }

  const screens = JSON.parse(await readFile(screensPath, 'utf8'));
  screens.projectId = projectId;

  const brandPath = path.join(destination, 'brand.json');
  const brand = existsSync(brandPath) ? JSON.parse(await readFile(brandPath, 'utf8')) : undefined;
  if (brand) {
    brand.projectId = projectId;
    brand.name = name;
  }

  const writes = [
    writeJsonFile(manifestPath, manifest),
    writeJsonFile(tokensPath, tokens),
    writeJsonFile(primitivesPath, primitives),
    writeJsonFile(screensPath, screens)
  ];
  if (components) {
    writes.push(writeJsonFile(componentsPath, components));
  }
  if (brand) {
    writes.push(writeJsonFile(brandPath, brand));
  }
  await Promise.all(writes);
}

export async function readProjectTextFiles(projectRoot: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (/\.(json|html|css|md)$/.test(entry.name)) {
        files.set(path.relative(projectRoot, full).split(path.sep).join('/'), await readFile(full, 'utf8'));
      }
    }
  };
  await walk(projectRoot);
  return files;
}

export async function writeOptionalJsonArtifact(value: unknown, out?: string): Promise<void> {
  if (!out) {
    return;
  }
  const resolved = path.resolve(out);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeJsonFile(resolved, value);
}

export async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
