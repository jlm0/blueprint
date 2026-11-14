import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';

export const MIGRATION_FIXTURES = 'tests/data/migrations';
export const STARTER = 'starter/design/blueprint';

export function readTextFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(json|html|css|md)$/.test(entry.name)) files.set(path.relative(root, full).split(path.sep).join('/'), readFileSync(full, 'utf8'));
    }
  };
  walk(root);
  return files;
}

export function fixtureInput(step: string): ReadonlyMap<string, string> {
  return readTextFiles(path.join(MIGRATION_FIXTURES, step, 'input'));
}

type JsonObject = Record<string, unknown>;

/** Lists whose items a step reads, so that an extra field there lands on a record that a step rewrites. */
const ITEM_LISTS: Readonly<Record<string, string>> = {
  'primitives.json': 'primitives',
  'components.json': 'components',
  'screens.json': 'screens',
  'tokens.json': 'tokenGroups'
};

export interface ExtraField {
  file: number;
  inItem: boolean;
  key: string;
  value: unknown;
  position: number;
}

export const EXTRA_KEY_PREFIX = 'extra-';

export const extraField: fc.Arbitrary<ExtraField> = fc.record({
  file: fc.oneof(fc.constant(0), fc.nat()),
  inItem: fc.boolean(),
  key: fc.stringMatching(/^[a-z]{1,6}$/).map(word => `${EXTRA_KEY_PREFIX}${word}`),
  value: fc.jsonValue({ maxDepth: 2 }),
  position: fc.nat()
});

export const extraFields: fc.Arbitrary<ExtraField[]> = fc.uniqueArray(extraField, { maxLength: 6, selector: field => field.key });

function insertAt(record: JsonObject, key: string, value: unknown, position: number): JsonObject {
  const entries = Object.entries(record).filter(([name]) => name !== key);
  entries.splice(position % (entries.length + 1), 0, [key, value]);
  return Object.fromEntries(entries);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function withExtraFields(files: ReadonlyMap<string, string>, extras: readonly ExtraField[]): Map<string, string> {
  const result = new Map(files);
  const jsonFiles = [...files.keys()].filter(file => file.endsWith('.json')).sort();
  for (const extra of extras) {
    const file = jsonFiles[extra.file % jsonFiles.length];
    const record = JSON.parse(result.get(file)!) as unknown;
    if (!isObject(record)) continue;
    const listKey = ITEM_LISTS[file];
    const list = listKey === undefined ? undefined : record[listKey];
    if (extra.inItem && Array.isArray(list) && list.length > 0 && isObject(list[extra.position % list.length])) {
      const index = extra.position % list.length;
      list[index] = insertAt(list[index] as JsonObject, extra.key, extra.value, extra.position);
      result.set(file, `${JSON.stringify(record, null, 2)}\n`);
    } else {
      result.set(file, `${JSON.stringify(insertAt(record, extra.key, extra.value, extra.position), null, 2)}\n`);
    }
  }
  return result;
}

/** Each object in a JSON file that holds an extra field, with the path to it. */
export function objectsWithExtras(text: string): Array<{ where: string; record: JsonObject }> {
  const found: Array<{ where: string; record: JsonObject }> = [];
  const visit = (value: unknown, where: string): void => {
    if (Array.isArray(value)) value.forEach((item, index) => visit(item, `${where}[${index}]`));
    else if (isObject(value)) {
      if (Object.keys(value).some(key => key.startsWith(EXTRA_KEY_PREFIX))) found.push({ where, record: value });
      for (const [key, child] of Object.entries(value)) if (!key.startsWith(EXTRA_KEY_PREFIX)) visit(child, `${where}.${key}`);
    }
  };
  visit(JSON.parse(text), '');
  return found;
}
