import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  baselineProblem,
  errorDigest,
  errorDigests,
  formatSidecarLine,
  gateDecision,
  joinHashes,
  makeBaseline,
  newDigests,
  newErrorTexts,
  parseSidecarLines,
  parseSidecarList,
  sidecarInputDigest,
  type SidecarSummary
} from '../../src/scripts/sidecar-rules';

const FIX_END = /Fix: [^\n]+\.$/;

function summary(overrides: Partial<SidecarSummary> = {}): SidecarSummary {
  return { name: 'alpha', schemaVersion: '3.1.0', frozenErrors: 2, newErrors: 0, liveChanges: 1, liveErrors: 2, baseline: 'compared', ...overrides };
}

describe('the error digest of a sidecar', () => {
  it('does not change with the temp folder path', () => {
    const first = errorDigest('/tmp/blueprint-sidecar-aaa/frozen/screens.json line 4: bad token. Fix: set it.', ['/tmp/blueprint-sidecar-aaa/frozen']);
    const second = errorDigest('/var/x/blueprint-sidecar-bbb/frozen/screens.json line 4: bad token. Fix: set it.', ['/var/x/blueprint-sidecar-bbb/frozen']);
    assert.equal(first, second, 'Fix: replace each project path with PROJECT_PATH_TOKEN in normalizeError before the hash.');
  });

  it('replaces the longer real path before the shorter path', () => {
    const viaLink = errorDigest('/private/var/t/frozen/a.json: bad. Fix: x.', ['/var/t/frozen', '/private/var/t/frozen']);
    const direct = errorDigest('/var/t/frozen/a.json: bad. Fix: x.', ['/var/t/frozen', '/private/var/t/frozen']);
    assert.equal(viaLink, direct, 'Fix: sort the project paths from long to short in normalizeError.');
  });

  it('changes with the error text', () => {
    assert.notEqual(errorDigest('a. Fix: x.', []), errorDigest('b. Fix: x.', []), 'Fix: hash the full error text in errorDigest.');
  });

  it('lists each digest one time, in order', () => {
    const digests = errorDigests(['b. Fix: x.', 'a. Fix: x.', 'b. Fix: x.'], []);
    assert.equal(digests.length, 2, 'Fix: remove repeated digests in errorDigests.');
    assert.deepEqual(digests, [...digests].sort(), 'Fix: sort the digests in errorDigests.');
  });
});

describe('the comparison with the baseline', () => {
  const baseline = errorDigests(['a. Fix: x.', 'b. Fix: x.'], []);

  it('fails the gate on a new digest', () => {
    const fresh = newDigests(baseline, errorDigests(['a. Fix: x.', 'b. Fix: x.', 'c. Fix: x.'], []));
    assert.deepEqual(fresh, [errorDigest('c. Fix: x.', [])]);
    const decision = gateDecision(true, [], [summary({ newErrors: fresh.length })]);
    assert.equal(decision.status, 'fail', 'Fix: fail the gate when a sidecar has a new error digest.');
    assert.ok(decision.status === 'fail' && decision.problems.every(problem => FIX_END.test(problem) && problem.includes('--accept-sidecars') && problem.includes('migrate step')), 'Fix: name --accept-sidecars and a migrate step in the Fix: sentence of newErrorsProblem.');
  });

  it('passes the gate on the same digests', () => {
    assert.deepEqual(newDigests(baseline, baseline), []);
    assert.deepEqual(gateDecision(true, [], [summary()]), { status: 'pass' });
  });

  it('passes the gate on fewer errors', () => {
    assert.deepEqual(newDigests(baseline, errorDigests(['a. Fix: x.'], [])), [], 'Fix: count only digests that the baseline does not hold.');
    assert.deepEqual(gateDecision(true, [], [summary({ frozenErrors: 1 })]), { status: 'pass' });
  });

  it('gives a named skip with a Fix: sentence when no list exists', () => {
    const decision = gateDecision(false, [], []);
    assert.equal(decision.status, 'skipped');
    assert.ok(decision.status === 'skipped' && decision.reason.includes('certify.local.json') && FIX_END.test(decision.reason), 'Fix: name certify.local.json and end missingListReason with a Fix: sentence.');
  });

  it('fails the gate on a problem with no summary', () => {
    assert.deepEqual(gateDecision(true, ['bad path. Fix: x.'], []), { status: 'fail', problems: ['bad path. Fix: x.'] });
  });

  it('shows the text of each new error one time with the project path replaced', () => {
    const texts = newErrorTexts(['/t/f/a.json: a. Fix: x.', '/t/f/c.json: c. Fix: x.', '/t/f/c.json: c. Fix: x.'], errorDigests(['/u/a.json: a. Fix: x.'], ['/u']), ['/t/f']);
    assert.deepEqual(texts, ['<sidecar>/c.json: c. Fix: x.']);
  });
});

