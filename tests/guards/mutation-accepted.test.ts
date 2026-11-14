import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ACCEPTED_LIST_FILE, type AcceptedEntry } from '../../src/scripts/mutation-rules';
import { collectAcceptedListFailures } from './mutation-accepted';

const FIXTURE = 'tests/data/mutation/project';
const VALID: AcceptedEntry = {
  file: 'src/core/clamp.ts',
  mutator: 'EqualityOperator',
  original: 'value < low',
  replacement: 'value <= low',
  line: 'if (value < low) return low;',
  occurrence: 0,
  reason: 'At value equal to low both branches return low.'
};

const MUST_FAIL: ReadonlyArray<{ name: string; entry: AcceptedEntry; reports: string }> = [
  { name: 'a reason of fewer than 3 words', entry: { ...VALID, reason: 'Equal result.' }, reports: 'has a reason of fewer than 3 words' },
  { name: 'a file that does not exist', entry: { ...VALID, file: 'src/core/gone.ts' }, reports: 'names a file that does not exist' },
  { name: 'a line text that the file does not hold', entry: { ...VALID, line: 'if (value <= low) return low;' }, reports: 'has a line text that the file does not hold' }
];

let root: string;

function failuresFor(entries: readonly AcceptedEntry[]): string[] {
  writeFileSync(path.join(root, ACCEPTED_LIST_FILE), JSON.stringify({ accepted: entries }));
  return collectAcceptedListFailures(root);
}

describe('the accepted list of mutate', () => {
  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'blueprint-accepted-'));
    cpSync(FIXTURE, root, { recursive: true });
    mkdirSync(path.join(root, path.dirname(ACCEPTED_LIST_FILE)), { recursive: true });
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('holds a valid entry for each survivor that it accepts', () => {
    assert.deepEqual(collectAcceptedListFailures('.'), [], 'Fix: correct each entry of the accepted list that the failures name.');
  });

  it('passes a fixture list with one valid entry', () => {
    assert.deepEqual(failuresFor([VALID]), []);
  });

  for (const { name, entry, reports } of MUST_FAIL) {
    it(`fails on ${name}`, () => {
      const failures = failuresFor([entry]);
      assert.equal(failures.length, 1, failures.join('\n'));
      assert.ok(failures[0].includes(reports), failures[0]);
      assert.match(failures[0], /\. Fix: [^\n]+\.$/);
    });
  }

  it('fails on a list that is not in the shape of the accepted list', () => {
    writeFileSync(path.join(root, ACCEPTED_LIST_FILE), JSON.stringify({ entries: [] }));
    const failures = collectAcceptedListFailures(root);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /has no "accepted" list\. Fix: [^\n]+\.$/);
  });
});
