import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { changedTokenRefs } from '../src/app/frame-token-reads';
import { loadProjectFromFs } from '../src/core/load';
import { createExtractionPacket } from '../src/core/query';
import { compilePrototypeDocument } from '../src/prototype/compiler';
import { validateProject } from '../src/prototype/validate-project';
import { withProjectCopy } from './support/project-copies';

const STARTER = 'starter/design/blueprint';
const WIDE = '(min-width: 600px)';

async function withMedia<T>(media: Record<string, unknown>, run: (root: string) => Promise<T>, fixture = STARTER): Promise<T> {
  return withProjectCopy(async root => {
    const file = path.join(root, 'tokens.json');
    const tokens = JSON.parse(await readFile(file, 'utf8'));
    for (const token of tokens.tokenGroups.flatMap((group: { tokens: Array<{ id: string }> }) => group.tokens)) {
      if (token.id in media) (token as Record<string, unknown>).media = media[token.id];
    }
    await writeFile(file, `${JSON.stringify(tokens, null, 2)}\n`);
    return run(root);
  }, fixture);
}

function tokenStyle(html: string): string {
  const start = html.indexOf('<style data-blueprint-token-overrides>');
  return html.slice(start, html.indexOf('</style>', start));
}

describe('responsive token values', () => {
  it('emits one :root override for each media query, after the base values', async () => {
    await withMedia({
      'space-4': [{ query: WIDE, value: '24px' }, { query: '(min-width: 1024px)', value: '32px' }],
      'space-6': [{ query: WIDE, value: '32px' }]
    }, async root => {
      const bundle = await loadProjectFromFs(root);
      assert.deepEqual(validateProject(bundle).errors, []);
      const style = tokenStyle(compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'home' } }).html);
      const wide = `@media ${WIDE} {\n  :root {\n    --app-space-4: 24px;\n    --app-space-6: 32px;\n  }\n}`;
      const wider = '@media (min-width: 1024px) {\n  :root {\n    --app-space-4: 32px;\n  }\n}';
      assert.ok(style.includes(`}\n${wide}\n${wider}`), style.slice(-400));
      assert.ok(style.indexOf('  --app-space-4: 16px;') < style.indexOf(wide));
    });
  });

  for (const { media, error } of [
    { media: [{ query: WIDE, value: 'red' }], error: 'tokenGroup.space.token.space-4.media[0].value "red" is not a length, a percentage, 0, or a math function, so it does not fit type "space". Fix: set value to a length, a percentage, 0, or a math function, such as "8px", or set type to the type that this value has.' },
    { media: [{ query: 'min-width: 600px', value: '24px' }], error: 'tokenGroup.space.token.space-4.media[0].query "min-width: 600px" is not a media query. Fix: write the conditions in parentheses, such as "(min-width: 600px)".' },
    { media: [{ query: '(min-width: 600px) { }', value: '24px' }], error: 'tokenGroup.space.token.space-4.media[0].query "(min-width: 600px) { }" is not a media query. Fix: write the conditions in parentheses, such as "(min-width: 600px)".' },
    { media: [{ query: WIDE, value: '24px' }, { query: WIDE, value: '28px' }], error: 'tokenGroup.space.token.space-4.media lists the query "(min-width: 600px)" twice. Fix: keep one value for each query.' }
  ]) {
    it(`refuses ${JSON.stringify(media)}`, async () => {
      await withMedia({ 'space-4': media }, async root => {
        const { contractErrors } = validateProject(await loadProjectFromFs(root));
        assert.ok(contractErrors.includes(error), contractErrors.join('\n'));
      });
    });
  }

  it('refuses a media entry with another field', async () => {
    await withMedia({ 'space-4': [{ query: WIDE, value: '24px', note: 'wide' }] }, async root => {
      await assert.rejects(loadProjectFromFs(root), (error: Error) => /media/.test(error.message) && /note/.test(error.message) && /Fix: /.test(error.message));
    });
  });

  it('gives the media values of a token to an extraction packet', async () => {
    const media = [{ query: '(prefers-contrast: more)', value: '#1a2a9e' }];
    await withMedia({ accent: media }, async root => {
      const packet = createExtractionPacket(await loadProjectFromFs(root), 'screen:transfer', { mode: 'deep' }) as unknown as { resolvedTokens: Array<{ id: string; media?: unknown }> };
      assert.deepEqual(packet.resolvedTokens.find(token => token.id === 'color.accent')?.media, media);
    }, 'fixtures/valid/meridian-finance/design/blueprint');
  });

  it('counts a media edit as a change of the token', async () => {
    await withMedia({ 'space-4': [{ query: WIDE, value: '24px' }] }, async root => {
      const bundle = await loadProjectFromFs(root);
      const next = structuredClone(bundle);
      const token = next.tokens.tokenGroups.flatMap(group => group.tokens).find(candidate => candidate.id === 'space-4') as { media?: Array<{ value: string }> };
      token.media![0].value = '28px';
      assert.deepEqual([...changedTokenRefs(bundle, next)], ['--app-space-4']);
    });
  });
});
