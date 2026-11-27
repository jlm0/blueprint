import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer as createNetServer, type Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { Client, type CallToolResult, type Tool } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { BlueprintProjectSnapshot, BlueprintProjectSnapshotDelta } from '../../src/core/activity';
import { applyProjectBundleDelta } from '../../src/core/bundle-delta';
import { loadProjectFromFs } from '../../src/core/load';
import { BLUEPRINT_SCHEMA_VERSION } from '../../src/core/schema-version';
import type { BlueprintProjectBundle, LinkedProjectBundle } from '../../src/core/types';
import { serveBlueprint, type BlueprintServeHandle } from '../../src/mcp/operations';
import { loadValidatedProject } from '../../src/mcp/project-validation';
import { hashProjectAssets } from '../../src/mcp/project-validation-worker';
import { startServeServer } from '../../src/mcp/serve-server';
import { linkProjectAssets } from '../../src/mcp/serve-snapshot';

const projectRoot = process.cwd();
const mcpPath = path.join(projectRoot, 'dist/mcp/server.js');
const codexHookPath = path.join(projectRoot, 'dist/mcp/codex-activity-hook.js');
const miraRoot = 'fixtures/valid/mira-ai/design/blueprint';
const umbraRoot = 'fixtures/valid/umbra-gaming/design/blueprint';
const brokenRoot = 'fixtures/invalid/broken/design/blueprint';
const meridianRoot = 'fixtures/valid/meridian-finance/design/blueprint';
const toolNames = ['init', 'inspo', 'validate', 'migrate', 'index', 'query', 'extract', 'capture', 'serve', 'selection', 'explore', 'promote', 'restore'];

interface McpSession {
  client: Client;
  tools: Tool[];
  stderr: () => string;
  close: () => Promise<void>;
}

