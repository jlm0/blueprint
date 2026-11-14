import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import { exploreBlueprint, promoteBlueprint, queryBlueprint } from '../../src/mcp/operations';
import { exploreInputSchema } from '../../src/mcp/schemas';
import { validateProject } from '../../src/prototype/validate-project';
import { fileDigests, withProjectCopy } from '../support/project-copies';

const MERIDIAN = 'fixtures/valid/meridian-finance/design/blueprint';
const EXPLORATION = 'ledger-density';
const CANONICAL_HTML = 'prototype/screens/transactions.html';
const CANONICAL_CSS = 'prototype/screens/transactions.css';
const BASELINE_HTML = 'prototype/screens/transactions.exploration-ledger-density-baseline.html';
const BASELINE_CSS = 'prototype/screens/transactions.exploration-ledger-density-baseline.css';

interface Inspection {
  exploration: {
    lifecycle: string;
    target: { baseDigest: string; baseline: { screen: unknown; prototype: { source: string; styles: string[]; assetRefs: string[] } } };
    candidates: Array<{ id: string; prototype: { source: string; styles: string[] } }>;
  };
  currentDigest: string;
  candidateDigests: Record<string, string>;
}

async function inspect(project: string, explorationId = EXPLORATION): Promise<Inspection> {
  const output = await queryBlueprint({ project, query: { type: 'exploration', explorationId } }) as unknown as { results: Inspection[] };
  return output.results[0]!;
}

function rebase(project: string, fields: { explorationId?: string; expectedBaseDigest: string; expectedCurrentDigest: string }) {
  return exploreBlueprint(exploreInputSchema.parse({ project, operation: { type: 'rebase', explorationId: EXPLORATION, ...fields } }));
}

async function readText(project: string, file: string): Promise<string> {
  return readFile(path.join(project, file), 'utf8');
}

async function assertRefusal(call: Promise<unknown>, pattern: RegExp): Promise<void> {
  await assert.rejects(call, (error: Error) => {
    assert.match(error.message, pattern);
    return true;
  });
}

async function candidateFiles(project: string, inspection: Inspection): Promise<Record<string, string>> {
  const files = inspection.exploration.candidates.flatMap(candidate => [candidate.prototype.source, ...candidate.prototype.styles]);
  return Object.fromEntries(await Promise.all(files.map(async file => [file, await readText(project, file)] as const)));
}

