import { countPhrase } from '../count-phrase';
import { asObject, isObject, serializeJson, type RawObject } from '../raw-json';
import { stampSchemaVersions, type MigrationStep, type MigrationStepResult } from './step';

const FROM = '3.0.0';
const TO = '3.1.0';

/** The new key follows `after`, because compiled output and digests depend on key order. */
function withKeyAfter(record: RawObject, key: string, value: unknown, after: string): RawObject {
  if (!(after in record)) return { ...record, [key]: value };
  return Object.fromEntries(Object.entries(record).flatMap(([name, current]): Array<[string, unknown]> => (name === after ? [[name, current], [key, value]] : [[name, current]])));
}

function addParams(files: Map<string, string>, file: string, listKey: string): number {
  const text = files.get(file);
  if (text === undefined) return 0;
  const record = asObject(JSON.parse(text));
  const list = record[listKey];
  if (!Array.isArray(list)) return 0;
  let added = 0;
  record[listKey] = list.map(item => {
    if (!isObject(item) || 'params' in item) return item;
    added += 1;
    return withKeyAfter(item, 'params', [], 'slots');
  });
  if (added > 0) files.set(file, serializeJson(record));
  return added;
}

function addBaseSheet(files: Map<string, string>): boolean {
  const text = files.get('manifest.json');
  if (text === undefined) return false;
  const manifest = asObject(JSON.parse(text));
  if ('baseSheet' in manifest) return false;
  files.set('manifest.json', serializeJson(withKeyAfter(manifest, 'baseSheet', '', 'prototypeHost')));
  return true;
}

function run(input: ReadonlyMap<string, string>): MigrationStepResult {
  const files = new Map(input);
  const baseSheet = addBaseSheet(files);
  const primitives = addParams(files, 'primitives.json', 'primitives');
  const components = addParams(files, 'components.json', 'components');
  const changes = [
    ...(baseSheet ? ['manifest.json: added "baseSheet": "", so the documents load no base sheet.'] : []),
    ...(primitives > 0 ? [`primitives.json: added "params": [] to ${countPhrase(primitives, 'primitive')}.`] : []),
    ...(components > 0 ? [`components.json: added "params": [] to ${countPhrase(components, 'component')}.`] : [])
  ];
  return { files, changes, stamped: stampSchemaVersions(files, FROM, TO) };
}

/** Each new field gets the value that keeps the compiled output of 3.0.0, so a migrated project renders as before. */
export const step: MigrationStep = { from: FROM, to: TO, run };