describe('Blueprint MCP and template governance', () => {
  before(() => {
    const build = run('npm', ['run', '--silent', 'build']);
    assert.equal(build.status, 0, build.stderr || build.stdout);
  });

  it('ships an MCP-only package surface with exact, strict, typed tool schemas', async () => {
    const packageJson = JSON.parse(await readFile('package.json', 'utf8')) as {
      bin?: Record<string, string>;
      exports?: Record<string, unknown>;
      scripts?: Record<string, string>;
      engines?: Record<string, string>;
    };

    assert.deepEqual(packageJson.bin, {
      'blueprint-mcp': './dist/mcp/server.js',
      'blueprint-codex-hook': './dist/mcp/codex-activity-hook.js'
    });
    assert.equal(packageJson.engines?.node, '>=20');
    assert.ok(packageJson.exports?.['.']);
    assert.equal(packageJson.scripts?.['build:cli'], undefined);
    assert.ok(packageJson.scripts?.['build:mcp']);
    assert.equal((await stat(mcpPath)).isFile(), true);
    assert.equal((await stat(codexHookPath)).isFile(), true);
    assert.equal((await stat(path.join(projectRoot, 'dist/site/index.html'))).isFile(), true);
    assert.equal(existsSync(path.join(projectRoot, 'dist/cli')), false);

    const session = await openSession(projectRoot, true);
    try {
      assert.equal(session.client.getProtocolEra(), 'modern');
      assert.deepEqual(session.tools.map(tool => tool.name), toolNames);
      for (const tool of session.tools) {
        assert.equal(tool.inputSchema.type, 'object');
        assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} input must reject unknown fields`);
        assert.ok(tool.outputSchema, `${tool.name} must advertise an output schema`);
        assert.equal(tool.outputSchema?.$schema, 'https://json-schema.org/draft/2020-12/schema');
      }
      const query = session.tools.find(tool => tool.name === 'query');
      assert.ok(query);
      assert.match(JSON.stringify(query.inputSchema), /prototype-only/);
      assert.match(JSON.stringify(query.inputSchema), /used-by/);
      assert.match(JSON.stringify(query.inputSchema), /explorations/);
      assert.match(JSON.stringify(query.inputSchema), /history-version/);
      for (const toolName of ['explore', 'promote', 'restore']) {
        const tool = session.tools.find(candidate => candidate.name === toolName);
        assert.ok(tool);
        assert.deepEqual(tool.annotations, {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        });
      }
      assert.equal(session.stderr(), '');
    } finally {
      await session.close();
    }
  });

  it('supports the legacy MCP negotiation path without changing the tool contract', async () => {
    const session = await openSession(projectRoot, false);
    try {
      assert.equal(session.client.getProtocolEra(), 'legacy');
      assert.deepEqual(session.tools.map(tool => tool.name), toolNames);
      const result = await call(session, 'index', { project: miraRoot });
      assert.equal(result.command, 'index');
      assert.ok((result.results as Array<{ id: string }>).some(item => item.id === 'mira-ai/screen/workspace'));
    } finally {
      await session.close();
    }
  });

  it('initializes a safe sidecar, refuses force on a project, preserves unrelated files on force, and rewrites identity', async () => {
    await withTempDir(async tempDir => {
      const session = await openSession();
      try {
        const out = path.join(tempDir, 'app-a', 'design', 'blueprint');
        const output = await call(session, 'init', { projectId: 'app-a', name: 'App A', out });
        assert.equal(output.command, 'init');
        assert.deepEqual((output.files as string[]).sort(), ['AGENTS.md', 'brand', 'brand.json', 'components.json', 'manifest.json', 'primitives.json', 'prototype', 'screens.json', 'tokens.json']);

        const manifest = JSON.parse(await readFile(path.join(out, 'manifest.json'), 'utf8'));
        const tokens = JSON.parse(await readFile(path.join(out, 'tokens.json'), 'utf8'));
        const primitives = JSON.parse(await readFile(path.join(out, 'primitives.json'), 'utf8'));
        const components = JSON.parse(await readFile(path.join(out, 'components.json'), 'utf8'));
        const screens = JSON.parse(await readFile(path.join(out, 'screens.json'), 'utf8'));
        const brand = JSON.parse(await readFile(path.join(out, 'brand.json'), 'utf8'));
        assert.equal(manifest.project.id, 'app-a');
        assert.equal(manifest.project.name, 'App A');
        assert.equal(manifest.project.sourceRoot, normalize(out));
        assert.equal(tokens.projectId, 'app-a');
        assert.equal(primitives.projectId, 'app-a');
        assert.equal(components.projectId, 'app-a');
        assert.equal(screens.projectId, 'app-a');
        assert.equal(brand.projectId, 'app-a');
        assert.equal(brand.name, 'App A', 'init should name the brand after the app');
        assert.equal(JSON.stringify({ manifest, tokens, primitives, components, screens, brand }).includes('starter-app'), false);
        assert.deepEqual(screens.screens.map((screen: { id: string; sections: unknown[] }) => [screen.id, screen.sections.length]), [['home', 0], ['web-home', 0]]);

        const sentinel = path.join(out, 'keep.txt');
        await writeFile(sentinel, 'do not overwrite', 'utf8');
        const refused = await session.client.callTool({ name: 'init', arguments: { projectId: 'app-b', name: 'App B', out } });
        assertToolError(refused, /Destination is not empty/);
        assert.equal(await readFile(sentinel, 'utf8'), 'do not overwrite');

        const forcedOnProject = await session.client.callTool({ name: 'init', arguments: { projectId: 'app-b', name: 'App B', out, force: true } });
        assertToolError(forcedOnProject, /holds a Blueprint project/);
        assert.equal(JSON.parse(await readFile(path.join(out, 'manifest.json'), 'utf8')).project.id, 'app-a');

        const plainOut = path.join(tempDir, 'app-b', 'design', 'blueprint');
        await mkdir(plainOut, { recursive: true });
        const plainSentinel = path.join(plainOut, 'keep.txt');
        await writeFile(plainSentinel, 'do not overwrite', 'utf8');
        const forced = await call(session, 'init', { projectId: 'app-b', name: 'App B', out: plainOut, force: true });
        assert.equal(forced.projectId, 'app-b');
        assert.equal(await readFile(plainSentinel, 'utf8'), 'do not overwrite');
        assert.equal(JSON.parse(await readFile(path.join(plainOut, 'manifest.json'), 'utf8')).project.id, 'app-b');
      } finally {
        await session.close();
      }
    });
  });

  it('preserves validate, index, every query variant, and focused/deep extraction behavior', async () => {
    await withTempDir(async tempDir => {
      const session = await openSession();
      try {
        const validationOut = path.join(tempDir, 'validation.json');
        const validation = await call(session, 'validate', { project: miraRoot, out: validationOut });
        assert.equal(validation.ok, true);
        assert.equal(JSON.parse(await readFile(validationOut, 'utf8')).ok, true);

        const strict = await call(session, 'validate', { project: meridianRoot, mode: 'strict' });
        assert.equal(strict.mode, 'strict');
        assert.equal(strict.ok, true);
        assert.deepEqual(strict.findings, []);

        const broken = structured(await session.client.callTool({ name: 'validate', arguments: { project: brokenRoot } }));
        const findings = broken.findings as Array<{ rule: string; kind: string; localId: string; location: string }>;
        assert.ok(findings.some(finding => finding.rule === 'local-value' && finding.kind === 'screen' && finding.location.endsWith('.css')));
        assert.ok(findings.some(finding => finding.rule === 'native-control' && /\.html:\d+$/.test(finding.location)));

        const blocked = await session.client.callTool({ name: 'validate', arguments: { project: miraRoot, mode: 'readiness' } });
        assert.equal(blocked.isError, true);
        const blockedOutput = structured(blocked);
        assert.equal(blockedOutput.ok, false);
        assert.equal((blockedOutput.readiness as { tier: string }).tier, 'blocked');

        const index = await call(session, 'index', { project: miraRoot });
        assert.ok((index.results as Array<{ id: string }>).some(item => item.id === 'mira-ai/screen/workspace'));
        assert.deepEqual(
          (index.pages as Array<{ id: string; screens: string[] }>).map(page => [page.id, page.screens]),
          [['web', ['workspace']], ['mobile', ['chat']]]
        );
        assert.deepEqual(
          (index.componentGroups as Array<{ id: string; components: string[] }>).map(group => [group.id, group.components]),
          [['conversation', ['composer', 'prompt-card']], ['answers', ['insight-chart', 'source-item']]]
        );

        const show = await call(session, 'query', { project: miraRoot, query: { type: 'show', boundary: 'screen:workspace' } });
        assert.equal(show.id, 'mira-ai/screen/workspace');
        const uses = await call(session, 'query', { project: miraRoot, query: { type: 'uses', boundary: 'screen:workspace' } });
        assert.ok((uses.results as Array<{ localId: string }>).some(item => item.localId === 'button'));
        const usedBy = await call(session, 'query', { project: miraRoot, query: { type: 'used-by', boundary: 'primitive:button' } });
        assert.ok((usedBy.results as unknown[]).length > 0);
        const sections = await call(session, 'query', { project: miraRoot, query: { type: 'sections', screen: 'workspace' } });
        assert.equal((sections.results as unknown[]).length, 6);
        const prototypeOnly = await call(session, 'query', { project: miraRoot, query: { type: 'prototype-only' } });
        assert.ok(Array.isArray(prototypeOnly.results));

        const focusedOut = path.join(tempDir, 'focused.json');
        await call(session, 'extract', { project: miraRoot, boundary: 'screen:workspace', out: focusedOut });
        const focused = await call(session, 'extract', { project: miraRoot, boundary: 'screen:workspace' });
        assert.equal(focused.id, 'mira-ai/screen/workspace');
        assert.equal('boundaries' in focused, false);
        assert.deepEqual(JSON.parse(await readFile(focusedOut, 'utf8')), focused);

        const deep = await call(session, 'extract', { project: miraRoot, boundary: 'section:workspace/thread-header', mode: 'deep' });
        assert.equal((deep.extraction as { mode: string }).mode, 'deep');
        assert.ok((deep.boundaries as unknown[]).length > 1);
        assert.ok((deep.resolvedTokens as unknown[]).length > 0);
        assert.equal('brand' in deep, false);

        const brandedDeep = await call(session, 'extract', { project: meridianRoot, boundary: 'screen:home', mode: 'deep' });
        assert.equal((brandedDeep.brand as { name: string }).name, 'Meridian');
        const project = await call(session, 'query', { project: meridianRoot, query: { type: 'show', boundary: 'project:root' } });
        assert.equal((project.data as { brand: { name: string } }).brand.name, 'Meridian');
      } finally {
        await session.close();
      }
    });
  });

  it('creates, queries, archives, serves, promotes, and restores persistent explorations and history', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(umbraRoot, projectCopy, { recursive: true });
      const session = await openSession();
      try {
        const created = await call(session, 'explore', {
          project: projectCopy,
          operation: {
            type: 'create',
            id: 'launch-hero',
            screenId: 'launch',
            state: 'default',
            framePresetId: 'desktop-web-page',
            title: 'Launch hero',
            intent: 'Compare three hero directions without changing the canonical canvas.',
            candidateLabels: ['A', 'B', 'C']
          }
        });
        assert.equal(created.command, 'explore');
        assert.equal(created.operation, 'create');
        const createdExploration = created.exploration as {
          id: string;
          lifecycle: string;
          target: { baseDigest: string };
          candidates: Array<{ id: string; prototype: { source: string } }>;
        };
        assert.equal(createdExploration.id, 'launch-hero');
        assert.equal(createdExploration.lifecycle, 'active');
        assert.match(createdExploration.target.baseDigest, /^[a-f0-9]{64}$/);
        assert.deepEqual(createdExploration.candidates.map(candidate => candidate.id), ['a', 'b', 'c']);
        assert.equal(existsSync(path.join(projectCopy, 'explorations.json')), false);
        assert.equal((await stat(path.join(projectCopy, 'explorations', 'launch-hero.json'))).isFile(), true);
        for (const candidate of createdExploration.candidates) {
          assert.equal((await stat(path.join(projectCopy, candidate.prototype.source))).isFile(), true);
        }

        const listed = await call(session, 'query', {
          project: projectCopy,
          query: { type: 'explorations', screenId: 'launch', lifecycle: 'active' }
        });
        assert.equal((listed.results as Array<{ id: string }>)[0]?.id, 'launch-hero');
        const inspected = await call(session, 'query', {
          project: projectCopy,
          query: { type: 'exploration', explorationId: 'launch-hero' }
        });
        const inspection = (inspected.results as Array<{
          exploration: { target: { baseDigest: string } };
          currentDigest: string;
          candidateDigests: Record<string, string>;
        }>)[0];
        assert.ok(inspection);
        assert.match(inspection.currentDigest, /^[a-f0-9]{64}$/);
        assert.match(inspection.candidateDigests.b ?? '', /^[a-f0-9]{64}$/);

        const served = await call(session, 'serve', {
          project: projectCopy,
          port: 0,
          explorationId: 'launch-hero'
        });
        const servedUrl = new URL(served.url as string);
        assert.equal(servedUrl.searchParams.get('board'), 'screens');
        assert.equal(servedUrl.searchParams.get('exploration'), 'launch-hero');
        assert.deepEqual(served.selection, {
          kind: 'exploration',
          explorationId: 'launch-hero',
          screenId: 'launch'
        });

        const focused = await call(session, 'serve', { project: projectCopy, port: 0, focus: 'screen:launch' });
        const focusedUrl = new URL(focused.url as string);
        assert.equal(focused.focus, 'screen:launch');
        assert.equal(focusedUrl.origin, servedUrl.origin, 'focus links reuse the running project runtime');
        assert.deepEqual(Object.fromEntries(focusedUrl.searchParams), { board: 'screens', page: 'landing', screen: 'launch' });
        const component = new URL((await call(session, 'serve', { project: projectCopy, port: 0, focus: 'component:edition-card' })).url as string);
        assert.deepEqual(Object.fromEntries(component.searchParams), { board: 'primitives', section: 'components', item: 'edition-card' });
        const conflicting = await session.client.callTool({
          name: 'serve',
          arguments: { project: projectCopy, port: 0, explorationId: 'launch-hero', focus: 'screen:launch' }
        });
        assert.equal(conflicting.isError, true);
        const missing = await session.client.callTool({ name: 'serve', arguments: { project: projectCopy, port: 0, focus: 'component:missing' } });
        assert.equal(missing.isError, true);

        const screensPath = path.join(projectCopy, 'screens.json');
        const explorationRecordPath = path.join(projectCopy, 'explorations', 'launch-hero.json');
        const canonicalSourcePath = path.join(projectCopy, 'prototype/screens/launch.html');
        const beforeStale = {
          screens: await readFile(screensPath),
          exploration: await readFile(explorationRecordPath),
          canonical: await readFile(canonicalSourcePath)
        };
        const stale = await session.client.callTool({
          name: 'promote',
          arguments: {
            project: projectCopy,
            explorationId: 'launch-hero',
            candidateId: 'b',
            expectedBaseDigest: inspection.exploration.target.baseDigest,
            expectedCurrentDigest: inspection.currentDigest,
            expectedCandidateDigest: '0'.repeat(64)
          }
        });
        assertToolError(stale, /expectedCandidateDigest|digest mismatch/i);
        assert.deepEqual(await readFile(screensPath), beforeStale.screens);
        assert.deepEqual(await readFile(explorationRecordPath), beforeStale.exploration);
        assert.deepEqual(await readFile(canonicalSourcePath), beforeStale.canonical);

        const promoted = await call(session, 'promote', {
          project: projectCopy,
          explorationId: 'launch-hero',
          candidateId: 'b',
          expectedBaseDigest: inspection.exploration.target.baseDigest,
          expectedCurrentDigest: inspection.currentDigest,
          expectedCandidateDigest: inspection.candidateDigests.b
        });
        assert.equal((promoted.promotedScreen as { id: string }).id, 'launch');
        assert.equal('version' in (promoted.promotedScreen as object), false);
        assert.equal((promoted.historicalVersion as { version: number }).version, 1);
        assert.equal((promoted.exploration as { lifecycle: string }).lifecycle, 'promoted');
        assert.equal((promoted.exploration as { selectedCandidateId: string }).selectedCandidateId, 'b');
        const persistedScreens = JSON.parse(await readFile(screensPath, 'utf8')) as {
          screens: Array<{ id: string; version?: number }>;
        };
        assert.equal(persistedScreens.screens.filter(screen => screen.id === 'launch').length, 1);
        assert.equal(persistedScreens.screens.some(screen => screen.id !== 'launch' && screen.version === 1), false);
        assert.equal((await stat(path.join(projectCopy, 'history', 'launch-v1.json'))).isFile(), true);
        assert.equal((await stat(path.join(projectCopy, createdExploration.candidates[1]!.prototype.source))).isFile(), true);

        const historyList = await call(session, 'query', {
          project: projectCopy,
          query: { type: 'history', screenId: 'launch' }
        });
        assert.deepEqual((historyList.results as Array<{ version: number }>).map(entry => entry.version), [1]);
        const historyInspection = await call(session, 'query', {
          project: projectCopy,
          query: { type: 'history-version', screenId: 'launch', version: 1 }
        });
        const versionInspection = (historyInspection.results as Array<{
          currentDigest: string;
          versionDigest: string;
        }>)[0];
        assert.ok(versionInspection);
        const restored = await call(session, 'restore', {
          project: projectCopy,
          screenId: 'launch',
          version: 1,
          expectedCurrentDigest: versionInspection.currentDigest,
          expectedVersionDigest: versionInspection.versionDigest
        });
        assert.equal(restored.restoredFromVersion, 1);
        assert.equal((restored.historicalVersion as { version: number }).version, 2);
        assert.equal((await stat(path.join(projectCopy, 'history', 'launch-v2.json'))).isFile(), true);

        const repeated = await session.client.callTool({
          name: 'promote',
          arguments: {
            project: projectCopy,
            explorationId: 'launch-hero',
            candidateId: 'b',
            expectedBaseDigest: inspection.exploration.target.baseDigest,
            expectedCurrentDigest: inspection.currentDigest,
            expectedCandidateDigest: inspection.candidateDigests.b
          }
        });
        assertToolError(repeated, /must be active/i);

        const second = await call(session, 'explore', {
          project: projectCopy,
          operation: {
            type: 'create',
            id: 'launch-wording',
            screenId: 'launch',
            state: 'default',
            framePresetId: 'desktop-web-page',
            title: 'Launch copy',
            intent: 'Save two copy directions for later review.',
            candidateLabels: ['Short', 'Warm']
          }
        });
        const archived = await call(session, 'explore', {
          project: projectCopy,
          operation: { type: 'archive', explorationId: 'launch-wording' }
        });
        assert.equal((archived.exploration as { lifecycle: string }).lifecycle, 'archived');
        const secondSource = ((second.exploration as {
          candidates: Array<{ prototype: { source: string } }>;
        }).candidates[0]?.prototype.source) ?? '';
        assert.equal((await stat(path.join(projectCopy, secondSource))).isFile(), true);
      } finally {
        await session.close();
      }
    });
  });

  it('rejects an unknown exploration before opening its requested review listener', async () => {
    const available = await occupyPort(0);
    const address = available.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;
    await closeNetServer(available);
    const session = await openSession();
    try {
      const missing = await session.client.callTool({
        name: 'serve',
        arguments: { project: umbraRoot, port, explorationId: 'missing-exploration' }
      });
      assertToolError(missing, /exploration.*does not exist/i);
      const stillAvailable = await occupyPort(port);
      await closeNetServer(stillAvailable);
    } finally {
      await session.close();
    }
  });

  it('returns domain and schema failures as tool errors while unknown tools remain protocol errors', async () => {
    const session = await openSession();
    try {
      const missing = await session.client.callTool({ name: 'query', arguments: { project: miraRoot, query: { type: 'show', boundary: 'screen:missing' } } });
      assertToolError(missing, /not found|unknown/i);
      const invalidQuery = await session.client.callTool({ name: 'query', arguments: { project: miraRoot, query: { type: 'sections', boundary: 'screen:workspace' } } });
      assertToolError(invalidQuery, /input validation error|invalid/i);
      const invalidCapture = await session.client.callTool({ name: 'capture', arguments: { project: miraRoot, boundary: 'token-group:color', out: 'color.png' } });
      assertToolError(invalidCapture, /input validation error|screen/i);
      await assert.rejects(session.client.callTool({ name: 'missing-tool', arguments: {} }), /not found|unknown|missing-tool/i);
    } finally {
      await session.close();
    }
  });

  it('captures declared source-focused state/viewport PNGs from the compiled prototype document through stdio MCP', async () => {
    await withTempDir(async tempDir => {
      const session = await openSession();
      try {
        const focusedOut = path.join(tempDir, 'chat-phone.png');
        const focused = await call(session, 'capture', {
          project: miraRoot,
          boundary: 'screen:chat',
          state: 'empty',
          viewport: 'phone',
          out: focusedOut
        });
        assert.deepEqual(focused.dimensions, { width: 393, height: 852 });
        assert.equal(focused.state, 'empty');
        assert.equal(focused.viewport, 'phone');
        assert.equal((focused.source as { editorChrome: boolean }).editorChrome, false);
        assert.equal((focused.source as { captureTarget: string }).captureTarget, 'compiled-prototype-document');
        const focusedPng = await readFile(focusedOut);
        assert.equal(focusedPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(focusedPng.readUInt32BE(16), 393);
        assert.equal(focusedPng.readUInt32BE(20), 852);

        const buttonOut = path.join(tempDir, 'button.png');
        const button = await call(session, 'capture', {
          project: miraRoot,
          boundary: 'primitive:button',
          state: 'normal',
          variant: 'secondary',
          out: buttonOut
        });
        const buttonSize = button.dimensions as { width: number; height: number };
        assert.equal(button.boundary, 'mira-ai/primitive/button');
        assert.equal(button.variant, 'secondary');
        assert.ok(buttonSize.width < 400 && buttonSize.height < 120, `a button capture should crop to the button, got ${JSON.stringify(buttonSize)}`);
        const buttonPng = await readFile(buttonOut);
        assert.equal(buttonPng.readUInt32BE(16), buttonSize.width);
        assert.equal(buttonPng.readUInt32BE(20), buttonSize.height);

        const composer = await call(session, 'capture', { project: miraRoot, boundary: 'component:composer', viewport: 'phone', out: path.join(tempDir, 'composer.png') });
        assert.equal(composer.viewport, 'phone');
        assert.ok((composer.dimensions as { width: number }).width <= 393);
        assert.ok((composer.source as { observedBoundaryIds: string[] }).observedBoundaryIds.length > 0);

        const undeclared = await session.client.callTool({
          name: 'capture',
          arguments: { project: miraRoot, boundary: 'component:composer', variant: 'secondary', out: path.join(tempDir, 'bad.png') }
        });
        assertToolError(undeclared, /component "composer" does not declare variant "secondary"; it declares "default"/);
      } finally {
        await session.close();
      }
    });
  });

  it('streams Codex focus, applies file changes live, retains last-good content, and closes listeners with the MCP session', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.name = 'Serve Copy';
      manifest.project.sourceRoot = normalize(projectCopy);
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      const session = await openSession(tempDir);
      let url = '';
      try {
        const served = await call(session, 'serve', { port: 0 });
        url = served.url as string;
        assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
          const response = await fetch(url);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
          assert.match(await response.text(), /window\.__BLUEPRINT_PROJECT_BUNDLE__/);
          const liveSnapshot = await (await fetch(new URL('/__blueprint/project', url))).json() as {
            version?: number;
            bundle?: { manifest?: { project?: { name?: string } } };
          };
          assert.equal(liveSnapshot.version, 1);
          assert.equal(liveSnapshot.bundle?.manifest?.project?.name, 'Serve Copy');

        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          await page.goto(`${url}?board=screens`);
          assert.equal(await servedProjectName(page), 'Serve Copy');
          await page.evaluate(() => {
            (window as Window & { __BLUEPRINT_STABLE_DOCUMENT__?: string }).__BLUEPRINT_STABLE_DOCUMENT__ = 'same-document';
          });
          const rejectedActivity = await fetch(new URL('/__blueprint/agent-activity', url), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
          });
          assert.equal(rejectedActivity.status, 403);

          await runCodexHook(tempDir, {
            session_id: 'thread-live-focus',
            turn_id: 'turn-live-focus',
            cwd: tempDir,
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__blueprint__query',
            tool_use_id: 'tool-live-focus',
            tool_input: {
              project: 'design/blueprint',
              query: { type: 'show', boundary: 'screen:workspace' }
            }
          });
          await page.locator('[data-boundary-id="mira-ai/screen/workspace"].bp-chrome-agent-focus').first().waitFor();
          assert.equal(await page.locator('.board-screens').getAttribute('hidden'), null);
          assert.match(await page.locator('.bp-chrome-agent-status').innerText(), /Codex is looking at Workspace/);

          await runCodexHook(tempDir, {
            session_id: 'thread-live-focus',
            turn_id: 'turn-live-focus',
            cwd: tempDir,
            hook_event_name: 'PreToolUse',
            tool_name: 'functions.exec',
            tool_use_id: 'tool-live-button-focus',
            tool_input: `await tools.apply_patch("*** Update File: design/blueprint/prototype/primitives/button.css")`
          });
          await page.locator('.bp-chrome-agent-frame-focus[data-focus-boundary-ids~="mira-ai/primitive/button"] .bp-chrome-agent-frame-focus-box').first().waitFor();
          const buttonFocus = await page.evaluate(() => {
            const layer = document.querySelector<HTMLElement>('.bp-chrome-agent-frame-focus');
            const frame = layer?.parentElement?.querySelector<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)');
            const box = layer?.querySelector<HTMLElement>('.bp-chrome-agent-frame-focus-box');
            return {
              frameUnchanged: (frame?.shadowRoot?.innerHTML.includes('data-blueprint-agent-focus') ?? true) === false,
              width: box ? parseFloat(box.style.width) : 0,
              height: box ? parseFloat(box.style.height) : 0
            };
          });
          assert.equal(buttonFocus.frameUnchanged, true);
          assert.ok(buttonFocus.width > 0 && buttonFocus.height > 0);
          assert.equal(await page.locator('.board-screens').getAttribute('hidden'), null);
          assert.equal(await page.locator('.bp-chrome-agent-status-mark .bp-chrome-agent-status-dot').count(), 9);
          await runCodexHook(tempDir, {
            session_id: 'thread-live-focus',
            turn_id: 'turn-live-focus',
            cwd: tempDir,
            hook_event_name: 'PostToolUse',
            tool_name: 'functions.exec',
            tool_use_id: 'tool-live-button-focus',
            tool_input: `await tools.apply_patch("*** Update File: design/blueprint/prototype/primitives/button.css")`,
            tool_response: { isError: false }
          });
          await page.locator('.bp-chrome-agent-status[data-phase="thinking"]').waitFor();
          assert.match(await page.locator('.bp-chrome-agent-status').innerText(), /Codex is reviewing Button/);

          await runCodexHook(tempDir, {
            session_id: 'thread-live-focus',
            turn_id: 'turn-live-section-focus',
            cwd: tempDir,
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__blueprint__query',
            tool_use_id: 'tool-live-section-focus',
            tool_input: {
              project: 'design/blueprint',
              query: { type: 'show', boundary: 'section:workspace/thread-header' }
            }
          });
          await page.locator('.bp-chrome-agent-frame-focus[data-focus-boundary-ids~="mira-ai/section/workspace/thread-header"] .bp-chrome-agent-frame-focus-box').first().waitFor();
          assert.equal(await page.locator('.bp-chrome-agent-frame-focus-box').count(), 2);

          await runCodexHook(tempDir, {
            session_id: 'thread-live-focus',
            turn_id: 'turn-live-multi-focus',
            cwd: tempDir,
            hook_event_name: 'PreToolUse',
            tool_name: 'functions.exec',
            tool_use_id: 'tool-live-multi-focus',
            tool_input: `await tools.apply_patch("*** Update File: design/blueprint/prototype/primitives/button.css\n*** Update File: design/blueprint/prototype/primitives/badge.css")`
          });
          const multiFocus = page.locator('.bp-chrome-agent-frame-focus[data-focus-boundary-ids~="mira-ai/primitive/button"][data-focus-boundary-ids~="mira-ai/primitive/badge"]');
          await multiFocus.locator('.bp-chrome-agent-frame-focus-box').first().waitFor();
          assert.ok(await multiFocus.locator('.bp-chrome-agent-frame-focus-box').count() >= 2);
          assert.match(await page.locator('.bp-chrome-agent-status').innerText(), /Codex is looking at (Button and Badge|Badge and Button)/);

          await page.locator('#viewport').dispatchEvent('wheel', {
            deltaY: -320,
            clientX: 620,
            clientY: 420
          });
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
          const preservedTransform = await page.locator('#world').getAttribute('style');
          const screenCssPath = path.join(projectCopy, 'prototype/screens/workspace.css');
          await writeFile(screenCssPath, `${await readFile(screenCssPath, 'utf8')}\n[data-blueprint-screen="workspace"] { --blueprint-live-test: 1; }\n`, 'utf8');
          await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)')]
            .some(surface => {
              const css = [...(surface.shadowRoot?.adoptedStyleSheets ?? [])]
                .flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText))
                .join('\n');
              return css.includes('blueprint-live-test') || (surface.shadowRoot?.innerHTML.includes('blueprint-live-test') ?? false);
            }));
          await page.locator('[data-boundary-id="mira-ai/screen/workspace"].bp-chrome-agent-focus').first().waitFor();

          await page.evaluate(() => {
            const status = document.querySelector<HTMLElement>('.bp-chrome-agent-status');
            const record = window as Window & { __BLUEPRINT_COMPLETE_SAW_EDIT__?: boolean };
            new MutationObserver(() => {
              if (status?.dataset.phase !== 'complete' || record.__BLUEPRINT_COMPLETE_SAW_EDIT__ !== undefined) return;
              record.__BLUEPRINT_COMPLETE_SAW_EDIT__ = [...document.querySelectorAll<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)')]
                .some(surface => {
                  const css = [...(surface.shadowRoot?.adoptedStyleSheets ?? [])]
                    .flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText))
                    .join('\n');
                  return css.includes('blueprint-complete-test') || (surface.shadowRoot?.innerHTML.includes('blueprint-complete-test') ?? false);
                });
            }).observe(status!, { attributes: true, attributeFilter: ['data-phase'] });
          });
          const editPatch = `await tools.apply_patch("*** Update File: design/blueprint/prototype/screens/workspace.css")`;
          await runCodexHook(tempDir, {
            session_id: 'thread-live-focus',
            turn_id: 'turn-live-complete',
            cwd: tempDir,
            hook_event_name: 'PreToolUse',
            tool_name: 'functions.exec',
            tool_use_id: 'tool-live-complete',
            tool_input: editPatch
          });
          await writeFile(screenCssPath, `${await readFile(screenCssPath, 'utf8')}\n[data-blueprint-screen="workspace"] { --blueprint-complete-test: 1; }\n`, 'utf8');
          await runCodexHook(tempDir, {
            session_id: 'thread-live-focus',
            turn_id: 'turn-live-complete',
            cwd: tempDir,
            hook_event_name: 'PostToolUse',
            tool_name: 'functions.exec',
            tool_use_id: 'tool-live-complete',
            tool_input: editPatch,
            tool_response: { isError: false }
          });
          await page.waitForFunction(() => (
            window as Window & { __BLUEPRINT_COMPLETE_SAW_EDIT__?: boolean }
          ).__BLUEPRINT_COMPLETE_SAW_EDIT__ !== undefined);
          assert.equal(await page.evaluate(() => (
            window as Window & { __BLUEPRINT_COMPLETE_SAW_EDIT__?: boolean }
          ).__BLUEPRINT_COMPLETE_SAW_EDIT__), true);
          assert.equal(await page.locator('#world').getAttribute('style'), preservedTransform);
          assert.equal(await page.evaluate(() => (
            window as Window & { __BLUEPRINT_STABLE_DOCUMENT__?: string }
          ).__BLUEPRINT_STABLE_DOCUMENT__), 'same-document');

          manifest.project.name = 'Serve Refreshed </script> Name';
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
          const refreshedHtml = await (await fetch(url)).text();
          assert.equal(refreshedHtml.includes('Serve Refreshed </script>'), false);
          await assertEventuallyServedProjectName(page, manifest.project.name);
          assert.equal(await page.evaluate(() => (
            window as Window & { __BLUEPRINT_STABLE_DOCUMENT__?: string }
          ).__BLUEPRINT_STABLE_DOCUMENT__), 'same-document');
          assert.equal(await page.locator('#world').getAttribute('style'), preservedTransform);
          await writeFile(manifestPath, '{ "project": ', 'utf8');
          await page.locator('.bp-chrome-agent-status[data-phase="waiting"]').waitFor();
          assert.equal(await servedProjectName(page), manifest.project.name);
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
          await assertEventuallyServedProjectName(page, manifest.project.name);
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
      await assertEventuallyUnreachable(url);
    });
  });

  it('shows complete only after a hand edit that no file event reports reaches the frames', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const server = await startServeServer(projectCopy, 0, undefined, loadValidatedProject, { watch: () => () => undefined });
      try {
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          await page.goto(`${server.url}?board=screens`);
          await page.locator('[data-board-root="screens"] .canonical-prototype-surface[data-blueprint-ready="true"]').first().waitFor({ timeout: 20_000 });
          await page.evaluate(() => {
            const status = document.querySelector<HTMLElement>('.bp-chrome-agent-status');
            const record = window as Window & { __BLUEPRINT_COMPLETE_SAW_EDIT__?: boolean };
            new MutationObserver(() => {
              if (status?.dataset.phase !== 'complete' || record.__BLUEPRINT_COMPLETE_SAW_EDIT__ !== undefined) return;
              record.__BLUEPRINT_COMPLETE_SAW_EDIT__ = [...document.querySelectorAll<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)')]
                .some(surface => {
                  const css = [...(surface.shadowRoot?.adoptedStyleSheets ?? [])]
                    .flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText))
                    .join('\n');
                  return css.includes('blueprint-unwatched-test') || (surface.shadowRoot?.innerHTML.includes('blueprint-unwatched-test') ?? false);
                });
            }).observe(status!, { attributes: true, attributeFilter: ['data-phase'] });
          });
          const screenCssPath = path.join(projectCopy, 'prototype/screens/workspace.css');
          const hook = {
            session_id: 'thread-unwatched',
            turn_id: 'turn-unwatched',
            cwd: tempDir,
            tool_name: 'functions.exec',
            tool_use_id: 'tool-unwatched',
            tool_input: `await tools.apply_patch("*** Update File: design/blueprint/prototype/screens/workspace.css")`
          };
          await runCodexHook(tempDir, { ...hook, hook_event_name: 'PreToolUse' });
          await writeFile(screenCssPath, `${await readFile(screenCssPath, 'utf8')}\n[data-blueprint-screen="workspace"] { --blueprint-unwatched-test: 1; }\n`, 'utf8');
          await runCodexHook(tempDir, { ...hook, hook_event_name: 'PostToolUse', tool_response: { isError: false } });
          await page.waitForFunction(() => (
            window as Window & { __BLUEPRINT_COMPLETE_SAW_EDIT__?: boolean }
          ).__BLUEPRINT_COMPLETE_SAW_EDIT__ !== undefined, undefined, { timeout: 20_000 });
          assert.equal(await page.evaluate(() => (
            window as Window & { __BLUEPRINT_COMPLETE_SAW_EDIT__?: boolean }
          ).__BLUEPRINT_COMPLETE_SAW_EDIT__), true, 'The status read complete before the hand edit reached the frames.');
        } finally {
          await browser.close();
        }
      } finally {
        await server.close();
      }
    });
  });

  it('shows the agent tool again when a queued apply finds the revision that the canvas already shows', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const server = await startServeServer(projectCopy, 0, undefined, loadValidatedProject);
      try {
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          let snapshotRequests = 0;
          let firstRequestArrived: () => void = () => undefined;
          let releaseFirstRequest: () => void = () => undefined;
          const firstRequestHeld = new Promise<void>(resolve => { firstRequestArrived = resolve; });
          const firstRequestReleased = new Promise<void>(resolve => { releaseFirstRequest = resolve; });
          await page.route('**/__blueprint/project?**', async route => {
            snapshotRequests += 1;
            if (snapshotRequests === 1) {
              firstRequestArrived();
              await firstRequestReleased;
            }
            await route.continue();
          });
          await page.goto(`${server.url}?board=screens`);
          await page.locator('[data-board-root="screens"] .canonical-prototype-surface[data-blueprint-ready="true"]').first().waitFor({ timeout: 20_000 });
          await page.evaluate(() => {
            const record = window as Window & { __BLUEPRINT_TEST_EVENTS__?: number };
            record.__BLUEPRINT_TEST_EVENTS__ = 0;
            new EventSource(window.__BLUEPRINT_LIVE_RUNTIME__!.eventsPath).addEventListener('project-changed', () => {
              record.__BLUEPRINT_TEST_EVENTS__! += 1;
            });
          });
          const hook = {
            session_id: 'thread-held-apply',
            turn_id: 'turn-held-apply',
            cwd: tempDir,
            tool_name: 'functions.exec',
            tool_use_id: 'tool-held-apply',
            tool_input: `await tools.apply_patch("*** Update File: design/blueprint/prototype/screens/workspace.css")`
          };
          await runCodexHook(tempDir, { ...hook, hook_event_name: 'PreToolUse' });
          await page.locator('.bp-chrome-agent-status[data-phase="working"]').waitFor();

          const screenCssPath = path.join(projectCopy, 'prototype/screens/workspace.css');
          let revision = server.latestProject!().revision;
          for (let edit = 1; edit <= 3; edit += 1) {
            await writeFile(screenCssPath, `${await readFile(screenCssPath, 'utf8')}\n[data-blueprint-screen="workspace"] { --blueprint-held-apply-${edit}: 1; }\n`, 'utf8');
            revision = await publishedRevisionAfter(server, revision);
            if (edit === 1) await firstRequestHeld;
          }
          await page.waitForFunction(() => (window as Window & { __BLUEPRINT_TEST_EVENTS__?: number }).__BLUEPRINT_TEST_EVENTS__ === 3);
          releaseFirstRequest();

          await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)')]
            .some(surface => {
              const css = [...(surface.shadowRoot?.adoptedStyleSheets ?? [])]
                .flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText))
                .join('\n');
              return css.includes('blueprint-held-apply-3') || (surface.shadowRoot?.innerHTML.includes('blueprint-held-apply-3') ?? false);
            }), undefined, { timeout: 20_000 });
          await page.waitForFunction(() => document.querySelector<HTMLElement>('.bp-chrome-changes')?.dataset.marks !== 'pending', undefined, { timeout: 20_000 });
          assert.equal(snapshotRequests, 2, 'The second event must fetch the revision that the first apply already shows, or this test proves nothing.');
          assert.equal(await page.locator('.bp-chrome-agent-status').getAttribute('data-phase'), 'working');
        } finally {
          await browser.close();
        }
      } finally {
        await server.close();
      }
    });
  });

  it('keeps live edits and the page load working when a CSS comment holds a font rule that does not decode', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const server = await startServeServer(projectCopy, 0, undefined, loadValidatedProject);
      try {
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          const pageErrors: string[] = [];
          page.on('pageerror', error => pageErrors.push(error.message));
          await page.goto(`${server.url}?board=screens`);
          await page.locator('[data-board-root="screens"] .canonical-prototype-surface[data-blueprint-ready="true"]').first().waitFor({ timeout: 20_000 });
          const screenCssPath = path.join(projectCopy, 'prototype/screens/workspace.css');
          await writeFile(screenCssPath, `${await readFile(screenCssPath, 'utf8')}\n/* @font-face { font-family: "Old Sans"; src: url("fonts/old%ZZ.woff2"); } */\n[data-blueprint-screen="workspace"] { --blueprint-font-comment-test: 1; }\n`, 'utf8');
          await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)')]
            .some(surface => {
              const css = [...(surface.shadowRoot?.adoptedStyleSheets ?? [])]
                .flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText))
                .join('\n');
              return css.includes('blueprint-font-comment-test') || (surface.shadowRoot?.innerHTML.includes('blueprint-font-comment-test') ?? false);
            }), undefined, { timeout: 20_000 });
          await page.reload();
          await page.locator('.bp-chrome-section-button').first().waitFor({ timeout: 20_000 });
          assert.deepEqual(pageErrors, []);
        } finally {
          await browser.close();
        }
      } finally {
        await server.close();
      }
    });
  });

  it('installs each project font in the canvas from the asset route', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(meridianRoot, projectCopy, { recursive: true });
      const server = await startServeServer(projectCopy, 0, undefined, loadValidatedProject);
      try {
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          await page.goto(`${server.url}?board=screens`);
          await page.locator('[data-board-root="screens"] .canonical-prototype-surface[data-blueprint-ready="true"]').first().waitFor({ timeout: 20_000 });
          const fonts = await page.evaluate(() => document.getElementById('bp-project-fonts')?.textContent ?? '');
          const origin = new URL(server.url).origin;
          assert.match(fonts, /font-family: "Inter Tight"/);
          assert.match(fonts, new RegExp(`url\\("${origin.replaceAll('.', '\\.')}/[^"]*[0-9a-f]{64}"\\)`));
          assert.doesNotMatch(fonts, /url\(\s*(?!["']?http)/);
        } finally {
          await browser.close();
        }
      } finally {
        await server.close();
      }
    });
  });

  it('brings the frames up to date after an apply that throws, when the next edit changes no frame output', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const server = await startServeServer(projectCopy, 0, undefined, loadValidatedProject);
      try {
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          await page.goto(`${server.url}?board=screens`);
          await page.locator('[data-board-root="screens"] .canonical-prototype-surface[data-blueprint-ready="true"]').first().waitFor({ timeout: 20_000 });
          await page.evaluate(() => {
            const record = window as Window & { __BLUEPRINT_INJECTED_FAULT__?: boolean };
            const getElementById = document.getElementById.bind(document);
            document.getElementById = (id: string) => {
              if (id === 'bp-project-fonts' && !record.__BLUEPRINT_INJECTED_FAULT__) {
                record.__BLUEPRINT_INJECTED_FAULT__ = true;
                throw new Error('injected apply fault');
              }
              return getElementById(id);
            };
          });
          const screenCssPath = path.join(projectCopy, 'prototype/screens/workspace.css');
          await writeFile(screenCssPath, `${await readFile(screenCssPath, 'utf8')}\n[data-blueprint-screen="workspace"] { --blueprint-failed-apply-test: 1; }\n`, 'utf8');
          await page.waitForFunction(() => (window as Window & { __BLUEPRINT_INJECTED_FAULT__?: boolean }).__BLUEPRINT_INJECTED_FAULT__ === true, undefined, { timeout: 20_000 });
          await page.waitForFunction(() => document.querySelector<HTMLElement>('.bp-chrome-agent-status')?.dataset.phase === 'waiting', undefined, { timeout: 20_000 });
          await writeFile(screenCssPath, `${await readFile(screenCssPath, 'utf8')}\n/* blueprint-later-comment */\n`, 'utf8');
          await page.waitForFunction(() => Object.values((window as Window & { __BLUEPRINT_PROJECT_BUNDLE__?: { prototypeSourceContents: Record<string, string> } }).__BLUEPRINT_PROJECT_BUNDLE__?.prototypeSourceContents ?? {})
            .some(source => source.includes('blueprint-later-comment')), undefined, { timeout: 20_000 });
          await waitForAppliedLiveChange(page);
          await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.canonical-prototype-surface:not(.bp-chrome-before-surface)')]
            .some(surface => {
              const css = [...(surface.shadowRoot?.adoptedStyleSheets ?? [])]
                .flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText))
                .join('\n');
              return css.includes('blueprint-failed-apply-test') || (surface.shadowRoot?.innerHTML.includes('blueprint-failed-apply-test') ?? false);
            }), undefined, { timeout: 10_000 });
        } finally {
          await browser.close();
        }
      } finally {
        await server.close();
      }
    });
  });

  it('returns compact JSON, and only a summary when the caller gives out', async () => {
    await withTempDir(async tempDir => {
      const session = await openSession();
      try {
        const full = await session.client.callTool({ name: 'validate', arguments: { project: miraRoot } });
        assert.equal(textContent(full).includes('\n'), false);

        const validationOut = path.join(tempDir, 'validation.json');
        const summary = await call(session, 'validate', { project: miraRoot, out: validationOut });
        const artifact = JSON.parse(await readFile(validationOut, 'utf8')) as { prose: unknown[]; hygiene: unknown[] };
        assert.deepEqual(artifact, structured(full));
        assert.equal(summary.command, 'validate');
        assert.equal(summary.ok, true);
        assert.equal(summary.out, validationOut);
        assert.equal(summary.bytes, Buffer.byteLength(await readFile(validationOut, 'utf8')));
        assert.deepEqual(summary.counts, { errors: 0, findings: 0, prose: artifact.prose.length, hygiene: artifact.hygiene.length });
        assert.equal('errors' in summary, false);

        const readinessOut = path.join(tempDir, 'readiness.json');
        const readiness = await session.client.callTool({ name: 'validate', arguments: { project: miraRoot, mode: 'readiness', out: readinessOut } });
        const readinessArtifact = JSON.parse(await readFile(readinessOut, 'utf8'));
        const readinessSummary = structured(readiness);
        assert.equal(readiness.isError, !readinessArtifact.ok);
        assert.equal(readinessSummary.tier, readinessArtifact.readiness.tier);
        assert.equal((readinessSummary.counts as { blockers: number }).blockers, readinessArtifact.readiness.blockers.length);

        const extractOut = path.join(tempDir, 'extract.json');
        const extractSummary = await session.client.callTool({ name: 'extract', arguments: { project: miraRoot, boundary: 'screen:workspace', mode: 'deep', out: extractOut } });
        const extractText = textContent(extractSummary);
        const extractProject = JSON.stringify(normalize(path.resolve(miraRoot)));
        assert.ok(extractText.includes(extractProject), extractText);
        assert.ok(extractText.replace(extractProject, '""').length < 400, extractText);
        assert.ok((await readFile(extractOut, 'utf8')).length > 4_000);

        for (const [name, args] of [
          ['index', { project: miraRoot }],
          ['query', { project: miraRoot, query: { type: 'show', boundary: 'screen:workspace' } }]
        ] as const) {
          const out = path.join(tempDir, `${name}.json`);
          const result = await call(session, name, { ...args, out });
          assert.equal(result.command, name);
          assert.equal(result.out, out);
          const direct = await call(session, name, args);
          assert.deepEqual(JSON.parse(await readFile(out, 'utf8')), direct);
        }
      } finally {
        await session.close();
      }
    });
  });

  it('keeps the current board and shows no viewport glow when an agent works on another board', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.sourceRoot = normalize(projectCopy);
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const served = await call(session, 'serve', { port: 0 });
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          await page.goto(`${served.url as string}?board=screens`);
          await page.locator('[data-board-root="screens"]').waitFor();
          for (const [index, toolInput] of [
            { project: 'design/blueprint', query: { type: 'show', boundary: 'token-group:color' } },
            { project: 'design/blueprint', query: { type: 'show', boundary: 'board:primitives' } },
            { project: 'design/blueprint', query: { type: 'show', boundary: 'primitive:tooltip' } }
          ].entries()) {
            await runCodexHook(tempDir, {
              session_id: 'thread-stay',
              turn_id: `turn-stay-${index}`,
              cwd: tempDir,
              hook_event_name: 'PreToolUse',
              tool_name: 'mcp__blueprint__query',
              tool_use_id: `tool-stay-${index}`,
              tool_input: toolInput
            });
            await page.locator('.bp-chrome-agent-status:not([hidden])').waitFor();
            await page.waitForTimeout(150);
            const location = new URL(page.url());
            assert.equal(location.searchParams.get('board'), 'screens');
            assert.equal(await page.locator('.bp-chrome-viewport.bp-agent-project-focus').count(), 0);
          }
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('refuses a sidecar on an older schema until migrate runs, and serve shows why', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.sourceRoot = normalize(projectCopy);
      manifest.schemaVersion = '1.0.0';
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        assertToolError(await session.client.callTool({ name: 'index', arguments: { project: projectCopy } }), /manifest\.json is on schema "1\.0\.0".*Fix: run the migrate tool/);
        const validation = structured(await session.client.callTool({ name: 'validate', arguments: { project: projectCopy } }));
        assert.deepEqual(validation.errors, [
          `manifest.json is on schema "1.0.0", and Blueprint now reads "${BLUEPRINT_SCHEMA_VERSION}". Fix: run the migrate tool on this project, then fix each error that it returns.`
        ]);

        const served = await call(session, 'serve', { project: projectCopy, port: 0 });
        const notice = await (await fetch(served.url as string)).text();
        assert.match(notice, /<h1>This sidecar needs migrate<\/h1>/);
        assert.match(notice, /<code>manifest\.json<\/code> is on schema 1\.0\.0\./);
        const snapshotUrl = new URL('/__blueprint/project', served.url as string);
        const prototypeUrl = new URL('/__blueprint/prototype?screen=workspace', served.url as string);
        assert.equal((await fetch(snapshotUrl, { method: 'HEAD', signal: AbortSignal.timeout(750) })).status, 503);
        const refusedPrototype = await fetch(prototypeUrl);
        assert.equal(refusedPrototype.status, 422);
        assert.match((await refusedPrototype.json() as { detail: string }).detail, /manifest\.json is on schema "1\.0\.0"/);

        const migrated = await call(session, 'migrate', { project: projectCopy });
        assert.deepEqual([migrated.fromVersion, migrated.toVersion, migrated.files], ['1.0.0', BLUEPRINT_SCHEMA_VERSION, ['manifest.json']]);
        assert.equal((migrated.validation as { ok: boolean }).ok, true);
        await assertEventually(async () => (await (await fetch(served.url as string)).text()).includes('__BLUEPRINT_PROJECT_BUNDLE__'));
        assert.equal((await fetch(snapshotUrl, { method: 'HEAD', signal: AbortSignal.timeout(750) })).status, 200);
        const prototype = await fetch(prototypeUrl);
        assert.equal(prototype.status, 200);
        assert.equal(prototype.headers.get('x-blueprint-screen'), 'workspace');
        await call(session, 'index', { project: projectCopy });
      } finally {
        await session.close();
      }
    });
  });

  it('shows an exploration that the page requested before the exploration existed', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.sourceRoot = normalize(projectCopy);
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const served = await call(session, 'serve', { port: 0 });
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(`${served.url as string}?board=screens&exploration=workspace-hero`);
          await call(session, 'explore', {
            project: 'design/blueprint',
            operation: {
              type: 'create',
              id: 'workspace-hero',
              screenId: 'workspace',
              state: 'default',
              framePresetId: 'desktop-web',
              title: 'Workspace hero',
              intent: 'Compare hero directions.',
              candidateLabels: ['Calm', 'Bold']
            }
          });
          await page.locator('.exploration-frame-slot[data-exploration-candidate-id="bold"] .canonical-prototype-surface[data-blueprint-ready="true"]').waitFor({ timeout: 20_000 });
          await waitForAppliedLiveChange(page);
          assert.deepEqual(await frameSlotsOutsideViewport(page, '.exploration-frame-slot'), []);
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('fits the frames of a history view that the page requested before its review condition existed', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.sourceRoot = normalize(projectCopy);
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const served = await call(session, 'serve', { port: 0 });
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(`${served.url as string}?board=screens&history=workspace&viewport=phone`);
          await page.locator('.bp-chrome-exploration-unavailable').waitFor({ timeout: 20_000 });
          const screensPath = path.join(projectCopy, 'screens.json');
          const screens = JSON.parse(await readFile(screensPath, 'utf8')) as { screens: Array<{ id: string; prototype: { reviewConditions: unknown[] } }> };
          screens.screens.find(screen => screen.id === 'workspace')!.prototype.reviewConditions.push({ id: 'phone-default', framePresetId: 'phone', state: 'default' });
          await writeFile(screensPath, `${JSON.stringify(screens, null, 2)}\n`, 'utf8');
          await page.locator('.exploration-frame-slot[data-exploration-role="current"] .canonical-prototype-surface[data-blueprint-ready="true"]').waitFor({ timeout: 20_000 });
          await waitForAppliedLiveChange(page);
          assert.deepEqual(await frameSlotsOutsideViewport(page, '.exploration-frame-slot'), []);
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('shares the canvas selection with agents through the selection tool', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.sourceRoot = normalize(projectCopy);
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const noRuntime = await session.client.callTool({ name: 'selection', arguments: {} }) as CallToolResult;
        assert.equal(noRuntime.isError, true);
        const served = await call(session, 'serve', { port: 0 });
        const url = served.url as string;
        assert.deepEqual((await call(session, 'selection', {})).selection, null);
        const forged = await fetch(new URL('/__blueprint/selection', url), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: '{"selection":null}'
        });
        assert.equal(forged.status, 403);
        assert.equal((await fetch(new URL('/__blueprint/selection', url))).status, 403);

        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(`${url}?board=screens`);
          await runCodexHook(tempDir, {
            session_id: 'thread-selection',
            turn_id: 'turn-selection',
            cwd: tempDir,
            hook_event_name: 'PreToolUse',
            tool_name: 'functions.exec',
            tool_use_id: 'tool-selection-focus',
            tool_input: `await tools.apply_patch("*** Update File: design/blueprint/prototype/primitives/button.css")`
          });
          const focusBox = page.locator('.bp-chrome-agent-frame-focus-box').first();
          await focusBox.waitFor();
          const point = await focusBox.evaluate(box => {
            const rect = box.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          });
          await page.mouse.click(point.x, point.y);
          await page.locator('.bp-chrome-selection-box').waitFor();
          const boxes = await page.evaluate(() => [
            '.bp-chrome-selection-box',
            '.bp-chrome-agent-frame-focus-box'
          ].map(selector => {
            const box = document.querySelector<HTMLElement>(selector);
            return [box?.style.left, box?.style.top, box?.style.width, box?.style.height];
          }));
          assert.deepEqual(boxes[0], boxes[1]);
          assert.deepEqual(
            await page.locator('.bp-chrome-selection-crumb').allInnerTexts(),
            ['Workspace', 'Thread library', 'Button']
          );

          const selected = (await call(session, 'selection', {})).selection as Record<string, unknown>;
          assert.equal(selected.boundaryId, 'mira-ai/primitive/button');
          assert.equal(selected.reference, 'primitive:button in section:workspace/library in screen:workspace');
          assert.deepEqual(selected.files, ['prototype/primitives/button.html', 'prototype/primitives/button.css']);
          assert.equal(selected.screenId, 'workspace');
          assert.equal(selected.framePresetId, 'desktop-web');

          await page.locator('.bp-chrome-selection-crumb', { hasText: 'Thread library' }).click();
          await page.locator('.bp-chrome-selection-layer[data-selection-boundary-id="mira-ai/section/workspace/library"]').waitFor();
          const ancestor = (await call(session, 'selection', {})).selection as Record<string, unknown>;
          assert.equal(ancestor.reference, 'section:workspace/library in screen:workspace');

          await page.keyboard.press('Escape');
          await page.locator('.bp-chrome-selection').waitFor({ state: 'hidden' });
          await assertEventually(async () => (await call(session, 'selection', {})).selection === null);

          await call(session, 'explore', {
            project: 'design/blueprint',
            operation: {
              type: 'create',
              id: 'workspace-hero',
              screenId: 'workspace',
              state: 'default',
              framePresetId: 'desktop-web',
              title: 'Workspace hero',
              intent: 'Compare hero directions.',
              candidateLabels: ['Calm', 'Bold']
            }
          });
          await assertEventually(async () => (await (await fetch(new URL('/__blueprint/project', url))).text()).includes('"workspace-hero"'));
          await page.goto(`${url}?board=screens&exploration=workspace-hero`);
          const boldFrame = page.locator('.exploration-frame-slot[data-exploration-candidate-id="bold"] .canonical-prototype-surface[data-blueprint-ready="true"]');
          await boldFrame.waitFor();
          await page.waitForFunction(() => document.querySelectorAll('.exploration-frame-slot .canonical-prototype-surface[data-blueprint-ready="true"]').length === 3);
          const boldBox = await boldFrame.boundingBox();
          assert.ok(boldBox);
          await page.mouse.click(boldBox.x + boldBox.width / 2, boldBox.y + boldBox.height * 0.52);
          await assertEventually(async () => (await call(session, 'selection', {})).selection !== null);
          const inCandidate = (await call(session, 'selection', {})).selection as Record<string, unknown>;
          assert.equal(inCandidate.candidateId, 'bold');
          assert.match(inCandidate.reference as string, / in screen:workspace in exploration:workspace-hero candidate:bold$/);
          assert.equal(await page.locator('.exploration-frame-slot:not([data-exploration-candidate-id="bold"]) :is(.bp-chrome-selection-layer, .bp-chrome-selected)').count(), 0);
          await page.locator('.bp-chrome-selection-crumb').first().click();
          await page.locator('.exploration-frame-slot[data-exploration-candidate-id="bold"] .frame.bp-chrome-selected').waitFor();
          const candidateScreen = (await call(session, 'selection', {})).selection as Record<string, unknown>;
          assert.equal(candidateScreen.reference, 'screen:workspace in exploration:workspace-hero candidate:bold');
          assert.ok((candidateScreen.files as string[]).every(file => file.includes('exploration-workspace-hero-bold')));
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('marks what the latest agent turn changed and shows the canvas before it', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.sourceRoot = normalize(projectCopy);
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const served = await call(session, 'serve', { port: 0 });
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(`${served.url as string}?board=screens`);
          await page.locator('.canonical-prototype-surface[data-blueprint-ready="true"]').first().waitFor();
          const workspaceHtml = path.join(projectCopy, 'prototype/screens/workspace.html');
          const buttonCss = path.join(projectCopy, 'prototype/primitives/button.css');
          const firstPatch = `await tools.apply_patch("*** Update File: design/blueprint/prototype/screens/workspace.html")`;
          const hookBase = { session_id: 'thread-diff', cwd: tempDir, tool_name: 'functions.exec' };
          await runCodexHook(tempDir, { ...hookBase, turn_id: 'turn-diff-a', hook_event_name: 'PreToolUse', tool_use_id: 'tool-diff-a', tool_input: firstPatch });
          await writeFile(workspaceHtml, (await readFile(workspaceHtml, 'utf8')).replace('Growth research', 'Growth insights'), 'utf8');
          await writeFile(buttonCss, `${await readFile(buttonCss, 'utf8')}\n.blueprint-diff-test { opacity: 1; }\n`, 'utf8');
          await runCodexHook(tempDir, {
            ...hookBase,
            turn_id: 'turn-diff-a',
            hook_event_name: 'PostToolUse',
            tool_use_id: 'tool-diff-a',
            tool_input: firstPatch,
            tool_response: { isError: false }
          });
          await page.waitForFunction(() => document.querySelector('.bp-chrome-changes-label')?.textContent === '2 changes: Button, Thread header');
          const workspaceSlot = page.locator('.frame-slot:has([data-boundary-id="mira-ai/screen/workspace"])').first();
          await workspaceSlot.locator('.bp-chrome-change-layer .bp-chrome-change-box').first().waitFor();
          assert.equal(await workspaceSlot.locator('.frame.bp-chrome-changed').count(), 0);

          const workspaceFrames = '.frame[data-boundary-id="mira-ai/screen/workspace"] .canonical-prototype-screen';
          const frameShowsEdit = (): Promise<boolean> => page.evaluate(selector => [...document.querySelectorAll<HTMLElement>(selector)]
            .every(host => {
              const active = host.dataset.changeView === 'before'
                ? host.querySelector<HTMLElement>(':scope > .bp-chrome-before-surface')
                : host.querySelector<HTMLElement>(':scope > .canonical-prototype-surface:not(.bp-chrome-before-surface)');
              return active?.shadowRoot?.innerHTML.includes('Growth insights') ?? false;
            }), workspaceFrames);
          await page.locator('.bp-chrome-changes-toggle').click();
          await page.locator('.bp-chrome-changes-toggle[aria-pressed="true"]').waitFor();
          await page.waitForFunction(selector => [...document.querySelectorAll<HTMLElement>(selector)]
            .every(host => {
              const active = host.dataset.changeView === 'before'
                ? host.querySelector<HTMLElement>(':scope > .bp-chrome-before-surface')
                : host.querySelector<HTMLElement>(':scope > .canonical-prototype-surface:not(.bp-chrome-before-surface)');
              return active?.shadowRoot?.innerHTML.includes('Growth research') ?? false;
            }), workspaceFrames);
          await page.locator('.bp-chrome-changes-toggle').click();
          await page.locator('.bp-chrome-changes-toggle[aria-pressed="false"]').waitFor();
          await assertEventually(frameShowsEdit);

          const workspaceCss = path.join(projectCopy, 'prototype/screens/workspace.css');
          const secondPatch = `await tools.apply_patch("*** Update File: design/blueprint/prototype/screens/workspace.css")`;
          await runCodexHook(tempDir, { ...hookBase, turn_id: 'turn-diff-b', hook_event_name: 'PreToolUse', tool_use_id: 'tool-diff-b', tool_input: secondPatch });
          await writeFile(workspaceCss, `${await readFile(workspaceCss, 'utf8')}\n[data-blueprint-screen="workspace"] { box-shadow: inset 0 0 0 var(--app-stroke-width-focus) currentColor; }\n`, 'utf8');
          await page.waitForFunction(() => document.querySelector('.bp-chrome-changes-label')?.textContent === '1 change: Workspace');
          await page.locator('[data-boundary-id="mira-ai/screen/workspace"].bp-chrome-changed').first().waitFor();

          await page.locator('.bp-chrome-changes-dismiss').click();
          await page.locator('.bp-chrome-changes').waitFor({ state: 'hidden' });
          assert.equal(await page.locator('.bp-chrome-changed, .bp-chrome-change-layer').count(), 0);
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('marks a brand edit on the Brand page and in the change bar', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(meridianRoot, projectCopy, { recursive: true });
      const manifestPath = path.join(projectCopy, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.project.sourceRoot = normalize(projectCopy);
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const served = await call(session, 'serve', { port: 0, focus: 'project:root' });
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(served.url as string);
          await page.locator('.bp-chrome-doc-page[data-brand]').waitFor();
          const brandPath = path.join(projectCopy, 'brand.json');
          const patch = `await tools.apply_patch("*** Update File: design/blueprint/brand.json")`;
          const hook = { session_id: 'thread-brand', turn_id: 'turn-brand', cwd: tempDir, tool_name: 'functions.exec', tool_use_id: 'tool-brand', tool_input: patch };
          await runCodexHook(tempDir, { ...hook, hook_event_name: 'PreToolUse' });
          await writeFile(brandPath, (await readFile(brandPath, 'utf8')).replace('Treasury for companies', 'Treasury for teams'), 'utf8');
          await runCodexHook(tempDir, { ...hook, hook_event_name: 'PostToolUse', tool_response: { isError: false } });
          await page.waitForFunction(() => document.querySelector('.bp-chrome-changes-label')?.textContent === '1 change: Brand');
          await page.locator('.bp-chrome-item[data-item="brand"][data-changed="true"]').waitFor();
          await page.waitForFunction(() => document.querySelector('.bp-chrome-doc-page[data-brand] .bp-chrome-doc-lede')?.textContent?.startsWith('Treasury for teams'));
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('marks design findings on screens and their components and refreshes them as the agent fixes them', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(umbraRoot, projectCopy, { recursive: true });
      const modeTileCss = path.join(projectCopy, 'prototype/components/mode-tile.css');
      const launchCss = path.join(projectCopy, 'prototype/screens/launch.css');
      await writeFile(modeTileCss, `${await readFile(modeTileCss, 'utf8')}\n[data-blueprint-component="mode-tile"] { outline-color: #000; }\n`, 'utf8');
      await writeFile(launchCss, `${await readFile(launchCss, 'utf8')}\n[data-blueprint-screen="launch"] { outline-color: #fff; }\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const served = await call(session, 'serve', { port: 0 });
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(`${served.url as string}?board=screens`);
          const launchBadge = page.locator('[data-findings-screen-id="launch"]');
          await launchBadge.waitFor();
          await page.locator('.bp-chrome-finding-layer[data-finding-boundary-ids~="umbra-gaming/component/mode-tile"] .bp-chrome-finding-box').first().waitFor();

          await launchBadge.click();
          const items = page.locator('.bp-chrome-findings-item');
          await items.first().waitFor();
          const initialCount = await items.count();
          assert.match(await launchBadge.innerText(), new RegExp(`^${initialCount} findings$`));
          const tileLiteral = page.locator('.bp-chrome-findings-item[data-finding-boundary-id="umbra-gaming/component/mode-tile"]', { hasText: '#000' });
          assert.equal(await tileLiteral.count(), 1);

          await writeFile(modeTileCss, (await readFile(modeTileCss, 'utf8')).replace('outline-color: #000;', 'outline-color: var(--app-color-foreground);'), 'utf8');
          await page.waitForFunction(count => document.querySelectorAll('.bp-chrome-findings-item').length === count - 1, initialCount);
          assert.equal(await tileLiteral.count(), 0);
          assert.match(await page.locator('[data-findings-screen-id="launch"]').innerText(), new RegExp(`^${initialCount - 1} findings?$`));

          await page.keyboard.press('Escape');
          await page.locator('.bp-chrome-findings').waitFor({ state: 'hidden' });
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('renders the canvas and reports the errors when a project has only style errors', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(umbraRoot, projectCopy, { recursive: true });
      const launchCss = path.join(projectCopy, 'prototype/screens/launch.css');
      await writeFile(launchCss, `${await readFile(launchCss, 'utf8')}\n[data-blueprint-screen="launch"] { margin: 0 !important; }\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const validation = structured(await session.client.callTool({ name: 'validate', arguments: { project: projectCopy } }));
        assert.equal(validation.ok, false);
        const styleError = 'screen.launch prototype/screens/launch.css margin: "0 !important" uses !important. Fix: delete !important from this declaration in prototype/screens/launch.css.';
        assert.deepEqual(validation.errors, [styleError]);

        const served = await call(session, 'serve', { project: projectCopy, port: 0 });
        assert.equal(served.styleErrorCount, 1);
        assert.deepEqual(served.styleErrors, [styleError]);

        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(`${served.url as string}?board=screens`);
          await page.locator('[data-board-root="screens"]').waitFor();
          await page.locator('.board-screens .frame[data-screen-id="launch"]').first().waitFor({ state: 'attached' });
          assert.equal(await page.getByText('Blueprint cannot load this sidecar').count(), 0);
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('shows the error page when a project has a contract error', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(umbraRoot, projectCopy, { recursive: true });
      const launchCss = path.join(projectCopy, 'prototype/screens/launch.css');
      await writeFile(launchCss, `${await readFile(launchCss, 'utf8')}\n[data-blueprint-screen="launch"] { margin: 0 !important; }\n`, 'utf8');
      const tokensPath = path.join(projectCopy, 'tokens.json');
      const tokens = JSON.parse(await readFile(tokensPath, 'utf8'));
      tokens.projectId = 'someone-else';
      await writeFile(tokensPath, `${JSON.stringify(tokens, null, 2)}\n`, 'utf8');
      const session = await openSession(tempDir);
      try {
        const served = await call(session, 'serve', { project: projectCopy, port: 0 });
        assert.equal(served.styleErrorCount, 1);

        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
          await page.goto(`${served.url as string}?board=screens`);
          await page.getByRole('heading', { name: 'Blueprint cannot load this sidecar' }).waitFor();
          const message = await page.locator('pre').innerText();
          assert.match(message, /tokens\.projectId "someone-else"/);
          assert.doesNotMatch(message, /uses !important/);
          assert.equal(await page.locator('[data-board-root="screens"]').count(), 0);
        } finally {
          await browser.close();
        }
      } finally {
        await session.close();
      }
    });
  });

  it('reuses one stable runtime per project while isolating other project ports', async () => {
    await withTempDir(async tempDir => {
      const repoA = path.join(tempDir, 'repo-a', 'design', 'blueprint');
      const repoB = path.join(tempDir, 'repo-b', 'design', 'blueprint');
      await cp(miraRoot, repoA, { recursive: true });
      await cp(umbraRoot, repoB, { recursive: true });
      const session = await openSession(tempDir);
      try {
        const concurrentA = await Promise.all([
          call(session, 'serve', { project: repoA }),
          call(session, 'serve', { project: repoA })
        ]);
        const firstA = concurrentA.find(result => result.runtime === 'started');
        const joinedA = concurrentA.find(result => result.runtime === 'reused');
        assert.ok(firstA);
        assert.ok(joinedA);
        assert.equal(joinedA.port, firstA.port);
        assert.equal(joinedA.url, firstA.url);
        const repeatedA = await call(session, 'serve', { project: repoA, port: 65530 });
        assert.equal(repeatedA.runtime, 'reused');
        assert.equal(repeatedA.port, firstA.port);
        assert.equal(repeatedA.url, firstA.url);

        const firstB = await call(session, 'serve', { project: repoB });
        assert.equal(firstB.runtime, 'started');
        assert.notEqual(firstB.port, firstA.port);
        assert.notEqual(firstB.url, firstA.url);
      } finally {
        await session.close();
      }
    });
  });

  it('shares one stable project runtime across independent MCP processes', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const sessions = await Promise.all([openSession(tempDir), openSession(tempDir)]);
      let ownerIndex = -1;
      try {
        const served = await Promise.all(sessions.map(session => call(session, 'serve', { project: projectCopy })));
        assert.deepEqual(served.map(result => result.runtime).sort(), ['reused', 'started']);
        assert.equal(served[0]?.port, served[1]?.port);
        assert.equal(served[0]?.url, served[1]?.url);

        ownerIndex = served.findIndex(result => result.runtime === 'started');
        assert.notEqual(ownerIndex, -1);
        const borrowerIndex = ownerIndex === 0 ? 1 : 0;
        const url = served[ownerIndex]?.url as string;
        await sessions[borrowerIndex]?.close();
        assert.equal((await fetch(url)).status, 200);
        await sessions[ownerIndex]?.close();
        await assertEventuallyUnreachable(url);
      } finally {
        await Promise.allSettled(sessions.map(session => session.close()));
      }
    });
  });

  it('closes an owned review listener promptly when the stdio connection ends', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const session = await openSession(tempDir);
      const served = await call(session, 'serve', { project: projectCopy, port: 0 });
      const startedAt = Date.now();
      await session.close();
      const closeDurationMs = Date.now() - startedAt;
      assert.ok(closeDurationMs < 1_500, `Expected stdio EOF cleanup before signal fallback; close took ${closeDurationMs}ms.`);
      await assertEventuallyUnreachable(served.url as string);
    });
  });

  it('replaces a borrowed handle after its owning MCP process disconnects', async () => {
    await withTempDir(async tempDir => {
      const projectCopy = path.join(tempDir, 'design', 'blueprint');
      await cp(miraRoot, projectCopy, { recursive: true });
      const sessions = await Promise.all([openSession(tempDir), openSession(tempDir)]);
      try {
        const served = await Promise.all(sessions.map(session => call(session, 'serve', { project: projectCopy, port: 0 })));
        const ownerIndex = served.findIndex(result => result.runtime === 'started');
        assert.notEqual(ownerIndex, -1);
        const borrowerIndex = ownerIndex === 0 ? 1 : 0;
        const borrowerSession = sessions[borrowerIndex];
        assert.ok(borrowerSession);
        const originalUrl = served[ownerIndex]?.url as string;

        await sessions[ownerIndex]?.close();
        await assertEventuallyUnreachable(originalUrl);
        const restarted = await call(borrowerSession, 'serve', { project: projectCopy, port: 0 });
        assert.equal(restarted.runtime, 'started');
        assert.equal((await fetch(restarted.url as string)).status, 200);
      } finally {
        await Promise.allSettled(sessions.map(session => session.close()));
      }
    });
  });

  it('returns honest serve errors for occupied ports and missing projects', async () => {
    const occupied = await occupyPort(0);
    const address = occupied.address();
    assert.ok(address && typeof address !== 'string');
    const session = await openSession();
    try {
      const inUse = await session.client.callTool({ name: 'serve', arguments: { project: miraRoot, port: address.port } });
      assertToolError(inUse, /EADDRINUSE|already in use/i);
      const missing = await session.client.callTool({ name: 'serve', arguments: { project: 'does-not-exist', port: 0 } });
      assertToolError(missing, /path not found|does-not-exist/i);
    } finally {
      await session.close();
      await closeNetServer(occupied);
    }
  });

  it('starts an inspo sidecar and serves only its cached images', async () => {
    await withTempDir(async tempDir => {
      const session = await openSession();
      try {
        const out = path.join(tempDir, 'app-i', 'design', 'blueprint');
        const output = await call(session, 'init', { projectId: 'app-i', name: 'App I', out, start: 'inspo' });
        const files = output.files as string[];
        assert.ok(files.includes('inspo') && files.includes('inspo.json'));
        assert.equal(files.includes('brand.json') || files.includes('brand'), false);

        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
        await writeFile(path.join(out, 'inspo', 'ref-1.png'), png);
        await symlink(path.join(out, 'manifest.json'), path.join(out, 'inspo', 'leak.png'));
        await writeFile(path.join(out, 'inspo.json'), `${JSON.stringify({
          schemaVersion: BLUEPRINT_SCHEMA_VERSION,
          projectId: 'app-i',
          entries: [{ id: 'ref-1', sourceUrl: 'https://images.example.com/a.png', image: 'inspo/ref-1.png', aspects: ['mark'], stance: 'like', note: 'this mark', reading: '' }],
          directions: []
        }, null, 2)}\n`);
        assertToolError(
          await session.client.callTool({ name: 'inspo', arguments: { project: out, operation: { type: 'add', id: 'dribbble-shot', url: 'https://dribbble.com/shots/1-brand' } } }),
          /Dribbble page.*Fix:/
        );

        const served = await call(session, 'serve', { project: out, port: 0, focus: 'project:inspo' });
        const url = new URL(served.url as string);
        assert.deepEqual(Object.fromEntries(url.searchParams), { board: 'primitives', section: 'foundations', item: 'inspo' });
        const imageUrl = new URL('/__blueprint/inspo/ref-1.png', url);
        const got = await fetch(imageUrl);
        assert.equal(got.status, 200);
        assert.equal(got.headers.get('content-type'), 'image/png');
        assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
        assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
        const head = await fetch(imageUrl, { method: 'HEAD' });
        assert.equal(head.status, 200);
        assert.equal((await head.arrayBuffer()).byteLength, 0);
        const posted = await fetch(imageUrl, { method: 'POST' });
        assert.equal(posted.status, 405);
        assert.equal(posted.headers.get('allow'), 'GET, HEAD');
        for (const blocked of ['/__blueprint/inspo/leak.png', '/__blueprint/inspo/missing.png', '/__blueprint/inspo/..%2Fmanifest.json', '/__blueprint/inspo/.gitignore']) {
          const response = await fetch(new URL(blocked, url));
          assert.equal(response.status === 200 && (response.headers.get('content-type') ?? '').startsWith('image/'), false, blocked);
          assert.doesNotMatch(await response.text(), /"app-i"/, blocked);
        }
      } finally {
        await session.close();
      }
    });
  });

  it('ships schema, starter governance, and MCP-only documentation', async () => {
    assert.equal(existsSync('schema/blueprint-project.schema.json'), true);
    const schema = JSON.parse(await readFile('schema/blueprint-project.schema.json', 'utf8'));
    assert.ok(schema.$defs.manifest);
    assert.ok(schema.$defs.component);
    assert.ok(schema.$defs.exploration);
    assert.ok(schema.$defs.explorationRecordFile);
    assert.ok(schema.$defs.screenHistoryRecordFile);
    assert.ok(schema.$defs.implementationTarget);
    assert.ok(schema.$defs.styleEvidence);

    const agents = await readFile('starter/design/blueprint/AGENTS.md', 'utf8');
    assert.match(agents, /sidecar-first/i);
    assert.match(agents, /MCP/i);
    assert.match(agents, /empty base frames/i);
    assert.match(agents, /<blueprint-use/i);
    assert.match(agents, /explore.*promote/is);
    assert.match(agents, /screenshots.*evidence/i);

    const docs = await readFile('README.md', 'utf8');
    for (const tool of toolNames) {
      assert.match(docs, new RegExp(`\\b${tool}\\b`, 'i'));
    }
    assert.match(docs, /single-project/i);
    assert.match(docs, /`baseline`, `readiness`, or `strict`/);
    assert.doesNotMatch(docs, /baseline-compatible/i);
    assert.match(docs, /structured JSON.*owns|JSON owns/i);
    assert.doesNotMatch(docs, /Local CLI|blueprint (?:init|validate|index|query|extract|capture|serve)/i);
    assert.doesNotMatch(docs, /hosted registry|cloud dashboard/i);
  });

  describe('review server assets', () => {
    it('serves each asset of the current snapshot by hash and sends the canvas links, not bytes', async () => {
      await withServedAssetCopy(async (url, project) => {
        const bundle = await loadProjectFromFs(project);
        const hashes = hashProjectAssets(bundle);

        const html = await (await fetch(url)).text();
        assert.doesNotMatch(html, /"base64":/);
        const injected = JSON.parse(html.match(/window\.__BLUEPRINT_PROJECT_BUNDLE__=(.*?);window\.__BLUEPRINT_LIVE_RUNTIME__=/s)![1]) as LinkedProjectBundle;
        assert.deepEqual(injected.prototypeAssetContents, linkProjectAssets(bundle, hashes).prototypeAssetContents);
        const snapshot = await (await fetch(new URL('/__blueprint/project', url))).json() as { bundle: LinkedProjectBundle };
        assert.deepEqual(snapshot.bundle.prototypeAssetContents, injected.prototypeAssetContents);

        for (const [assetRef, asset] of Object.entries(bundle.prototypeAssetContents)) {
          const response = await fetch(new URL(`/__blueprint/assets/${hashes[assetRef]}`, url));
          assert.equal(response.status, 200, assetRef);
          assert.equal(response.headers.get('content-type'), asset.mediaType);
          assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
          assert.equal(response.headers.get('cross-origin-resource-policy'), 'cross-origin');
          assert.equal(response.headers.get('access-control-allow-origin'), '*');
          assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
          const bytes = Buffer.from(await response.arrayBuffer());
          assert.equal(createHash('sha256').update(bytes).digest('hex'), hashes[assetRef]);
          assert.equal(bytes.toString('base64'), asset.base64);
        }

        const [someHash] = Object.values(hashes);
        const head = await fetch(new URL(`/__blueprint/assets/${someHash}`, url), { method: 'HEAD' });
        assert.equal(head.status, 200);
        assert.equal((await head.arrayBuffer()).byteLength, 0);
        const post = await fetch(new URL(`/__blueprint/assets/${someHash}`, url), { method: 'POST' });
        assert.equal(post.status, 405);

        const unknown = createHash('sha256').update('not an asset').digest('hex');
        for (const pathname of [
          `/__blueprint/assets/${unknown}`,
          `/__blueprint/assets/${someHash.toUpperCase()}`,
          `/__blueprint/assets/${someHash.slice(1)}`,
          `/__blueprint/assets/${someHash}0`,
          `/__blueprint/assets/${someHash}/`,
          '/__blueprint/assets/',
          '/__blueprint/assets/..%2Findex.html',
          '/__blueprint/assets/%2E%2E/index.html'
        ]) {
          const response = await fetch(new URL(pathname, url));
          assert.equal(response.status, 404, pathname);
          assert.equal(response.headers.get('cache-control'), 'no-store', pathname);
          assert.equal(response.headers.get('access-control-allow-origin'), null, pathname);
          assert.equal(await response.text(), 'Not found', pathname);
        }
      });
    });

    it('loads frame images and fonts from the asset route and saves the image of the capture route', async () => {
      await withServedAssetCopy(async (url, project) => {
        const bundle = await loadProjectFromFs(project);
        const hashes = hashProjectAssets(bundle);
        const origin = new URL(url).origin;
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
        const assetResponses = new Map<string, number>();
        page.on('response', response => {
          const match = /\/__blueprint\/assets\/([0-9a-f]{64})$/.exec(response.url());
          if (match) assetResponses.set(match[1], response.status());
        });
        const failedAssets: string[] = [];
        page.on('requestfailed', request => {
          if (request.url().includes('/__blueprint/assets/')) failedAssets.push(request.url());
        });
        await page.addInitScript(() => {
          // Thumbnail captures start in an idle callback, so without one only the save button could build a document.
          window.requestIdleCallback = () => 0;
          const captured: string[] = [];
          (window as Window & { __CAPTURED_DOCUMENTS__?: string[] }).__CAPTURED_DOCUMENTS__ = captured;
          const descriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')!;
          Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
            ...descriptor,
            set(this: HTMLIFrameElement, value: string) {
              if (this.getAttribute('sandbox') === 'allow-same-origin') captured.push(value);
              descriptor.set!.call(this, value);
            }
          });
          // The browser path renders a frame image from a parsed document.
          const parse = DOMParser.prototype.parseFromString;
          DOMParser.prototype.parseFromString = function (this: DOMParser, source: string, type: DOMParserSupportedType) {
            if (type === 'text/html') captured.push(source);
            return parse.call(this, source, type);
          };
        });
        try {
          await page.goto(`${url}?board=screens&page=mobile`);
          const frame = page.locator('.board-screens .frame[data-screen-id="hub"]').first();
          const surface = frame.locator('.canonical-prototype-surface[data-blueprint-ready="true"]').first();
          await surface.waitFor({ state: 'attached', timeout: 15000 });
          const live = await surface.evaluate(node => node.shadowRoot?.innerHTML ?? '');
          assert.ok(live.includes(`${origin}/__blueprint/assets/${hashes['prototype/assets/art/eclipse.svg']}`));
          assert.doesNotMatch(live, /;base64,/);
          const art = frame.locator('img.hub__art');
          await art.waitFor({ state: 'attached', timeout: 15000 });
          await page.waitForFunction(() => document.fonts.status === 'loaded');
          await assertEventuallyWithin(() => screenAssetRefs(bundle, 'hub').every(assetRef => assetResponses.get(hashes[assetRef]) === 200));
          assert.deepEqual(failedAssets, []);
          assert.ok(await art.evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0));
          const faces = await page.evaluate(async () => {
            await document.fonts.ready;
            return [...document.fonts].map(face => `${face.family.replaceAll('"', '')}:${face.status}`).sort();
          });
          assert.ok(faces.includes('Unbounded:loaded'), faces.join(', '));
          assert.ok(faces.includes('Geist:loaded'), faces.join(', '));
          assert.deepEqual(faces.filter(face => face.endsWith(':error')), []);

          await page.evaluate(() => {
            (window as Window & { __CAPTURED_DOCUMENTS__?: string[] }).__CAPTURED_DOCUMENTS__!.length = 0;
          });
          const captureRequests: string[] = [];
          page.on('request', request => {
            if (new URL(request.url()).pathname === '/__blueprint/capture') captureRequests.push(new URL(request.url()).search);
          });
          const download = page.waitForEvent('download', { timeout: 30000 });
          await frame.locator('xpath=..').locator('.frame-save').first().click();
          const saved = await download;
          assert.equal(saved.suggestedFilename(), 'hub.png');
          assert.deepEqual(captureRequests, ['?screen=hub&state=default&viewport=phone&scale=2']);
          const captured = await page.evaluate(() => (window as Window & { __CAPTURED_DOCUMENTS__?: string[] }).__CAPTURED_DOCUMENTS__!);
          assert.deepEqual(captured, [], 'Under serve, the save button must ask the capture route and build no document.');
          const png = await readFile(await saved.path());
          assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [786, 1704]);
        } finally {
          await browser.close();
        }
      });
    });
  });

  describe('live board replacement', () => {
    it('keeps the board of a page that opens while a live replacement waits for its frames', async () => {
      await withServedAssetCopy(async (url, project) => {
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
        try {
          const heldAssets: { continue: () => Promise<void> }[] = [];
          let holdAssets = false;
          await page.route('**/__blueprint/assets/**', route => holdAssets ? void heldAssets.push(route) : route.continue());
          await page.clock.install();
          await page.goto(`${url}?board=screens&page=mobile`);
          await page.locator('.board-screens .frame[data-screen-id="hub"]').first().waitFor({ state: 'attached', timeout: 15000 });
          for (let attempt = 0; attempt < 40 && await page.locator('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]').count() === 0; attempt += 1) {
            await page.clock.runFor(250);
          }

          // The replacement waits for its frames to load, and held asset requests keep that wait open while the page changes.
          holdAssets = true;
          const screensPath = path.join(project, 'screens.json');
          const screens = JSON.parse(await readFile(screensPath, 'utf8')) as { screens: { id: string; page: string }[] };
          for (const screen of screens.screens) if (screen.id === 'match') screen.page = 'landing';
          await writeFile(screensPath, `${JSON.stringify(screens, null, 2)}\n`, 'utf8');
          await page.locator('[data-board-root="screens"].bp-chrome-live-board-next').waitFor({ state: 'attached', timeout: 15000 });
          await page.locator('.bp-chrome-nav-group-label[data-page="landing"]').click();
          holdAssets = false;
          for (const route of heldAssets.splice(0)) await route.continue();
          for (let attempt = 0; attempt < 40 && await page.locator('.bp-chrome-live-board-next').count() > 0; attempt += 1) {
            await page.clock.runFor(250);
          }
          await page.clock.runFor(1000);

          assert.equal(await page.locator('[data-board-root="screens"]').count(), 1, 'Only the board of the open page should stay');
          assert.ok(await page.locator('[data-board-root="screens"] .frame[data-screen-id="launch"]').count() > 0);
          assert.equal(await page.locator('[data-board-root="screens"] .frame[data-screen-id="hub"]').count(), 0);
        } finally {
          await browser.close();
        }
      });
    });
  });

  describe('project snapshot deltas', () => {
    it('answers with a delta only from the previous revision, and the delta rebuilds the full snapshot', async () => {
      await withServedAssetCopy(async (url, project, served) => {
        const snapshotUrl = (query = ''): URL => new URL(`/__blueprint/project${query}`, url);
        const first = await (await fetch(snapshotUrl())).json() as BlueprintProjectSnapshot;
        const sourcePath = path.join(project, 'prototype/screens/hub.html');
        await writeFile(sourcePath, (await readFile(sourcePath, 'utf8')).replace('Season 04', 'Season 05'));
        const second = await publishedRevisionAfter(served, first.revision);

        const deltaResponse = await fetch(snapshotUrl(`?base=${first.revision}`));
        assert.equal(deltaResponse.headers.get('cache-control'), 'no-store');
        const deltaText = await deltaResponse.text();
        const answer = JSON.parse(deltaText) as BlueprintProjectSnapshotDelta & { bundle?: unknown };
        assert.equal(answer.version, 1);
        assert.equal(answer.revision, second);
        assert.equal(answer.base, first.revision);
        assert.equal(answer.bundle, undefined);
        assert.deepEqual(Object.keys(answer.delta.prototypeSourceContents.set), ['prototype/screens/hub.html']);

        const fullText = await (await fetch(snapshotUrl())).text();
        const full = JSON.parse(fullText) as BlueprintProjectSnapshot;
        assert.equal(full.revision, second);
        const applied = applyProjectBundleDelta(first.bundle, answer.delta);
        assert.deepStrictEqual(applied, full.bundle);
        assert.equal(JSON.stringify(applied), JSON.stringify(full.bundle));
        assert.ok(deltaText.length * 20 < fullText.length, `delta ${deltaText.length} bytes, full ${fullText.length} bytes`);

        for (const query of ['?base=unknown-revision', `?base=${second}`, '?base=']) {
          const other = await (await fetch(snapshotUrl(query))).json() as BlueprintProjectSnapshot;
          assert.equal(other.revision, second, query);
          assert.deepStrictEqual(other.bundle, full.bundle, query);
        }

        await writeFile(sourcePath, (await readFile(sourcePath, 'utf8')).replace('Season 05', 'Season 06'));
        const third = await publishedRevisionAfter(served, second);
        const stale = await (await fetch(snapshotUrl(`?base=${first.revision}`))).json() as BlueprintProjectSnapshot & { delta?: unknown };
        assert.equal(stale.revision, third);
        assert.equal(stale.delta, undefined);
        assert.ok(stale.bundle);
        const next = await (await fetch(snapshotUrl(`?base=${second}`))).json() as BlueprintProjectSnapshotDelta;
        assert.equal(next.base, second);
        assert.equal(next.revision, third);
      });
    });

    it('applies each change to the revision the canvas holds', async () => {
      await withServedAssetCopy(async (url, project, served) => {
        const { chromium } = await import('playwright');
        const browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
        const snapshotRequests: Array<{ base: string | null; delta: boolean }> = [];
        page.on('response', async response => {
          const requestUrl = new URL(response.url());
          if (requestUrl.pathname !== '/__blueprint/project' || response.request().method() !== 'GET') return;
          const body = await response.json() as { delta?: unknown };
          snapshotRequests.push({ base: requestUrl.searchParams.get('base'), delta: body.delta !== undefined });
        });
        try {
          await page.goto(`${url}?board=screens&page=mobile`);
          const surface = page.locator('.board-screens .frame[data-screen-id="hub"] .canonical-prototype-surface[data-blueprint-ready="true"]').first();
          await surface.waitFor({ state: 'attached', timeout: 15000 });
          const servedRevision = await page.evaluate(() => window.__BLUEPRINT_LIVE_RUNTIME__?.revision);
          assert.equal(servedRevision, (await served.settledProject!())?.revision);

          const sourcePath = path.join(project, 'prototype/screens/hub.html');
          await writeFile(sourcePath, (await readFile(sourcePath, 'utf8')).replace('Season 04', 'Season 05'));
          const second = await publishedRevisionAfter(served, servedRevision!);
          await page.waitForFunction(() => document.querySelector('.board-screens .frame[data-screen-id="hub"] .canonical-prototype-surface')?.shadowRoot?.innerHTML.includes('Season 05'), undefined, { timeout: 15000 });
          await writeFile(sourcePath, (await readFile(sourcePath, 'utf8')).replace('Season 05', 'Season 06'));
          await publishedRevisionAfter(served, second);
          await page.waitForFunction(() => document.querySelector('.board-screens .frame[data-screen-id="hub"] .canonical-prototype-surface')?.shadowRoot?.innerHTML.includes('Season 06'), undefined, { timeout: 15000 });

          assert.deepEqual(snapshotRequests, [{ base: servedRevision, delta: true }, { base: second, delta: true }]);
          const full = await (await fetch(new URL('/__blueprint/project', url))).json() as BlueprintProjectSnapshot;
          const held = await page.evaluate(() => JSON.stringify(window.__BLUEPRINT_PROJECT_BUNDLE__));
          assert.deepStrictEqual(JSON.parse(held), full.bundle);
        } finally {
          await browser.close();
        }
      });
    });
  });
});