describe('explore rebase', () => {
  it('copies the canonical screen into the baseline, writes the new digest, and keeps the candidates', async () => {
    await withProjectCopy(async project => {
      const before = await inspect(project);
      assert.notEqual(before.exploration.target.baseDigest, before.currentDigest, 'The fixture baseline must differ from the canonical screen.');
      assert.notEqual(await readText(project, BASELINE_HTML), await readText(project, CANONICAL_HTML));
      const candidatesBefore = await candidateFiles(project, before);

      const output = await rebase(project, {
        expectedBaseDigest: before.exploration.target.baseDigest,
        expectedCurrentDigest: before.currentDigest
      });

      assert.equal(output.operation, 'rebase');
      assert.equal(output.exploration.lifecycle, 'active');
      assert.equal(output.exploration.target.baseDigest, before.currentDigest);
      assert.equal(await readText(project, BASELINE_HTML), await readText(project, CANONICAL_HTML));
      assert.equal(await readText(project, BASELINE_CSS), await readText(project, CANONICAL_CSS));

      const bundle = await loadProjectFromFs(project);
      const canonical = bundle.screens.screens.find(screen => screen.id === 'transactions')!;
      const after = await inspect(project);
      assert.equal(after.exploration.target.baseDigest, before.currentDigest);
      assert.equal(after.currentDigest, before.currentDigest);
      assert.deepEqual(after.exploration.target.baseline.screen, canonical);
      assert.equal(after.exploration.target.baseline.prototype.source, BASELINE_HTML);
      assert.deepEqual(after.exploration.target.baseline.prototype.assetRefs, canonical.prototype!.assetRefs);
      assert.deepEqual(after.exploration.candidates, before.exploration.candidates);
      assert.deepEqual(after.candidateDigests, before.candidateDigests);
      assert.deepEqual(await candidateFiles(project, after), candidatesBefore);
      assert.deepEqual(validateProject(bundle).errors, []);
    }, MERIDIAN);
  });

  it('takes a later change of the canonical screen', async () => {
    await withProjectCopy(async project => {
      const first = await inspect(project);
      await rebase(project, { expectedBaseDigest: first.exploration.target.baseDigest, expectedCurrentDigest: first.currentDigest });
      const edited = (await readText(project, CANONICAL_HTML)).replace('September 2026 ·', 'October 2026 ·');
      await writeFile(path.join(project, CANONICAL_HTML), edited);

      const second = await inspect(project);
      assert.notEqual(second.currentDigest, first.currentDigest);
      const output = await rebase(project, { expectedBaseDigest: second.exploration.target.baseDigest, expectedCurrentDigest: second.currentDigest });

      assert.equal(output.exploration.target.baseDigest, second.currentDigest);
      assert.match(await readText(project, BASELINE_HTML), /October 2026 ·/);
    }, MERIDIAN);
  });

  it('repairs a baseline that an agent edited by hand', async () => {
    await withProjectCopy(async project => {
      await writeFile(path.join(project, BASELINE_HTML), `${await readText(project, BASELINE_HTML)}\n<!-- hand edit -->\n`);
      assert.match(validateProject(await loadProjectFromFs(project)).errors.join('\n'), /exploration\.ledger-density\.target\.baseDigest is stale/);
      const inspection = await inspect(project);

      await rebase(project, { expectedBaseDigest: inspection.exploration.target.baseDigest, expectedCurrentDigest: inspection.currentDigest });

      assert.deepEqual(validateProject(await loadProjectFromFs(project)).errors, []);
    }, MERIDIAN);
  });

  it('leaves an exploration that promote accepts', async () => {
    await withProjectCopy(async project => {
      const before = await inspect(project);
      await rebase(project, { expectedBaseDigest: before.exploration.target.baseDigest, expectedCurrentDigest: before.currentDigest });
      const after = await inspect(project);
      const candidate = after.exploration.candidates[0]!;

      const output = await promoteBlueprint({
        project,
        explorationId: EXPLORATION,
        candidateId: candidate.id,
        expectedBaseDigest: after.exploration.target.baseDigest,
        expectedCurrentDigest: after.currentDigest,
        expectedCandidateDigest: after.candidateDigests[candidate.id]!
      });

      assert.equal(output.exploration.lifecycle, 'promoted');
      assert.equal(await readText(project, CANONICAL_HTML), await readText(project, candidate.prototype.source));
    }, MERIDIAN);
  });

  it('refuses a stale digest, names the current digest, and writes nothing', async () => {
    await withProjectCopy(async project => {
      const inspection = await inspect(project);
      const stale = '0'.repeat(64);
      const files = await fileDigests(project);

      await assertRefusal(
        rebase(project, { expectedBaseDigest: stale, expectedCurrentDigest: inspection.currentDigest }),
        new RegExp(`^expectedBaseDigest is stale; .*current digest is "${inspection.exploration.target.baseDigest}"\\. Fix: .*pass digest "${inspection.exploration.target.baseDigest}" as expectedBaseDigest\\.$`)
      );
      await assertRefusal(
        rebase(project, { expectedBaseDigest: inspection.exploration.target.baseDigest, expectedCurrentDigest: stale }),
        new RegExp(`^expectedCurrentDigest is stale; .*current digest is "${inspection.currentDigest}"\\. Fix: .*pass digest "${inspection.currentDigest}" as expectedCurrentDigest\\.$`)
      );
      assert.deepEqual(await fileDigests(project), files);
    }, MERIDIAN);
  });

  it('refuses a rebase after the canonical screen changes, and writes nothing', async () => {
    await withProjectCopy(async project => {
      const inspection = await inspect(project);
      await writeFile(path.join(project, CANONICAL_HTML), `${await readText(project, CANONICAL_HTML)}\n<!-- later edit -->\n`);
      const files = await fileDigests(project);

      await assertRefusal(
        rebase(project, { expectedBaseDigest: inspection.exploration.target.baseDigest, expectedCurrentDigest: inspection.currentDigest }),
        /^expectedCurrentDigest is stale; [\s\S]*Fix: /
      );
      assert.deepEqual(await fileDigests(project), files);
    }, MERIDIAN);
  });

  for (const lifecycle of ['archived', 'promoted'] as const) {
    it(`refuses the ${lifecycle} exploration, and writes nothing`, async () => {
      await withProjectCopy(async project => {
        let explorationId = 'home-balance-treatment';
        if (lifecycle === 'archived') {
          explorationId = EXPLORATION;
          await exploreBlueprint({ project, operation: { type: 'archive', explorationId } });
        }
        const inspection = await inspect(project, explorationId);
        assert.equal(inspection.exploration.lifecycle, lifecycle);
        const files = await fileDigests(project);

        await assertRefusal(
          rebase(project, { explorationId, expectedBaseDigest: inspection.exploration.target.baseDigest, expectedCurrentDigest: inspection.currentDigest }),
          new RegExp(`^Exploration "${explorationId}" is ${lifecycle}, and only an active exploration takes a rebase\\. Fix: `)
        );
        assert.deepEqual(await fileDigests(project), files);
      }, MERIDIAN);
    });
  }

  it('refuses a canonical screen that no longer declares the review condition of the exploration, and writes nothing', async () => {
    await withProjectCopy(async project => {
      const screensPath = path.join(project, 'screens.json');
      const screens = JSON.parse(await readFile(screensPath, 'utf8'));
      const transactions = screens.screens.find((screen: { id: string }) => screen.id === 'transactions');
      transactions.prototype.reviewConditions = [{ id: 'phone-default', framePresetId: 'phone', state: 'default' }];
      await writeFile(screensPath, `${JSON.stringify(screens, null, 2)}\n`);
      const inspection = await inspect(project);
      const files = await fileDigests(project);

      await assertRefusal(
        rebase(project, { expectedBaseDigest: inspection.exploration.target.baseDigest, expectedCurrentDigest: inspection.currentDigest }),
        /^Canonical screen "transactions" does not declare review state "default" at frame preset "desktop-web"[\s\S]*Fix: /
      );
      assert.deepEqual(await fileDigests(project), files);
    }, MERIDIAN);
  });

  it('refuses a result that fails baseline validation, and writes nothing', async () => {
    await withProjectCopy(async project => {
      await writeFile(path.join(project, CANONICAL_CSS), `${await readText(project, CANONICAL_CSS)}\n[data-blueprint-screen="transactions"] { margin: 0 !important; }\n`);
      const inspection = await inspect(project);
      const files = await fileDigests(project);

      await assertRefusal(
        rebase(project, { expectedBaseDigest: inspection.exploration.target.baseDigest, expectedCurrentDigest: inspection.currentDigest }),
        /^The change failed baseline validation, so Blueprint wrote nothing\. Fix: [\s\S]*uses !important/
      );
      assert.deepEqual(await fileDigests(project), files);
    }, MERIDIAN);
  });
});
