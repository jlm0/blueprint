import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { listCssDeclarations } from '../../src/core/css';
import { loadProjectFromFs } from '../../src/core/load';
import { collectProseAdvisories } from '../../src/core/prose-advisories';
import { compilePrototypeDocument } from '../../src/prototype/compiler';
import { validateProject } from '../../src/prototype/validate-project';

const starterRoot = 'starter/design/blueprint';

describe('starter foundations and tokenized primitives', () => {
  it('declares stroke weights and styles, surface material treatments, font roles, and complete per-role typography cleanly', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    assert.deepEqual(validateProject(bundle).errors, []);
    assert.deepEqual(
      collectProseAdvisories(bundle).filter(advisory => advisory.kind === 'token-group'),
      [],
      'starter tokens.json prose should carry zero advisories'
    );

    const tokenIds = new Set(bundle.tokens.tokenGroups.flatMap(group => group.tokens.map(token => `${group.id}.${token.id}`)));
    for (const required of [
      'stroke.width',
      'stroke.width-strong',
      'stroke.width-accent',
      'stroke.width-focus',
      'stroke.style',
      'stroke.style-divider',
      'surface.opacity',
      'surface.blur',
      'surface.raised-opacity',
      'surface.raised-blur',
      'typography.font-display',
      'typography.font-body',
      'typography.font-mono'
    ]) {
      assert.ok(tokenIds.has(required), `starter should declare ${required}`);
    }

    for (const role of ['display', 'title', 'heading', 'body', 'label', 'caption', 'code']) {
      for (const suffix of ['', '-size', '-weight', '-line-height', '-tracking', '-case']) {
        assert.ok(tokenIds.has(`typography.${role}${suffix}`), `starter should declare typography.${role}${suffix}`);
      }
    }
  });

  it('keeps all 33 starter primitive stylesheets free of hardcoded hairlines, font weights, and literal colors', async () => {
    const dir = path.join(starterRoot, 'prototype', 'primitives');
    const cssFiles = (await readdir(dir)).filter(file => file.endsWith('.css')).sort();
    assert.equal(cssFiles.length, 33);

    for (const file of cssFiles) {
      const css = await readFile(path.join(dir, file), 'utf8');
      for (const decl of listCssDeclarations(css)) {
        assert.equal(decl.hasColorLiteral, false, `${file} ${decl.property}: ${decl.value} uses a color literal`);
        assert.deepEqual(decl.namedColors, [], `${file} ${decl.property}: ${decl.value} uses a named color`);
        if (decl.property === 'font-weight') {
          assert.match(decl.value, /^var\(--app-type-/, `${file} ${decl.property}: ${decl.value} must read a typography token`);
        }
        if (/^(?:border|border-top|border-bottom|border-left|border-right|outline)$/.test(decl.property)) {
          if (decl.value !== '0' && decl.value !== 'none') {
            assert.match(decl.value, /--app-stroke-width/, `${file} ${decl.property}: ${decl.value} must read a stroke width token`);
            assert.match(decl.value, /--app-stroke-style/, `${file} ${decl.property}: ${decl.value} must read a stroke style token`);
          }
        }
        if (/^(?:border-width|border-top-width|outline-width|stroke-width|text-decoration-thickness)$/.test(decl.property)) {
          if (decl.value !== '0') {
            assert.match(decl.value, /--app-stroke-width/, `${file} ${decl.property}: ${decl.value} must read a stroke width token`);
          }
        }
        if (decl.property === 'box-shadow' && decl.value !== 'var(--app-shadow-sm)' && decl.value !== 'var(--app-shadow-md)' && decl.value !== 'var(--app-shadow-lg)') {
          assert.match(decl.value, /--app-stroke-width/, `${file} box-shadow: ${decl.value} must read a stroke token`);
        }
      }
    }
  });

  it('restyles primitives across brutalist, retro, glassmorphic, and heavy typographic directions via tokens alone', async () => {
    const starter = await loadProjectFromFs(starterRoot);
    const setToken = (bundle: typeof starter, groupId: string, tokenId: string, value: string): void => {
      const token = bundle.tokens.tokenGroups.find(group => group.id === groupId)?.tokens.find(candidate => candidate.id === tokenId);
      assert.ok(token, `missing token ${groupId}.${tokenId}`);
      token.value = value;
    };

    const brutalist = structuredClone(starter);
    setToken(brutalist, 'stroke', 'width', '3px');
    setToken(brutalist, 'stroke', 'width-focus', '4px');
    setToken(brutalist, 'stroke', 'style', 'solid');
    setToken(brutalist, 'shape', 'radius-sm', '0px');
    setToken(brutalist, 'shape', 'radius-md', '0px');
    setToken(brutalist, 'shape', 'radius-lg', '0px');
    setToken(brutalist, 'shape', 'shadow-md', '6px 6px 0 #18181b');
    setToken(brutalist, 'typography', 'label-weight', '800');
    setToken(brutalist, 'typography', 'label-case', 'uppercase');
    setToken(brutalist, 'typography', 'label-tracking', '0.08em');

    const retro = structuredClone(starter);
    setToken(retro, 'stroke', 'width', '2px');
    setToken(retro, 'stroke', 'style', 'double');
    setToken(retro, 'stroke', 'style-divider', 'dashed');
    setToken(retro, 'typography', 'font-display', 'Georgia, serif');
    setToken(retro, 'typography', 'font-body', 'Verdana, sans-serif');
    retro.brand?.fonts.push({ family: 'Georgia', source: 'system', assets: [] }, { family: 'Verdana', source: 'system', assets: [] });

    const glassmorphic = structuredClone(starter);
    setToken(glassmorphic, 'surface', 'opacity', '72%');
    setToken(glassmorphic, 'surface', 'blur', 'blur(16px) saturate(160%)');
    setToken(glassmorphic, 'surface', 'raised-opacity', '64%');
    setToken(glassmorphic, 'surface', 'raised-blur', 'blur(24px)');

    const editorial = structuredClone(starter);
    setToken(editorial, 'typography', 'display-size', '48px');
    setToken(editorial, 'typography', 'display-weight', '800');
    setToken(editorial, 'typography', 'display-line-height', '1');
    setToken(editorial, 'typography', 'display-tracking', '-0.03em');
    setToken(editorial, 'typography', 'display-case', 'uppercase');

    for (const [name, bundle, expectedCssTokens] of [
      ['brutalist', brutalist, ['--app-stroke-width: 3px;', '--app-type-label-case: uppercase;']],
      ['retro', retro, ['--app-stroke-style: double;', '--app-stroke-style-divider: dashed;', '--app-font-display: Georgia, serif;']],
      ['glassmorphic', glassmorphic, ['--app-surface-opacity: 72%;', '--app-surface-blur: blur(16px) saturate(160%);']],
      ['editorial', editorial, ['--app-type-display-weight: 800;', '--app-type-display-tracking: -0.03em;']]
    ] as const) {
      assert.deepEqual(validateProject(bundle).errors, [], `${name} theme should validate cleanly`);
      const buttonHtml = compilePrototypeDocument({ bundle, target: { kind: 'primitive', id: 'button' } }).html;
      const cardHtml = compilePrototypeDocument({ bundle, target: { kind: 'primitive', id: 'card' } }).html;
      for (const snippet of expectedCssTokens) {
        assert.ok(buttonHtml.includes(snippet) && cardHtml.includes(snippet), `${name} should emit ${snippet}`);
      }
    }
  });
});