async function openSession(cwd = projectRoot, modern = true): Promise<McpSession> {
  const client = new Client(
    { name: 'blueprint-e2e', version: '1.0.0' },
    modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : undefined
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpPath],
    cwd,
    env: { ...process.env, NO_COLOR: '1' } as Record<string, string>,
    stderr: 'pipe'
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => {
    stderr += chunk.toString();
  });
  await client.connect(transport);
  const { tools } = await client.listTools();
  let closed = false;
  return {
    client,
    tools,
    stderr: () => stderr,
    close: async () => {
      if (closed) return;
      closed = true;
      await client.close();
    }
  };
}

async function call(session: McpSession, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await session.client.callTool({ name, arguments: args });
  assert.notEqual(result.isError, true, textContent(result));
  return structured(result);
}

function structured(result: CallToolResult): Record<string, unknown> {
  assert.ok(result.structuredContent && typeof result.structuredContent === 'object');
  const value = result.structuredContent as Record<string, unknown>;
  assert.deepEqual(JSON.parse(textContent(result)), value);
  return value;
}

function assertToolError(result: CallToolResult, pattern: RegExp): void {
  assert.equal(result.isError, true);
  assert.match(textContent(result), pattern);
}

function textContent(result: CallToolResult): string {
  const text = result.content.find(item => item.type === 'text');
  assert.ok(text && text.type === 'text');
  return text.text;
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'blueprint-mcp-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function assertEventuallyUnreachable(url: string): Promise<void> {
  assert.ok(url);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(250) });
    } catch {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(`Expected MCP-owned review listener to close: ${url}`);
}