describe('the sidecar list', () => {
  it('reads a list of names and paths', () => {
    assert.deepEqual(parseSidecarList('{"sidecars":[{"name":"app-one","path":"../app-one/design/blueprint"}]}'), { sidecars: [{ name: 'app-one', path: '../app-one/design/blueprint' }] });
  });

  for (const [name, text] of [
    ['text that is not JSON', '{'],
    ['no sidecars list', '{}'],
    ['an entry with no path', '{"sidecars":[{"name":"a"}]}'],
    ['a name that is not kebab-case', '{"sidecars":[{"name":"App One","path":"x"}]}'],
    ['a name two times', '{"sidecars":[{"name":"a","path":"x"},{"name":"a","path":"y"}]}'],
    ['an empty list', '{"sidecars":[]}']
  ] as const) {
    it(`reports ${name} with a Fix: sentence`, () => {
      const result = parseSidecarList(text);
      assert.ok('problem' in result && FIX_END.test(result.problem), `Expected a problem that ends with a Fix: sentence. Received ${JSON.stringify(result)}. Fix: return a problem from parseSidecarList for ${name}.`);
    });
  }
});

describe('the baseline and the output lines', () => {
  it('holds counts and digests, and no error text', () => {
    const baseline = makeBaseline({ schemaVersion: '3.1.0', changes: 2, errors: ['/t/a.json: a. Fix: x.', 'b. Fix: x.'] }, ['/t']);
    assert.deepEqual(Object.keys(baseline).sort(), ['digests', 'errors', 'schemaVersion', 'version']);
    assert.equal(baseline.errors, 2);
    assert.equal(baselineProblem(baseline), undefined);
    assert.ok(!JSON.stringify(baseline).includes('Fix:'), 'Fix: store only digests in the baseline.');
  });

  it('reports a baseline with no digest list', () => {
    assert.match(baselineProblem({ version: 1, schemaVersion: '3.1.0', errors: 1, digests: ['abc'] }) ?? '', /sha256 digests/);
  });

  it('reads back each line that it writes, also behind a turbo prefix', () => {
    const rows = [summary(), summary({ name: 'beta', newErrors: 3, baseline: 'made' }), summary({ name: 'gamma', liveChanges: null, liveErrors: null, baseline: 'accepted' })];
    const output = rows.map(row => `blueprint:check:sidecars: ${formatSidecarLine(row, 1234)}`).join('\n');
    assert.deepEqual(parseSidecarLines(output), rows);
    assert.match(formatSidecarLine(rows[0], 1234), /^sidecar alpha: schema 3\.1\.0; frozen 2 errors, 0 new; live 1 changes, 2 errors; 1\.2s; baseline compared$/);
  });

  it('changes the gate hash with the list and with the frozen files', () => {
    const base = sidecarInputDigest('{"sidecars":[]}', [{ file: 'a/manifest.json', digest: '1' }]);
    assert.notEqual(base, sidecarInputDigest(undefined, [{ file: 'a/manifest.json', digest: '1' }]));
    assert.notEqual(base, sidecarInputDigest('{"sidecars":[]}', [{ file: 'a/manifest.json', digest: '2' }]));
    assert.equal(base, sidecarInputDigest('{"sidecars":[]}', [{ file: 'a/manifest.json', digest: '1' }]));
    assert.notEqual(joinHashes('t1', base), joinHashes('t2', base), 'Fix: join the turbo hash into the gate hash.');
  });
});
