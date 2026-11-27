import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  captureInputSchema,
  exploreInputSchema,
  extractInputSchema,
  initInputSchema,
  promoteInputSchema,
  queryInputSchema,
  restoreInputSchema,
  serveInputSchema,
  validateInputSchema,
  validateOutputSchema
} from '../../src/mcp/schemas';
import { BLUEPRINT_MCP_TOOL_NAMES, createBlueprintMcpServer } from '../../src/mcp/create-server';

describe('Blueprint MCP typed contract', () => {
  it('publishes the seven parity tools plus bounded exploration and history mutations', async () => {
    assert.deepEqual(BLUEPRINT_MCP_TOOL_NAMES, [
      'init',
      'inspo',
      'validate',
      'migrate',
      'index',
      'query',
      'extract',
      'capture',
      'serve',
      'selection',
      'explore',
      'promote',
      'restore'
    ]);
    const server = createBlueprintMcpServer();
    await server.close();
  });

  it('applies defaults without accepting unknown fields', () => {
    assert.deepEqual(initInputSchema.parse({ projectId: 'app', name: 'App', out: 'design/blueprint' }), {
      projectId: 'app',
      name: 'App',
      out: 'design/blueprint',
      force: false
    });
    assert.equal(validateInputSchema.parse({ project: 'design/blueprint' }).mode, 'baseline');
    assert.equal(extractInputSchema.parse({ project: 'design/blueprint', boundary: 'screen:home' }).mode, 'focused');
    assert.deepEqual(serveInputSchema.parse({}), { project: 'design/blueprint' });
    assert.equal(validateInputSchema.safeParse({ project: 'design/blueprint', surprise: true }).success, false);
  });

  it('models query variants as a strict discriminated union', () => {
    for (const query of [
      { type: 'show', boundary: 'screen:home' },
      { type: 'uses', boundary: 'screen:home' },
      { type: 'used-by', boundary: 'primitive:button' },
      { type: 'sections', screen: 'home' },
      { type: 'prototype-only' },
      { type: 'explorations', screenId: 'home', lifecycle: 'active' },
      { type: 'exploration', explorationId: 'home-layout' },
      { type: 'history', screenId: 'home' },
      { type: 'history-version', screenId: 'home', version: 1 }
    ]) {
      assert.equal(queryInputSchema.safeParse({ project: 'design/blueprint', query }).success, true);
    }
    assert.equal(queryInputSchema.safeParse({ project: 'design/blueprint', query: { type: 'sections', boundary: 'screen:home' } }).success, false);
    assert.equal(queryInputSchema.safeParse({ project: 'design/blueprint', query: { type: 'show', boundary: 'home' } }).success, false);
    assert.equal(queryInputSchema.safeParse({ project: 'design/blueprint', query: { type: 'prototype-only', boundary: 'screen:home' } }).success, false);
  });

  it('keeps exploration effects in strict create/archive and compare-and-swap contracts', () => {
    assert.equal(exploreInputSchema.safeParse({
      project: 'design/blueprint',
      operation: {
        type: 'create',
        screenId: 'home',
        state: 'initial',
        framePresetId: 'phone',
        title: 'Home layout',
        intent: 'Compare the hero treatment',
        candidateLabels: ['A', 'B', 'C']
      }
    }).success, true);
    assert.equal(exploreInputSchema.safeParse({
      project: 'design/blueprint',
      operation: { type: 'archive', explorationId: 'home-layout' }
    }).success, true);
    assert.equal(exploreInputSchema.safeParse({
      project: 'design/blueprint',
      operation: { type: 'archive', explorationId: 'home-layout', deleteSources: true }
    }).success, false);

    const digest = 'a'.repeat(64);
    assert.equal(promoteInputSchema.safeParse({
      project: 'design/blueprint',
      explorationId: 'home-layout',
      candidateId: 'b',
      expectedBaseDigest: digest,
      expectedCurrentDigest: digest,
      expectedCandidateDigest: digest
    }).success, true);
    assert.equal(promoteInputSchema.safeParse({
      project: 'design/blueprint',
      explorationId: 'home-layout',
      candidateId: 'b',
      expectedBaseDigest: 'stale',
      expectedCurrentDigest: digest,
      expectedCandidateDigest: digest
    }).success, false);
    assert.equal(restoreInputSchema.safeParse({
      project: 'design/blueprint',
      screenId: 'home',
      version: 1,
      expectedCurrentDigest: digest,
      expectedVersionDigest: digest
    }).success, true);
    assert.equal(restoreInputSchema.safeParse({
      project: 'design/blueprint',
      screenId: 'home',
      version: 0,
      expectedCurrentDigest: digest,
      expectedVersionDigest: digest
    }).success, false);
  });

  it('requires capture to target a screen, component, or primitive and an explicit output path', () => {
    assert.equal(captureInputSchema.safeParse({
      project: 'design/blueprint',
      boundary: 'screen:home',
      state: 'initial',
      viewport: 'phone',
      out: '.blueprint-artifacts/home.png'
    }).success, true);
    assert.equal(captureInputSchema.safeParse({
      project: 'design/blueprint',
      boundary: 'primitive:button',
      variant: 'primary',
      out: '.blueprint-artifacts/button.png'
    }).success, true);
    assert.equal(captureInputSchema.safeParse({
      project: 'design/blueprint',
      boundary: 'primitive:button',
      variant: 'primary',
      width: 480,
      out: '.blueprint-artifacts/button.png'
    }).success, true);
    assert.equal(captureInputSchema.safeParse({
      project: 'design/blueprint',
      boundary: 'primitive:button',
      viewport: 'phone',
      width: 480,
      out: '.blueprint-artifacts/button.png'
    }).success, false);
    assert.equal(captureInputSchema.safeParse({
      project: 'design/blueprint',
      boundary: 'primitive:button',
      width: 120,
      out: '.blueprint-artifacts/button.png'
    }).success, false);
    assert.equal(captureInputSchema.safeParse({
      project: 'design/blueprint',
      boundary: 'token-group:color',
      out: '.blueprint-artifacts/color.png'
    }).success, false);
    assert.equal(captureInputSchema.safeParse({ project: 'design/blueprint', boundary: 'screen:home' }).success, false);
  });

  it('parses rendered audit inputs, rendered report output, and repeated-screen-markup hygiene advisories', () => {
    assert.deepEqual(validateInputSchema.parse({ project: 'design/blueprint' }), {
      project: 'design/blueprint',
      mode: 'baseline',
      rendered: false
    });
    assert.equal(validateInputSchema.safeParse({
      project: 'design/blueprint',
      mode: 'strict',
      rendered: true,
      boundary: 'primitive:button'
    }).success, true);
    assert.equal(validateInputSchema.safeParse({
      project: 'design/blueprint',
      rendered: true,
      boundary: 'section:home/hero'
    }).success, false);

    const parsed = validateOutputSchema.safeParse({
      command: 'validate',
      project: '/tmp/design/blueprint',
      projectId: 'starter-app',
      mode: 'baseline',
      ok: true,
      errors: [],
      diagnostics: [],
      findings: [],
      prose: [],
      hygiene: [
        {
          boundaryId: 'starter-app/screen/home',
          kind: 'screen',
          localId: 'home',
          rule: 'repeated-screen-markup',
          location: 'prototype/screens/home.html',
          subject: '<section> (8 nodes)',
          count: 3,
          total: 8,
          message: 'Extract repeated markup.'
        }
      ],
      rendered: {
        ok: true,
        projectId: 'starter-app',
        targetsAudited: 1,
        cacheHits: 0,
        errors: [],
        advisories: [],
        stressFindings: [],
        targets: []
      }
    });
    assert.equal(parsed.success, true);
  });
});