async function assertEventually(condition: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await condition()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail('Expected condition to become true.');
}

function occupyPort(port: number): Promise<NetServer> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

function closeNetServer(server: NetServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

async function servedProjectName(page: { evaluate: <T>(fn: () => T) => Promise<T> }): Promise<string | undefined> {
  return page.evaluate(() => {
    type ServedWindow = Window & { __BLUEPRINT_PROJECT_BUNDLE__?: { manifest?: { project?: { name?: string } } } };
    return (window as ServedWindow).__BLUEPRINT_PROJECT_BUNDLE__?.manifest?.project?.name;
  });
}

async function assertEventuallyServedProjectName(
  page: { evaluate: <T>(fn: () => T) => Promise<T> },
  expected: string
): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if (await servedProjectName(page) === expected) return;
    } catch {
      // The page may still be applying the fetched snapshot; keep polling the stable document.
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(await servedProjectName(page), expected);
}

function runCodexHook(cwd: string, input: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [codexHookPath], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(stderr || `Blueprint Codex hook exited with code ${code}.`));
    });
    child.stdin.end(JSON.stringify(input));
  });
}

function run(command: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    killSignal: 'SIGKILL',
    timeout: 120000
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function normalize(filePath: string): string {
  return filePath.split(path.sep).join(path.posix.sep);
}

function screenAssetRefs(bundle: BlueprintProjectBundle, screenId: string): string[] {
  return bundle.screens.screens.find(screen => screen.id === screenId)?.prototype.assetRefs ?? [];
}

async function assertEventuallyWithin(check: () => boolean, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) assert.fail('Condition did not hold in time.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

async function waitForAppliedLiveChange(page: { waitForFunction: (fn: () => boolean) => Promise<unknown> }): Promise<void> {
  await page.waitForFunction(() => document.querySelector('.bp-chrome-live-board-next') === null
    && document.querySelector<HTMLElement>('.bp-chrome-agent-status')?.dataset.phase !== 'applying');
}

/** `locator.waitFor` accepts an element outside the viewport, so a test that needs a frame in view measures its box. */
async function frameSlotsOutsideViewport(page: { evaluate: <T, A>(fn: (arg: A) => T, arg: A) => Promise<T> }, selector: string): Promise<string[]> {
  return page.evaluate(slotSelector => {
    const area = document.querySelector('#viewport')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(slotSelector)].flatMap(slot => {
      const box = slot.getBoundingClientRect();
      const inside = box.left >= area.left && box.top >= area.top && box.right <= area.right && box.bottom <= area.bottom;
      return inside ? [] : [`${slot.dataset.explorationRole ?? ''} ${slot.dataset.explorationCandidateId ?? ''} at ${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)} in ${Math.round(area.width)}x${Math.round(area.height)}`.trim()];
    });
  }, selector);
}

async function publishedRevisionAfter(served: Pick<BlueprintServeHandle, 'settledProject'>, revision: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const settled = await served.settledProject!();
    if (settled && settled.revision !== revision) return settled.revision;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return assert.fail(`Serve did not publish a revision after ${revision}.`);
}

async function withServedAssetCopy(use: (url: string, project: string, served: BlueprintServeHandle) => Promise<void>): Promise<void> {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'blueprint-assets-'));
  const project = path.join(tempDir, 'design', 'blueprint');
  await cp(umbraRoot, project, { recursive: true });
  const served = await serveBlueprint({ project, port: 0 });
  try {
    await use(served.url, project, served);
  } finally {
    await served.close();
    await rm(tempDir, { recursive: true, force: true });
  }
}
