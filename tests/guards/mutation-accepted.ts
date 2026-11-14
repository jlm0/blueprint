import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ACCEPTED_LIST_FILE, parseAcceptedList } from '../../src/scripts/mutation-rules';

export const MIN_REASON_WORDS = 3;

export function collectAcceptedListFailures(root: string, listFile = ACCEPTED_LIST_FILE): string[] {
  const parsed = parseAcceptedList(readFileSync(path.join(root, listFile), 'utf8'), listFile);
  if ('problem' in parsed) return [parsed.problem];
  return parsed.entries.flatMap((entry, index) => {
    const where = `The entry ${index} of ${listFile} (${entry.file}, ${entry.mutator})`;
    const failures: string[] = [];
    if (entry.reason.trim().split(/\s+/).filter(Boolean).length < MIN_REASON_WORDS) {
      failures.push(`${where} has a reason of fewer than ${MIN_REASON_WORDS} words. Fix: write why the mutant cannot change behavior in the reason of the entry.`);
    }
    const file = path.join(root, entry.file);
    if (!existsSync(file)) {
      failures.push(`${where} names a file that does not exist. Fix: remove the entry, or set its file to the path of the module from the repo root.`);
    } else if (!readFileSync(file, 'utf8').split('\n').some(line => line.trim() === entry.line)) {
      failures.push(`${where} has a line text that the file does not hold. Fix: remove the entry, or copy its key again from .blueprint-artifacts/mutation/survivors.json after npm run mutate.`);
    }
    return failures;
  });
}
