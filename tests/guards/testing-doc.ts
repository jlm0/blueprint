import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const TESTING_DOC = 'TESTING.md';
export const ROOT_COMMANDS: readonly string[] = ['verify', 'e2e', 'certify', 'mutate'];
export const FLAG_SOURCES: readonly string[] = ['src/scripts/certify.ts', 'src/scripts/check-sidecars.ts', 'src/scripts/sidecar-rules.ts', 'src/scripts/mutation-rules.ts'];

export interface TestingDocSetup {
  doc: string;
  scripts: Readonly<Record<string, string>>;
  certifyFlags: readonly string[];
  folders: readonly string[];
  testFolders: readonly string[];
  envReads: readonly string[];
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

function captured(text: string, pattern: RegExp): string[] {
  return unique([...text.matchAll(pattern)].map(match => match[1]));
}

export function quotedFlags(source: string): string[] {
  return captured(source, /['"](--[a-z][a-z0-9-]*)['"]/g);
}

export function envVariableReads(source: string): string[] {
  return captured(source, /\benv\b(?:\.|\[\s*|,\s*)['"]?(BLUEPRINT_[A-Z0-9_]+)/g);
}

export function collectTestingDocFailures({ doc, scripts, certifyFlags, folders, testFolders, envReads }: TestingDocSetup): string[] {
  const namedScripts = captured(doc, /\bnpm run ([a-z][a-z0-9:-]*)/g);
  const namedFlags = captured(doc, /(?<![\w-])(--[a-z][a-z0-9-]*)/g);
  const namedFolders = captured(doc, /\btests\/([a-z0-9-]+)/g);
  const namedVariables = captured(doc, /\b(BLUEPRINT_[A-Z0-9_]+)/g);
  const existing = new Set(folders);
  const flags = new Set(certifyFlags);
  const reads = new Set(envReads);
  return [
    ...namedScripts.filter(name => !(name in scripts)).map(name => (
      `${TESTING_DOC} names "npm run ${name}", and package.json has no script "${name}". Fix: replace "npm run ${name}" in ${TESTING_DOC} with a script that package.json holds, or remove it.`
    )),
    ...ROOT_COMMANDS.filter(name => !namedScripts.includes(name)).map(name => (
      `${TESTING_DOC} does not name the root command "npm run ${name}". Fix: add "npm run ${name}" and what it runs to the "Commands" section of ${TESTING_DOC}.`
    )),
    ...namedFlags.filter(flag => !flags.has(flag)).map(flag => (
      `${TESTING_DOC} names the flag "${flag}", and certify, check:sidecars, and mutate do not read it. Fix: remove "${flag}" from ${TESTING_DOC}, or write a flag that ${FLAG_SOURCES.join(', ')} reads.`
    )),
    ...namedFolders.filter(folder => !existing.has(folder)).map(folder => (
      `${TESTING_DOC} names the folder "tests/${folder}", which does not exist. Fix: remove "tests/${folder}" from ${TESTING_DOC}, or write a folder that exists under tests/.`
    )),
    ...testFolders.filter(folder => !namedFolders.includes(folder)).map(folder => (
      `The folder "tests/${folder}" holds test files, and ${TESTING_DOC} does not name it. Fix: add a row for "tests/${folder}" to the "Suites" table of ${TESTING_DOC}, with what belongs in it, its script, and its time.`
    )),
    ...namedVariables.filter(name => !reads.has(name)).map(name => (
      `${TESTING_DOC} names the variable "${name}", and no file under src/ or tests/ reads it. Fix: remove "${name}" from ${TESTING_DOC}, or write a variable that the code reads from the environment.`
    ))
  ];
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return /\.(ts|tsx|mts|js|mjs)$/.test(entry.name) ? [file] : [];
  });
}

export function readTestingDocSetup(root = '.'): TestingDocSetup {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const testsRoot = path.join(root, 'tests');
  const folders = readdirSync(testsRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  return {
    doc: existsSync(path.join(root, TESTING_DOC)) ? readFileSync(path.join(root, TESTING_DOC), 'utf8') : '',
    scripts,
    certifyFlags: unique(FLAG_SOURCES.flatMap(file => quotedFlags(readFileSync(path.join(root, file), 'utf8')))),
    folders,
    testFolders: folders.filter(folder => readdirSync(path.join(testsRoot, folder)).some(name => name.endsWith('.test.ts'))),
    envReads: unique(['src', 'tests'].flatMap(directory => sourceFiles(path.join(root, directory))).flatMap(file => envVariableReads(readFileSync(file, 'utf8'))))
  };
}
