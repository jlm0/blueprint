import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lintColorContrast } from '../../src/core/contrast-lint';
import { collectDesignFindings } from '../../src/core/findings';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle } from '../../src/core/types';
import { createReadinessReport, validateProject } from '../../src/prototype/validate-project';

const starterRoot = 'starter/design/blueprint';

describe('color contrast lint', () => {
  it('accepts the neutral starter roles', async () => {
    assert.deepEqual(lintColorContrast(await loadProjectFromFs(starterRoot)), []);
  });

  it('reports text and focus role pairs below the WCAG minimum through baseline, strict, readiness, and canvas findings', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    setColor(bundle, 'muted', '#d4d4d8');
    setColor(bundle, 'focus-ring', 'rgb(228, 228, 231)');

    assert.deepEqual(
      lintColorContrast(bundle).map(issue => [issue.foreground.styleRef, issue.background.styleRef, issue.ratio, issue.minimum]),
      [
        ['--app-color-muted', '--app-color-surface', 1.47, 4.5],
        ['--app-color-focus-ring', '--app-color-background', 1.21, 3]
      ]
    );
    const strict = validateProject(bundle, { mode: 'strict' });
    assert.match(
      strict.errors.join('\n'),
      /token-group\.color --app-color-muted \(#d4d4d8\) on --app-color-surface \(#ffffff\) has contrast 1\.47:1; text needs at least 4\.5:1\./
    );
    assert.deepEqual(validateProject(bundle).errors, strict.errors.filter(error => error.startsWith('token-group.color ')));
    assert.ok(createReadinessReport(bundle).blockers.some(item => item.path === 'tokenGroup.color.contrast.--app-color-muted.--app-color-surface'));
    const finding = collectDesignFindings(bundle).find(candidate => candidate.rule === 'contrast');
    assert.deepEqual(finding && [finding.boundaryId, finding.kind, finding.location], ['starter-app/token-group/color', 'token-group', 'tokens.json']);
  });

  it('skips translucent and computed colors and accepts short hex and rgb notation', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    setColor(bundle, 'on-primary', 'color-mix(in srgb, currentColor 50%, transparent)');
    setColor(bundle, 'on-secondary', 'rgba(24, 24, 27, 0.2)');
    setColor(bundle, 'on-destructive', '#fff0');
    assert.deepEqual(lintColorContrast(bundle), []);
    setColor(bundle, 'on-destructive', '#e33');
    setColor(bundle, 'foreground', 'rgb(250 250 250)');
    assert.deepEqual(
      lintColorContrast(bundle).map(issue => issue.foreground.styleRef),
      ['--app-color-foreground', '--app-color-foreground', '--app-color-on-destructive']
    );
  });

  it('composites translucent surface fills and surface-opacity over color.background', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    setColor(bundle, 'background', '#0b1020');
    setColor(bundle, 'surface', '#ffffff');
    setColor(bundle, 'foreground', '#f8fafc');
    setColor(bundle, 'muted', '#cbd5e1');
    setColor(bundle, 'focus-ring', '#38bdf8');
    setToken(bundle, 'surface', 'opacity', '16%');
    // Light text over 16% white on dark obsidian (#0b1020 -> ~rgb(46, 50, 64)) keeps strong contrast.
    assert.deepEqual(lintColorContrast(bundle), []);

    // Increasing surface opacity to 75% pushes composited surface toward white, breaking contrast for #f8fafc.
    setToken(bundle, 'surface', 'opacity', '75%');
    const issues = lintColorContrast(bundle);
    assert.ok(issues.some(issue => issue.foreground.styleRef === '--app-color-foreground' && issue.background.styleRef === '--app-color-surface'));
    assert.ok(issues.some(issue => issue.background.value.includes('over #0b1020')));

    // Also handles rgba() surface fill directly when canvas background is opaque.
    setToken(bundle, 'surface', 'opacity', '100%');
    setColor(bundle, 'surface', 'rgba(255, 255, 255, 0.85)');
    assert.ok(lintColorContrast(bundle).some(issue => issue.background.styleRef === '--app-color-surface'));
  });
});

function setColor(bundle: BlueprintProjectBundle, id: string, value: string): void {
  setToken(bundle, 'color', id, value);
}

function setToken(bundle: BlueprintProjectBundle, groupId: string, id: string, value: string): void {
  const token = bundle.tokens.tokenGroups.find(group => group.id === groupId)?.tokens.find(candidate => candidate.id === id);
  assert.ok(token, `missing ${groupId}.${id}`);
  token.value = value;
}
