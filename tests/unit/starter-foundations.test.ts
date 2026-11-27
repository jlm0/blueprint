import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { listCssDeclarations } from '../../src/core/css';
import { loadProjectFromFs } from '../../src/core/load';
import { collectProseAdvisories } from '../../src/core/prose-advisories';
import { axisIds, isUnsupportedCombination } from '../../src/core/reusable-contract';
import { compilePrototypeDocument } from '../../src/prototype/compiler';
import { validateProject } from '../../src/prototype/validate-project';
import { applyReferenceFoundation, loadReferenceFoundationSuites } from '../support/reference-foundations';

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
    assert.equal(bundle.tokens.tokenGroups.some(group => group.id === 'motion'), false, 'starter should leave motion tokens optional');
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
      'surface.depth-step',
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
        if (decl.property === 'box-shadow' && decl.value !== 'none' && decl.value !== 'var(--app-shadow-sm)' && decl.value !== 'var(--app-shadow-md)' && decl.value !== 'var(--app-shadow-lg)') {
          assert.match(decl.value, /--app-stroke-width/, `${file} box-shadow: ${decl.value} must read a stroke token`);
        }
      }
    }
  });

  it('validates and compiles all 33 unmodified starter primitives across all 4 reference foundation suites', async () => {
    const starter = await loadProjectFromFs(starterRoot);
    const suites = await loadReferenceFoundationSuites();
    assert.equal(suites.length, 4);

    const expectedSnippets: Record<string, readonly string[]> = {
      glassmorphic: ['--app-surface-opacity: 68%;', '--app-surface-blur: blur(18px) saturate(165%);'],
      retro: ['--app-stroke-style: double;', '--app-stroke-style-divider: dashed;', '--app-font-display: Georgia, serif;'],
      brutalist: ['--app-stroke-width: 3px;', '--app-radius-full: 0px;', '--app-type-label-case: uppercase;'],
      'heavy-typographic': ['--app-type-display-size: 54px;', '--app-type-display-weight: 900;', '--app-shadow-sm: none;']
    };

    for (const suite of suites) {
      const bundle = applyReferenceFoundation(starter, suite);
      const validation = validateProject(bundle);
      assert.equal(validation.ok, true, `${suite.id} foundation should validate cleanly:\n${validation.errors.join('\n')}`);
      assert.deepEqual(validation.errors, []);
      assert.deepEqual(validation.diagnostics, []);

      assert.deepEqual(bundle.primitives, starter.primitives, `${suite.id} must not modify primitives.json`);
      for (const primitive of bundle.primitives.primitives) {
        const sourceRef = primitive.prototype.source;
        assert.equal(bundle.prototypeSourceContents[sourceRef], starter.prototypeSourceContents[sourceRef], `${suite.id} modified ${sourceRef}`);
        for (const styleRef of primitive.prototype.styles) {
          assert.equal(bundle.prototypeSourceContents[styleRef], starter.prototypeSourceContents[styleRef], `${suite.id} modified ${styleRef}`);
        }
        for (const variant of axisIds(primitive.variants)) {
          for (const size of axisIds(primitive.sizes)) {
            for (const state of axisIds(primitive.states)) {
              if (isUnsupportedCombination(primitive, variant, size, state)) continue;
              const { html } = compilePrototypeDocument({
                bundle,
                target: { kind: 'primitive', id: primitive.id },
                variant,
                size,
                state
              });
              assert.ok(html.includes(`data-blueprint-primitive="${primitive.id}"`), `${suite.id}/${primitive.id} failed to render`);
              for (const snippet of expectedSnippets[suite.id]) {
                assert.ok(html.includes(snippet), `${suite.id}/${primitive.id} should emit ${snippet}`);
              }
            }
          }
        }
      }
    }
  });
});
