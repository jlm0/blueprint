import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  compilePrototypeDocument,
  inspectPrototypeSourceGraph,
  PROTOTYPE_CONTENT_SECURITY_POLICY,
  selectPrototypeReviewCondition
} from '../../src/prototype/compiler';
import { parseBoundarySelector } from '../../src/core/address';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle, BoundaryDependency, ReusableDefinition } from '../../src/core/types';
import { createReadinessReport, validateProject } from '../../src/prototype/validate-project';

const fixtureRoot = 'fixtures/valid/mira-ai/design/blueprint';
const chatSource = 'prototype/screens/chat.html';
const assetFixtureRoot = 'fixtures/valid/umbra-gaming/design/blueprint';
const declaredAsset = '../assets/art/eclipse.svg';

describe('canonical prototype compiler', () => {
  it('recursively composes declared slots, sources, tokens, assets, and stable boundary evidence', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const first = compilePrototypeDocument({
      bundle,
      target: { kind: 'screen', id: 'chat' },
      state: 'default'
    });
    const second = compilePrototypeDocument({
      bundle,
      target: { kind: 'screen', id: 'chat' },
      state: 'default'
    });

    assert.equal(first.html, second.html);
    assert.doesNotMatch(first.html, /<blueprint-use\b/i);
    assert.doesNotMatch(first.html, /<blueprint-boundary\b/i);
    assert.match(first.html, /Q3 churn drivers/);
    assert.match(first.html, /data-blueprint-boundary-id="mira-ai\/component\/insight-chart"/);
    assert.match(first.html, /data-blueprint-boundary-id="mira-ai\/primitive\/badge"/);
    assert.match(first.html, /<button[^>]*data-blueprint-boundary-kind="primitive"/);
    assert.match(first.html, /script-src &#39;none&#39;/);
    assert.match(first.html, new RegExp(escapeRegExpForTest(PROTOTYPE_CONTENT_SECURITY_POLICY.replaceAll("'", '&#39;'))));
    assert.deepEqual(
      first.observedUses.map(use => `${use.kind}:${use.id}:${use.variant}:${use.size}:${use.state}`),
      [
        'primitive:nav-bar:back-and-right-borderless:default:default',
        'primitive:nav-bar:right-only-borderless:default:default',
        'primitive:icon:inherit:default:default',
        'component:insight-chart:prose-note:compact:default',
        'primitive:segmented-control:default:default:second-selected',
        'primitive:badge:quiet:default:default',
        'primitive:badge:quiet:default:default',
        'primitive:badge:quiet:default:default',
        'component:prompt-card:default:compact:default',
        'primitive:icon:muted:default:default',
        'component:prompt-card:default:compact:default',
        'primitive:icon:muted:default:default',
        'component:prompt-card:default:compact:default',
        'primitive:icon:muted:default:default',
        'component:composer:default:compact:default',
        'primitive:button:ring:icon:normal',
        'primitive:badge:accent-roomy:default:default',
        'primitive:button:pill:icon:normal',
        'component:composer:default:compact:default',
        'primitive:button:ring:icon:normal',
        'primitive:badge:accent-roomy:default:default',
        'primitive:button:pill:icon:normal'
      ]
    );

    const appCssIndex = first.html.indexOf('[data-blueprint-screen="chat"]');
    const tokenOverrideIndex = first.html.indexOf('<style data-blueprint-token-overrides>');
    assert.ok(appCssIndex >= 0 && tokenOverrideIndex > appCssIndex, 'JSON token overrides must follow app CSS');
    assert.match(first.html.slice(tokenOverrideIndex), /--app-color-accent: #2563eb/);
  });

  it('inlines declared local assets as data URLs', async () => {
    const bundle = await loadProjectFromFs('fixtures/valid/umbra-gaming/design/blueprint');
    const launch = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'launch' }, state: 'default' });

    assert.match(launch.html, /data:image\/svg\+xml;base64,/);
    assert.doesNotMatch(launch.html, /src="\.\.\/assets\//);
    assert.doesNotMatch(launch.html, /[\uFDD0\uFDD1]/);
  });

  it('keeps asset-token look-alike text in sources literal', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    focusChat(bundle, '<main><p>bp-asset-0- stays text</p></main>', []);

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /<p>bp-asset-0- stays text<\/p>/);
  });

  it('fails a reused component compile on an asset that the later screen does not declare', async () => {
    const bundle = await loadProjectFromFs('fixtures/valid/umbra-gaming/design/blueprint');
    const launch = bundle.screens.screens.find(screen => screen.id === 'launch');
    const hub = bundle.screens.screens.find(screen => screen.id === 'hub');
    assert.ok(launch?.prototype && hub?.prototype);
    bundle.prototypeSourceContents[hub.prototype.source] = bundle.prototypeSourceContents[launch.prototype.source]
      .replace(/<img[^>]*eclipse\.svg[^>]*>/g, '');
    hub.sections = structuredClone(launch.sections);
    hub.prototype.renderedUses = structuredClone(launch.prototype.renderedUses);
    hub.prototype.assetRefs = (hub.prototype.assetRefs ?? []).filter(ref => !ref.endsWith('/eclipse.svg'));

    const errors = validateProject(bundle).errors.filter(error => error.includes('umbra-gaming/screen/hub state'));
    assert.ok(errors.length > 0);
    for (const error of errors) {
      assert.match(error, /Prototype resource "\.\.\/assets\/art\/eclipse\.svg" from "prototype\/components\/event-card\.html" is not a declared controlled asset\./);
    }
  });

  it('reports a declared asset missing from the bundle when validating without inlining', async () => {
    const bundle = await loadProjectFromFs('fixtures/valid/umbra-gaming/design/blueprint');
    const assetRef = Object.keys(bundle.prototypeAssetContents)[0];
    assert.ok(assetRef);
    delete bundle.prototypeAssetContents[assetRef];

    const result = validateProject(bundle);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes(`Declared prototype asset "${assetRef}" is missing from the loaded bundle.`)));
  });

  it('selects a declared primitive state without changing the canonical source contract', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const compiled = compilePrototypeDocument({
      bundle,
      target: { kind: 'primitive', id: 'button' },
      state: 'disabled'
    });

    assert.match(compiled.html, /data-blueprint-state="disabled"/);
    assert.equal(compiled.state, 'disabled');
  });

  it('selects declared screen review conditions by state, frame preset, or condition ID', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const workspace = bundle.screens.screens.find(candidate => candidate.id === 'workspace');
    const chat = bundle.screens.screens.find(candidate => candidate.id === 'chat');
    assert.ok(workspace && chat);

    assert.deepEqual(selectPrototypeReviewCondition(workspace), {
      conditionId: 'desktop-web-default',
      framePresetId: 'desktop-web',
      state: 'default'
    });
    assert.deepEqual(selectPrototypeReviewCondition(chat, { viewport: 'phone', state: 'empty' }), {
      conditionId: 'phone-empty',
      framePresetId: 'phone',
      state: 'empty'
    });
    assert.deepEqual(selectPrototypeReviewCondition(chat, { viewport: 'phone-empty' }), {
      conditionId: 'phone-empty',
      framePresetId: 'phone',
      state: 'empty'
    });
    assert.throws(
      () => selectPrototypeReviewCondition(chat, { viewport: 'tablet' }),
      /does not declare a review condition/
    );
  });

  it('forwards only allowlisted invocation attributes onto the reusable root', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button?.prototype);
    button.variants.values.push({ id: 'quiet', name: 'Quiet', description: 'A test variant.' });
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="button" state="normal" variant="quiet" class="chat-action"><span slot="label" class="slotted-label">Open</span></blueprint-use></main>',
      [{ kind: 'primitive', id: 'button', reason: 'allowlist test' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    const root = compiled.html.match(/<button[^>]*data-blueprint-primitive="button"[^>]*>/)?.[0] ?? '';
    assert.match(root, /class="chat-action"/);
    assert.match(root, /data-blueprint-variant="quiet"/);
    assert.match(compiled.html, /<span class="slotted-label">Open<\/span>/);

    bundle.prototypeSourceContents[chatSource] = bundle.prototypeSourceContents[chatSource].replace('class="chat-action"', 'onclick="alert(1)"');
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }),
      /executable|unsupported <blueprint-use> attribute "onclick"/
    );
  });

  it('keeps dollar-amount slot content literal instead of reading $N as replacement groups', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="button" state="normal"><span slot="label" class="slotted-label">$4.28M treasury balance</span></blueprint-use></main>',
      [{ kind: 'primitive', id: 'button', reason: 'dollar slot regression' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /<span class="slotted-label">\$4\.28M treasury balance<\/span>/);
  });

  it('keeps dollar replacement patterns literal in self-closing slots', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button?.prototype);
    bundle.prototypeSourceContents[button.prototype.source] = '<button data-blueprint-primitive="button" type="button"><slot name="label"/></button>';
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="button" state="normal"><span slot="label">$12 $& $` $\'</span></blueprint-use></main>',
      [{ kind: 'primitive', id: 'button', reason: 'self-closing dollar slot regression' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /<span>\$12 \$& \$` \$'<\/span>/);
  });

  it('keeps the next slot after a self-closing slot when it compiles', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button?.prototype);
    bundle.prototypeSourceContents[button.prototype.source] = '<button data-blueprint-primitive="button" type="button"><slot name="label"/><slot name="icon"><svg data-fallback-icon="1"></svg></slot></button>';
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="button" state="normal"><span slot="label">Open</span></blueprint-use></main>',
      [{ kind: 'primitive', id: 'button', reason: 'self-closing slot regression' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /<span>Open<\/span><svg data-fallback-icon="1"><\/svg><\/button>/);
  });

  it('leaves a commented-out use and a commented-out slot as comments', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button?.prototype);
    bundle.prototypeSourceContents[button.prototype.source] = '<button data-blueprint-primitive="button" type="button"><!-- <slot name="label"></slot> --><slot name="label">Fallback</slot></button>';
    focusChat(
      bundle,
      '<main><!-- <blueprint-use kind="component" ref="ghost"></blueprint-use> --><blueprint-use kind="primitive" ref="button" state="normal"><span slot="label">Open</span></blueprint-use></main>',
      [{ kind: 'primitive', id: 'button', reason: 'commented markup regression' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.ok(compiled.html.includes('<!-- <blueprint-use kind="component" ref="ghost"></blueprint-use> -->'));
    assert.ok(compiled.html.includes('<!-- <slot name="label"></slot> --><span>Open</span></button>'));
    assert.deepEqual(compiled.observedUses.map(use => use.id), ['button']);
  });

  it('reads the root element past a comment, and past a greater-than sign in a value', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    focusChat(bundle, '<!-- <div> --><main title="a>b" data-blueprint-screen="chat"></main>', []);

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.ok(compiled.html.includes('<!-- <div> --><main title="a>b" data-blueprint-screen="chat" data-blueprint-state="default" data-blueprint-boundary-id='));
  });

  it('does not read plain text as executable content', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const text of ['Status online = true', 'form action = x', 'a formaction = b', '<!-- Status online = true -->', '<span title="form action = x onclick = y">Label</span>']) {
      focusChat(bundle, `<main><p>${text}</p></main>`, []);
      const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
      assert.ok(compiled.html.includes(text), text);
    }
  });

  it('still refuses a real handler, each blocked element, and each media element', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const refuses = (markup: string, message: RegExp): void => {
      focusChat(bundle, markup, []);
      assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), message, markup);
    };
    const executable = /contains executable, navigation, form, or nested browsing content/;
    for (const markup of [
      '<main onclick="x"></main>',
      '<main ONCLICK=x></main>',
      '<main/onclick="x"></main>',
      '<main title="a>b" onclick="x"></main>',
      '<main data-note=a"b onload="x"></main>',
      '<main><script></script></main>',
      '<main><SCRIPT src="a.js"></SCRIPT></main>',
      '<main><iframe></iframe></main>',
      '<main><object></object></main>',
      '<main><embed></main>',
      '<main><meta charset="utf-8"></main>',
      '<main><base></main>',
      '<main><link></main>',
      '<main><form action="/a"></form></main>',
      '<main><button formaction=/a></button></main>',
      '<main></main><script',
      '<main></main><div onclick="x"',
      '<svg><style><script></script></style></svg>',
      '<main><!-- </style><script></script> --></main>',
      '</div a="><!-- "><script></script><!-- -->'
    ]) {
      refuses(markup, executable);
    }
    refuses('<main><video></video></main>', /contains media content/);
    refuses('<main><AUDIO></AUDIO></main>', /contains media content/);
  });

  it('reads only a real href attribute as a link target', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const anchor of ['<a data-href="x">Leave</a>', '<a title="href=\'x\'">Leave</a>', '<a title=" href = \'https://example.com\'">Leave</a>', '<a href>Leave</a>']) {
      focusChat(bundle, `<main>${anchor}</main>`, []);
      const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
      assert.ok(compiled.html.includes(anchor), anchor);
    }
  });

  it('still refuses a link that a browser reads where this tokenizer sees a comment, raw text, or a value', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const markup of [
      '<svg><a xlink:href="https://example.com/x">Leave</a></svg>',
      '<main><a href=https://example.com/x href="/ok">Leave</a></main>',
      '<svg><style><a href="https://example.com/x">Leave</a></style></svg>',
      '</div a="><!-- "><a href="https://example.com/x"><!-- -->',
      '</div a="><p b=\'"><a href="https://example.com/x">\'>',
      '<noscript><p title="</noscript><a href=\'https://example.com/x\'>"></noscript>',
      '<main></main><a href="https://example.com/x" '
    ]) {
      focusChat(bundle, markup, []);
      assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /navigation|unsafe href/, markup);
    }
  });

  it('checks a resource only in a src or poster attribute of a tag', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const markup of ['<main>src="missing.png"</main>', '<main data-src="missing.png" title="poster=\'missing.png\'"></main>']) {
      focusChat(bundle, markup, []);
      assert.ok(compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }).html.includes('missing.png'), markup);
    }
    focusChat(bundle, '<main><img SRC = "missing.png"></main>', []);
    assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /is not a declared controlled asset/);
  });

  it('refuses a blocked element or attribute that a browser can read where the tokenizer reads something else', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const markup of [
      `<main></main></x a="><p a='">'<script>alert(1)</script>`,
      `<main></main></x a="><p a='">'<meta http-equiv="refresh" content="0;url=https://example.com/x">`,
      `<main></main><![CDATA[<p a='>'<script>alert(1)</script>`,
      `<main></main><!-- --><![CDATA[<p a='>'<iframe src="https://example.com/x"></iframe>`,
      `<main></main><![CDATA[><img x="]]><b title=" onerror=alert(1) y="z">`,
      `<main></main><![CDATA[><form x="]]><b title=" action=https://example.com/x y="z"><button>go</button></form>`,
      `<main></main></x a="><p q="><img x='" r=' onerror=alert(1) s='t'>`,
      `<main></main></x a="><!-- "><img x="--><b title=" onerror=alert(1) y="z">`,
      `<main></main><math><annotation-xml><style><img x="</style><b title=" onerror=alert(1) y="z"></annotation-xml></math>`,
      '<main></main></x a=" <title> <script src="a.js">'
    ]) {
      focusChat(bundle, markup, []);
      assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /executable, navigation, form/, markup);
    }
  });

  it('refuses an undeclared resource in any tag a browser could read', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const markup of [
      '<main></main><img src="https://example.com/x.png" ',
      '<main></main><img src="../../undeclared.png" ',
      '<main></main><![CDATA[><img src="https://example.com/x.png">]]>',
      '<main></main></x a="><!-- "><img src="https://example.com/x.png"><!-- -->',
      '<main></main><math><annotation-xml><style><img src="https://example.com/x.png"></style></annotation-xml></math>',
      '<main><!-- <img src="missing.png"> --></main>',
      `<main title="<img src='missing.png'>"></main>`,
      '<main></main></x a=" formaction=/f </p> onclick="e" <title> action=/h <img src="u.png">'
    ]) {
      focusChat(bundle, markup, []);
      assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /is not a declared controlled asset|must be a controlled relative path/, markup);
    }
  });

  it('refuses a resource that a slot moves out of raw text', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button?.prototype);
    bundle.prototypeSourceContents[button.prototype.source] = '<button data-blueprint-primitive="button" type="button"><svg><slot name="label"></slot></svg></button>';
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="button" state="normal"><style slot="label"><img src="https://example.com/moved.png"></style></blueprint-use></main>',
      [{ kind: 'primitive', id: 'button', reason: 'moved resource' }]
    );
    assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /must be a controlled relative path/);
  });

  it('refuses a resource with no quotes, because the compiler rewrites only quoted values', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const markup of ['<main><img src=https://example.com/x.png></main>', '<main><video-frame poster=missing.png></video-frame></main>']) {
      focusChat(bundle, markup, []);
      assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /Fix: put double quotes around/, markup);
    }
  });

  it('refuses a safe link in a tag that the compiler cannot rewrite, because a browser could read it as live', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    for (const markup of [
      '<main></main><![CDATA[><a href="/elsewhere">go</a>]]>',
      '<main></main></x a="><!-- "><a href="/elsewhere">go</a><!-- -->',
      '<main></main><math><annotation-xml><style><a href="/elsewhere">go</a></style></annotation-xml></math>',
      '<main><!-- <a href="/elsewhere">go</a> --></main>',
      '<main></main><a href="/elsewhere" '
    ]) {
      focusChat(bundle, markup, []);
      assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /Fix: delete that link/, markup);
    }
  });

  it('reads a deep or long source without a stack overflow or a long stall', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const started = performance.now();
    for (const opener of ['<!--', '<title>', '<textarea>', '<![CDATA[', '<!x', '<?x']) {
      focusChat(bundle, `<main></main>${opener.repeat(20_000)}`, []);
      assert.ok(compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }).html.includes('<main'), opener);
    }
    focusChat(bundle, `<main></main>${'<!--'.repeat(2_500)}${'a'.repeat(2_000_000)}`, []);
    compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.ok(performance.now() - started < 20_000);
  });

  it('refuses a source with too many unclosed tags, in bounded time, and names the fix', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const started = performance.now();
    focusChat(bundle, `<main></main>${'<a '.repeat(200_000)}>`, []);
    assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /too many unclosed tags.*Fix: close each tag/s);
    assert.ok(performance.now() - started < 20_000);
  });

  it('marks a section on each level of a composed screen, in document order', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const button = bundle.primitives.primitives.find(primitive => primitive.id === 'button');
    assert.ok(button?.prototype);
    bundle.prototypeSourceContents[button.prototype.source] = '<button data-blueprint-primitive="button" type="button"><i data-blueprint-section="inner"></i><slot name="label"/></button>';
    const screen = bundle.screens.screens.find(candidate => candidate.id === 'chat');
    assert.ok(screen?.prototype);
    focusChat(
      bundle,
      '<main><p data-blueprint-section="first"></p><blueprint-use kind="primitive" ref="button" state="normal" data-blueprint-section="forwarded"><b slot="label" data-blueprint-section="slotted">Go</b></blueprint-use><p data-blueprint-section="last"></p></main>',
      [{ kind: 'primitive', id: 'button', reason: 'section tag composition' }]
    );
    const first = screen.sections[0];
    screen.sections = ['first', 'forwarded', 'inner', 'slotted', 'last'].map(id => ({ ...first, id }));

    const { html } = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    const marked = [...html.matchAll(/data-blueprint-section-boundary-id="[^"]*\/([a-z]+)"/g)].map(match => match[1]);
    assert.deepEqual(marked, ['first', 'forwarded', 'inner', 'slotted', 'last']);
    assert.match(html, /<button [^>]*data-blueprint-section="forwarded"[^>]*data-blueprint-boundary-id=[^>]*data-blueprint-section-boundary-id="[^"]*\/forwarded">/);

    screen.sections = [first];
    assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /marks undeclared section "first"/);
    screen.sections = ['first', 'forwarded', 'inner', 'slotted', 'last'].map(id => ({ ...first, id }));
    bundle.prototypeSourceContents[chatSource] = bundle.prototypeSourceContents[chatSource].replace('"last"', '"first"');
    assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }), /marks section "first" more than once/);
  });

  it('preserves safe review destinations as inert metadata and rejects navigation-capable source', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const primitive = bundle.primitives.primitives.find(candidate => candidate.id === 'button');
    assert.ok(primitive?.prototype);
    bundle.prototypeSourceContents[primitive.prototype.source] = '<a data-blueprint-primitive="button"><span data-blueprint-slot="label">Open</span></a>';
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="button" state="normal" href="/auth"><span slot="label">Sign in</span></blueprint-use></main>',
      [{ kind: 'primitive', id: 'button', reason: 'href test' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /<a[^>]*data-blueprint-href="\/auth"/);
    assert.doesNotMatch(compiled.html, /<a[^>]*\shref=/);

    bundle.prototypeSourceContents[chatSource] = bundle.prototypeSourceContents[chatSource].replace('/auth', 'javascript:alert(1)');
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }),
      /received unsafe href/
    );

    for (const unsafeSource of [
      '<main><meta http-equiv="refresh" content="0;url=https://example.com"><p>Chat</p></main>',
      '<main><a href="https://example.com">Leave</a></main>',
      '<main><form action="/submit"><button>Submit</button></form></main>',
      '<main><button formaction="/submit">Submit</button></main>',
      '<main><base href="https://example.com"><p>Chat</p></main>',
      '<main><link rel="stylesheet" href="https://example.com/app.css"><p>Chat</p></main>',
      '<main><a href=https://example.com>Leave</a></main>',
      '<main><a href="/one" href="/two">Leave</a></main>',
      '<main><area href="https://example.com" alt="Leave"></main>',
      '<main><a title="a>b" href="https://example.com/x">Leave</a></main>',
      "<main><area alt='a>b' href='https://example.com/x'></main>",
      '<main><a data-note=a"b href="https://example.com/x">Leave</a></main>'
    ]) {
      const unsafe = structuredClone(bundle);
      unsafe.prototypeSourceContents[chatSource] = unsafeSource;
      assert.throws(
        () => compilePrototypeDocument({ bundle: unsafe, target: { kind: 'screen', id: 'chat' } }),
        /navigation|unsafe href|executable/
      );
    }
  });

  it('keeps a greater-than sign in another attribute of a safe link', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const screen = bundle.screens.screens.find(candidate => candidate.id === 'chat');
    assert.ok(screen?.prototype);
    const source = bundle.prototypeSourceContents[screen.prototype.source];
    bundle.prototypeSourceContents[screen.prototype.source] = source.replace(/<\/(\w+)>\s*$/, '<a title="a>b" href="/auth">Sign in</a></$1>');
    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /<a title="a>b" data-blueprint-href="\/auth"/);
    assert.doesNotMatch(compiled.html, /<a title="a>b" href=/);
  });

  it('requires observed reusable uses to exactly match the declared graph without optional renderedUses', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const screen = bundle.screens.screens.find(candidate => candidate.id === 'chat');
    assert.ok(screen?.prototype);
    delete screen.prototype.renderedUses;
    bundle.prototypeSourceContents[screen.prototype.source] = '<main data-blueprint-screen="chat">No composition</main>';

    assert.throws(
      () => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }),
      /rendered uses do not match its declared reusable dependencies/
    );
  });

  it('credits slot content to the boundary that wrote it unless the container declares it', async () => {
    const original = await loadProjectFromFs(fixtureRoot);
    acceptInSlot(original.primitives.primitives, 'alert-dialog', 'message', 'primitive:badge');
    const dialogWithBadge =
      '<main><blueprint-use kind="primitive" ref="alert-dialog" variant="neutral"><div slot="message"><blueprint-use kind="primitive" ref="badge" state="default"><span slot="label">Beta</span></blueprint-use></div></blueprint-use></main>';

    const authored = structuredClone(original);
    focusChat(authored, dialogWithBadge, [
      { kind: 'primitive', id: 'alert-dialog', reason: 'confirmation' },
      { kind: 'primitive', id: 'badge', reason: 'status inside the dialog message' }
    ]);
    const compiled = compilePrototypeDocument({ bundle: authored, target: { kind: 'screen', id: 'chat' } });
    assert.deepEqual(
      compiled.observedUses.map(use => `${use.sourceBoundaryId} -> ${use.targetBoundaryId}`),
      ['mira-ai/screen/chat -> mira-ai/primitive/alert-dialog', 'mira-ai/screen/chat -> mira-ai/primitive/badge']
    );
    assert.match(compiled.html, /data-blueprint-slot="message"><div><span data-blueprint-primitive="badge"[\s\S]*?Beta/);
    assert.doesNotMatch(compiled.html, /data-blueprint-slot-author/);

    const undeclared = structuredClone(original);
    focusChat(undeclared, dialogWithBadge, [{ kind: 'primitive', id: 'alert-dialog', reason: 'confirmation' }]);
    assert.throws(
      () => compilePrototypeDocument({ bundle: undeclared, target: { kind: 'screen', id: 'chat' } }),
      /screen "chat" renders undeclared primitive "badge" inside primitive "alert-dialog"\. Declare it on screen "chat"/
    );

    const containerOwned = structuredClone(undeclared);
    const dialog = containerOwned.primitives.primitives.find(primitive => primitive.id === 'alert-dialog');
    assert.ok(dialog);
    dialog.uses = [...(dialog.uses ?? []), { kind: 'primitive', id: 'badge', reason: 'every dialog carries a badge' }];
    const owned = compilePrototypeDocument({ bundle: containerOwned, target: { kind: 'screen', id: 'chat' } });
    assert.ok(owned.observedUses.some(use => use.sourceBoundaryId === 'mira-ai/primitive/alert-dialog' && use.id === 'badge'));
  });

  it('keeps the author credit when a component forwards slot content into its own reusable', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const promptCard = bundle.components.components.find(component => component.id === 'prompt-card');
    assert.ok(promptCard);
    promptCard.uses = [{ kind: 'primitive', id: 'surface', reason: 'card body' }];
    acceptInSlot(bundle.components.components, 'prompt-card', 'title', 'primitive:badge');
    acceptInSlot(bundle.primitives.primitives, 'surface', 'label', 'primitive:badge');
    bundle.prototypeSourceContents[promptCard.prototype.source] =
      '<article data-blueprint-component="prompt-card"><blueprint-use kind="primitive" ref="surface" variant="1"><span slot="label"><slot name="title"></slot></span></blueprint-use></article>';
    focusChat(
      bundle,
      '<main><blueprint-use kind="component" ref="prompt-card" state="default"><b slot="title"><blueprint-use kind="primitive" ref="badge" state="default"><span slot="label">New</span></blueprint-use></b></blueprint-use></main>',
      [
        { kind: 'component', id: 'prompt-card', reason: 'prompt' },
        { kind: 'primitive', id: 'badge', reason: 'title status' }
      ]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.ok(compiled.observedUses.some(use => use.sourceBoundaryId === 'mira-ai/screen/chat' && use.id === 'badge'));
    assert.match(compiled.html, /data-blueprint-primitive="surface"[\s\S]*data-blueprint-primitive="badge"[\s\S]*New/);
  });

  it('matches slot elements and slot placeholders by balanced tags', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const tableRow = bundle.primitives.primitives.find(primitive => primitive.id === 'table-row');
    assert.ok(tableRow);
    bundle.prototypeSourceContents[tableRow.prototype.source] =
      '<div data-blueprint-primitive="table-row" role="row"><div class="cells" data-blueprint-slot="cells"><div>Fallback</div><div>Row</div></div><span class="tail">Tail</span></div>';
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="table-row" state="default"><div slot="cells"><div class="cell">Name</div><div class="cell">Status</div></div></blueprint-use></main>',
      [{ kind: 'primitive', id: 'table-row', reason: 'custom cells' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(
      compiled.html,
      /<div class="cells" data-blueprint-slot="cells"><div><div class="cell">Name<\/div><div class="cell">Status<\/div><\/div><\/div><span class="tail">Tail<\/span><\/div>/
    );
    assert.doesNotMatch(compiled.html, /Fallback|Row<\/div>/);
  });

  it('rejects sources that forge the reserved slot author attribute', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    focusChat(
      bundle,
      '<main><blueprint-use kind="primitive" ref="badge" state="default" data-blueprint-slot-author="primitive:alert-dialog"></blueprint-use></main>',
      [{ kind: 'primitive', id: 'badge', reason: 'forgery' }]
    );
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } }),
      /cannot contain the reserved "data-blueprint-slot-author" attribute/
    );
  });

  it('blocks validation and readiness when governed source cannot compile', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    bundle.prototypeSourceContents[chatSource] = bundle.prototypeSourceContents[chatSource].replace(
      /<\/div>\s*$/,
      '<blueprint-use kind="component" ref="missing" state="default"></blueprint-use></div>'
    );

    const baseline = validateProject(bundle);
    const strict = validateProject(bundle, { mode: 'strict' });
    const readiness = createReadinessReport(bundle);
    assert.equal(baseline.ok, false);
    assert.equal(strict.ok, false);
    assert.match(baseline.errors.join('\n'), /Prototype source graph.*missing|renders undeclared component "missing"/);
    assert.equal(readiness.tier, 'blocked');
    assert.ok(readiness.blockers.some(item => /Prototype source graph.*missing|renders undeclared component "missing"/.test(item.message)));
  });

  it('keeps Umbra composition selectors attached to rendered component and primitive roots', async () => {
    const bundle = await loadProjectFromFs('fixtures/valid/umbra-gaming/design/blueprint');
    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'launch' }, state: 'default' });

    assert.doesNotMatch(compiled.html, /<blueprint-boundary\b|<blueprint-use\b/i);
    assert.match(compiled.html, /data-blueprint-component="mode-tile"/);
    assert.match(compiled.html, /data-blueprint-component="edition-card"/);
    assert.match(compiled.html, /Play free now/);
    const badgeCount = (compiled.html.match(/<\w[^>]*\sdata-blueprint-primitive="badge"/g) ?? []).length;
    assert.equal(badgeCount, 10, `launch should render 10 badge specimens, saw ${badgeCount}`);
    assert.match(
      compiled.html,
      /data-blueprint-component="edition-card"[\s\S]*data-blueprint-primitive="badge"/
    );
  });

  it('forwards declared primitive sizes to the rendered root and rejects undeclared ones', async () => {
    const bundle = await loadProjectFromFs('starter/design/blueprint');
    const button = { kind: 'primitive' as const, id: 'button' };
    const icon = compilePrototypeDocument({ bundle, target: button, state: 'normal', size: 'icon' });
    assert.match(icon.html, /<button[^>]*data-blueprint-size="icon"/);
    assert.throws(() => compilePrototypeDocument({ bundle, target: button, state: 'normal', size: 'xl' }), /does not declare size "xl"/);
    assert.throws(
      () => compilePrototypeDocument({ bundle, target: { kind: 'primitive', id: 'badge' }, state: 'default', size: 'sm' }),
      /does not declare size "sm"/
    );

    const source = 'prototype/components/action-cluster.html';
    bundle.prototypeSourceContents[source] = bundle.prototypeSourceContents[source].replace(
      /<blueprint-use kind="primitive" ref="button"/,
      '<blueprint-use kind="primitive" ref="button" size="sm"'
    );
    const cluster = compilePrototypeDocument({ bundle, target: { kind: 'component', id: 'action-cluster' } });
    assert.match(cluster.html, /<button[^>]*data-blueprint-size="sm"/);
  });

  it('exposes the frame preset safe-area insets to compiled screens', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const phone = bundle.manifest.framePresets.find(preset => preset.id === 'phone');
    assert.ok(phone);
    phone.safeArea = { top: 59, right: 20, bottom: 34, left: 20 };
    const framed = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' }, framePreset: phone });
    assert.match(framed.html, /--blueprint-safe-area-top:59px;--blueprint-safe-area-right:20px;--blueprint-safe-area-bottom:34px;--blueprint-safe-area-left:20px;/);
    const unframed = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(unframed.html, /--blueprint-safe-area-top:0px;/);
  });

  it('fails closed for undeclared uses, cycles, unsafe resources, and unsupported state', async () => {
    const original = await loadProjectFromFs(fixtureRoot);

    const undeclared = structuredClone(original);
    undeclared.prototypeSourceContents[chatSource] = undeclared.prototypeSourceContents[chatSource].replace('ref="insight-chart"', 'ref="metric-table"');
    assert.throws(
      () => compilePrototypeDocument({ bundle: undeclared, target: { kind: 'screen', id: 'chat' } }),
      /renders undeclared component "metric-table"/
    );

    const cyclic = structuredClone(original);
    const composer = cyclic.components.components.find(component => component.id === 'composer');
    assert.ok(composer);
    composer.uses.push({ kind: 'component', id: 'composer', reason: 'cycle fixture' });
    cyclic.prototypeSourceContents[composer.prototype.source] = '<div data-blueprint-component="composer"><blueprint-use kind="component" ref="composer" size="compact"></blueprint-use></div>';
    assert.throws(
      () => compilePrototypeDocument({ bundle: cyclic, target: { kind: 'component', id: 'composer' } }),
      /composition cycle detected/
    );

    const remote = structuredClone(original);
    remote.prototypeSourceContents[chatSource] = '<main><img src="https://example.com/tracker.png"></main>';
    assert.throws(
      () => compilePrototypeDocument({ bundle: remote, target: { kind: 'screen', id: 'chat' } }),
      /controlled relative path/
    );

    const media = structuredClone(original);
    media.prototypeSourceContents[chatSource] = '<main><video src="../assets/teaser.mp4" autoplay muted loop></video></main>';
    assert.throws(
      () => compilePrototypeDocument({ bundle: media, target: { kind: 'screen', id: 'chat' } }),
      /contains media content \(<video>\/<audio>\) that the isolated prototype host cannot play/
    );

    assert.throws(
      () => compilePrototypeDocument({ bundle: original, target: { kind: 'screen', id: 'chat' }, state: 'missing' }),
      /does not declare prototype state "missing"/
    );
  });

  it('inlines placed brand marks recolored by their declared variant tokens', async () => {
    const bundle = await loadProjectFromFs('fixtures/valid/meridian-finance/design/blueprint');
    const header = compilePrototypeDocument({ bundle, target: { kind: 'component', id: 'web-header' } });
    assert.deepEqual(header.brandMarks.map(mark => `${mark.id}:${mark.variant}`), ['globe:ink', 'wordmark:ink']);
    assert.match(
      header.html,
      /<svg[^>]*class="web-header__globe"[^>]*data-blueprint-brand-mark="globe"[^>]*style="color:var\(--app-color-foreground\);--brand-accent:var\(--app-color-accent\)"[^>]*aria-hidden="true">/
    );
    assert.match(header.html, /data-blueprint-brand-mark="wordmark"[^>]*--brand-accent:currentColor/);
    assert.doesNotMatch(header.html, /<blueprint-use/);

    const screen = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'transactions' } });
    assert.deepEqual(screen.brandMarks.map(mark => mark.sourceBoundaryId), [
      'meridian-finance/component/web-header',
      'meridian-finance/component/web-header'
    ]);
    assert.equal(screen.observedUses.some(use => use.id === 'globe'), false);
  });

  it('labels unhidden marks with the brand name and scopes their internal IDs', async () => {
    const bundle = await loadProjectFromFs('starter/design/blueprint');
    placeInActionCluster(bundle, '<blueprint-use kind="brand-mark" ref="mark" class="cluster-logo"></blueprint-use>');
    bundle.prototypeSourceContents['brand/mark.svg'] =
      '<?xml version="1.0"?><svg viewBox="0 0 8 8" width="8" height="8"><clipPath id="c"><rect width="8" height="8"/></clipPath><use href="#c"/><path clip-path="url(#c)" d="M0 0h8v8z"/></svg>';
    const cluster = compilePrototypeDocument({ bundle, target: { kind: 'component', id: 'action-cluster' } });
    assert.match(cluster.html, /<svg viewBox="0 0 8 8" class="cluster-logo" height="1em" data-blueprint-brand-mark="mark" role="img" aria-label="Starter App">/);
    assert.match(cluster.html, /<clipPath id="bp-brand-mark-c">/);
    assert.match(cluster.html, /<use href="#bp-brand-mark-c"\/>/);
    assert.match(cluster.html, /clip-path="url\(#bp-brand-mark-c\)"/);
    assert.doesNotMatch(cluster.html, /<\?xml/);
    assert.deepEqual(cluster.brandMarks, [{ sourceBoundaryId: 'starter-app/component/action-cluster', id: 'mark' }]);
  });

  it('fails closed for undeclared brand marks, variants, attributes, slot content, and unsafe sources', async () => {
    const original = await loadProjectFromFs('starter/design/blueprint');
    const cases: Array<[string, RegExp, (bundle: BlueprintProjectBundle) => void]> = [
      ['<blueprint-use kind="brand-mark" ref="seal"></blueprint-use>', /places brand mark "seal", which brand\.json does not declare/, () => {}],
      ['<blueprint-use kind="brand-mark" ref="mark" variant="neon"></blueprint-use>', /does not declare variant "neon"/, () => {}],
      ['<blueprint-use kind="brand-mark" ref="mark" style="color:red"></blueprint-use>', /unsupported <blueprint-use> attribute "style"/, () => {}],
      ['<blueprint-use kind="brand-mark" ref="mark" aria-hidden="false"></blueprint-use>', /accepts only aria-hidden="true"/, () => {}],
      ['<blueprint-use kind="brand-mark" ref="mark"><b>Logo</b></blueprint-use>', /cannot receive slot content/, () => {}],
      ['<blueprint-use kind="brand-mark" ref="mark"></blueprint-use>', /which brand\.json does not declare/, bundle => { delete bundle.brand; }],
      ['<blueprint-use kind="brand-mark" ref="mark"></blueprint-use>', /carries a stylesheet/, bundle => {
        bundle.prototypeSourceContents['brand/mark.svg'] = '<svg viewBox="0 0 8 8"><style>body{display:none}</style></svg>';
      }]
    ];
    for (const [markup, expected, mutate] of cases) {
      const bundle = structuredClone(original);
      placeInActionCluster(bundle, markup);
      mutate(bundle);
      assert.throws(() => compilePrototypeDocument({ bundle, target: { kind: 'component', id: 'action-cluster' } }), expected, markup);
    }

    const invalid = structuredClone(original);
    placeInActionCluster(invalid, '<blueprint-use kind="brand-mark" ref="seal"></blueprint-use>');
    assert.ok(validateProject(invalid).errors.some(error => /action-cluster.*places brand mark "seal"/.test(error)));
  });

  it('annotates declared section markers, including markers forwarded through blueprint-use', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const chat = compilePrototypeDocument({
      bundle,
      target: { kind: 'screen', id: 'chat' },
      state: 'default'
    });
    assert.match(chat.html, /<header class="chat__header" data-blueprint-section="header" data-blueprint-section-boundary-id="mira-ai\/section\/chat\/header">/);

    const forwarded = structuredClone(bundle);
    forwarded.prototypeSourceContents[chatSource] = forwarded.prototypeSourceContents[chatSource]
      .replace('<div class="dock" data-blueprint-section="composer">', '<div class="dock">')
      .replace('<blueprint-use kind="component" ref="composer"', '<blueprint-use kind="component" ref="composer" data-blueprint-section="composer"');
    const compiled = compilePrototypeDocument({ bundle: forwarded, target: { kind: 'screen', id: 'chat' } });
    const sectionRoot = compiled.html.match(/<[^>]*data-blueprint-section="composer"[^>]*>/)?.[0] ?? '';
    assert.match(sectionRoot, /data-blueprint-section-boundary-id="mira-ai\/section\/chat\/composer"/);
    assert.match(sectionRoot, /data-blueprint-boundary-id="mira-ai\/component\/composer"/);
  });

  it('rejects undeclared or repeated section markers and reports unmarked sections for strict handoff', async () => {
    const original = await loadProjectFromFs(fixtureRoot);
    const source = chatSource;

    const undeclared = structuredClone(original);
    undeclared.prototypeSourceContents[source] = undeclared.prototypeSourceContents[source].replace('<p class="stamp">', '<p class="stamp" data-blueprint-section="masthead">');
    assert.throws(
      () => compilePrototypeDocument({ bundle: undeclared, target: { kind: 'screen', id: 'chat' } }),
      /marks undeclared section "masthead"/
    );

    const repeated = structuredClone(original);
    repeated.prototypeSourceContents[source] = repeated.prototypeSourceContents[source].replace('<p class="stamp">', '<p class="stamp" data-blueprint-section="header">');
    assert.throws(
      () => compilePrototypeDocument({ bundle: repeated, target: { kind: 'screen', id: 'chat' } }),
      /marks section "header" more than once/
    );

    const unmarked = structuredClone(original);
    unmarked.prototypeSourceContents[source] = unmarked.prototypeSourceContents[source].replace(' data-blueprint-section="header"', '');
    assert.doesNotMatch(validateProject(unmarked).errors.join('\n'), /data-blueprint-section/);
    assert.match(validateProject(unmarked, { mode: 'strict' }).errors.join('\n'), /screen\.chat\.section\.header needs a data-blueprint-section="header" marker/);
    assert.ok(createReadinessReport(unmarked).blockers.some(item => item.path === 'screen.chat.section.header.marker'));
    assert.equal(createReadinessReport(original).items.some(item => item.path.endsWith('.marker')), false);
  });

  it('does not read a url in a stylesheet comment or string as an asset', async () => {
    for (const css of ['/* url(x.png) */', '.a::before { content: "url(x.png)"; }', ".a { background: /* url(x.png) */ none; }", '.a[title="url(x.png)"] { color: inherit; }']) {
      assert.ok(compileWithStyle(await loadProjectFromFs(assetFixtureRoot), css).includes(css), css);
    }
  });

  it('still checks and rewrites a real url in each spelling', async () => {
    for (const write of [
      (ref: string) => `url(${ref})`,
      (ref: string) => `url("${ref}")`,
      (ref: string) => `url('${ref}')`,
      (ref: string) => `url( "${ref}" )`,
      (ref: string) => `url(  ${ref}  )`,
      (ref: string) => `URL(${ref})`,
      (ref: string) => `Url("${ref}")`,
      (ref: string) => `image-set(url(${ref}) 1x)`
    ]) {
      await assert.rejects(
        async () => compileWithStyle(await loadProjectFromFs(assetFixtureRoot), `.a { background: ${write('x.png')}; }`),
        /Prototype resource "x\.png" from "prototype\/screens\/launch\.css" is not a declared controlled asset/,
        write('x.png')
      );
      const html = compileWithStyle(await loadProjectFromFs(assetFixtureRoot), `.a { background: ${write(declaredAsset)}; }`);
      assert.doesNotMatch(html, /\.\.\/assets\/art\/eclipse\.svg/, write(declaredAsset));
      assert.match(html, /\.a \{ background: (?:image-set\()?url\("data:image\/svg\+xml;base64,[^"]+"\)(?: 1x\))?; \}/, write(declaredAsset));
    }
  });

  it('keeps every other byte of a stylesheet while it rewrites a url', async () => {
    const css = `\n.a  {\tbackground :\n  url( ${declaredAsset} )  no-repeat /* url(x.png) */ , none ;;\r\n  content : "url(x.png)" ;\n}\n/* @import "./x.css"; */\n`;
    const [before, after] = css.split(`url( ${declaredAsset} )`);
    const html = compileWithStyle(await loadProjectFromFs(assetFixtureRoot), css);
    assert.ok(html.includes(before), 'keeps the bytes before the url');
    assert.ok(html.includes(after), 'keeps the bytes after the url');
    assert.ok(html.includes(`${before}url("data:image/svg+xml;base64,`), 'writes the url where it was');
  });

  it('does not read an import in a comment or a string as an import', async () => {
    for (const css of ['/* @import "./x.css"; */', '.a::before { content: "@import x.css"; }', ".a { color: inherit; /* @IMPORT url(x.css); */ }"]) {
      assert.ok(compileWithStyle(await loadProjectFromFs(assetFixtureRoot), css).includes(css), css);
    }
  });

  it('still refuses a real import in each spelling', async () => {
    for (const css of ['@import "./x.css";', '@IMPORT url(x.css);', '@import"./x.css";', '@media print { @import "./x.css"; }', '.a { color: inherit; } @import url(x.css);']) {
      await assert.rejects(
        async () => compileWithStyle(await loadProjectFromFs(assetFixtureRoot), css),
        /Prototype stylesheet "prototype\/screens\/launch\.css" cannot import external or undeclared stylesheets/,
        css
      );
    }
  });

  it('compiles and checks a stylesheet that postcss cannot parse', async () => {
    assert.match(compileWithStyle(await loadProjectFromFs(assetFixtureRoot), '.never-closed { color: inherit;'), /\.never-closed \{ color: inherit;/);
    assert.match(compileWithStyle(await loadProjectFromFs(assetFixtureRoot), '.a } .b { color: inherit; }'), /\.a \} \.b/);
    await assert.rejects(
      async () => compileWithStyle(await loadProjectFromFs(assetFixtureRoot), '.never-closed { background: url(x.png);'),
      /Prototype resource "x\.png" from "prototype\/screens\/launch\.css" is not a declared controlled asset/
    );
    await assert.rejects(
      async () => compileWithStyle(await loadProjectFromFs(assetFixtureRoot), '@import "./x.css"; .never-closed {'),
      /cannot import external or undeclared stylesheets/
    );
    assert.match(
      compileWithStyle(await loadProjectFromFs(assetFixtureRoot), `.never-closed { background: url(${declaredAsset});`),
      /\.never-closed \{ background: url\("data:image\/svg\+xml;base64,/
    );
  });

  it('still checks a url that a browser loads where postcss sees a comment or a string', async () => {
    for (const css of [
      '.a { content: "x\n; background-image: url(x.png); y: "; }',
      '.a { x: y\\/* ; background-image: url(x.png); z: */; }',
      '.a { x: URL(b/*c) ; background-image: url(x.png); d: */) ; }',
      '.a { x: URL(b"c) ; background-image: url(x.png); d: ") ; }',
      '.a { x: url( b/*c) ; background-image: url(x.png); d: */ ) ; }',
      '.a { x: u\\72l(b/*c) ; background-image: url(x.png); d: */) ; }'
    ]) {
      await assert.rejects(
        async () => compileWithStyle(await loadProjectFromFs(assetFixtureRoot), css),
        /is not a declared controlled asset/,
        css
      );
    }
  });

  it('accounts for overridden default-slot dependencies across all placeholder forms regardless of placement order', async () => {
    const slotForms: Array<{ label: string; slotId: string; template: string; override: string }> = [
      {
        label: 'data-blueprint-slot',
        slotId: 'field',
        template: '<div data-blueprint-component="defaulted-band"><div data-blueprint-slot="field"><blueprint-use kind="primitive" ref="badge" state="default"><span slot="label">Live</span></blueprint-use></div></div>',
        override: '<div slot="field">Loading</div>'
      },
      {
        label: 'named <slot>',
        slotId: 'field',
        template: '<div data-blueprint-component="defaulted-band"><slot name="field"><blueprint-use kind="primitive" ref="badge" state="default"><span slot="label">Live</span></blueprint-use></slot></div>',
        override: '<div slot="field">Loading</div>'
      },
      {
        label: 'default <slot>',
        slotId: 'default',
        template: '<div data-blueprint-component="defaulted-band"><slot><blueprint-use kind="primitive" ref="badge" state="default"><span slot="label">Live</span></blueprint-use></slot></div>',
        override: '<p>Loading</p>'
      }
    ];
    const validateWithVirtualBand = (bundle: BlueprintProjectBundle) => validateProject(bundle, {
      fileExists: filePath => existsSync(filePath) || filePath.endsWith('defaulted-band.html')
    });
    const appendUseToChat = (bundle: BlueprintProjectBundle, markup: string): void => {
      const chat = bundle.screens.screens.find(candidate => candidate.id === 'chat');
      assert.ok(chat?.prototype);
      chat.sections[0].uses.push({ kind: 'component', id: 'defaulted-band', reason: 'Loading band placement.' });
      if (chat.prototype.renderedUses) {
        chat.prototype.renderedUses.push({ kind: 'component', id: 'defaulted-band' });
      }
      bundle.prototypeSourceContents[chatSource] = bundle.prototypeSourceContents[chatSource].replace(/<\/div>\s*$/, `${markup}</div>`);
    };

    for (const form of slotForms) {
      const onlyOverrideBundle = await loadProjectFromFs(fixtureRoot);
      const [templateComponent] = onlyOverrideBundle.components.components;
      onlyOverrideBundle.prototypeSourceContents['prototype/components/defaulted-band.html'] = form.template;
      onlyOverrideBundle.components.components.push({
        ...structuredClone(templateComponent),
        id: 'defaulted-band',
        name: 'Defaulted band',
        uses: [{ kind: 'primitive', id: 'badge', reason: 'Default band badge.' }],
        unsupported: [],
        slots: [{ id: form.slotId, name: 'Field', description: 'Optional band field.', accepts: ['text', 'primitive:badge'] }],
        prototype: { source: 'prototype/components/defaulted-band.html', styles: [], localValueExceptions: [] }
      });

      const singleBundle = structuredClone(onlyOverrideBundle);
      appendUseToChat(singleBundle, `<blueprint-use kind="component" ref="defaulted-band">${form.override}</blueprint-use>`);
      const single = compilePrototypeDocument({ bundle: singleBundle, target: { kind: 'screen', id: 'chat' } });
      assert.match(single.html, /Loading/, form.label);
      assert.ok(single.observedUses.some(use => use.kind === 'component' && use.id === 'defaulted-band'), form.label);
      assert.equal(single.observedUses.some(use => use.sourceBoundaryId.endsWith('/defaulted-band') && use.id === 'badge'), false, form.label);
      const singleValidation = validateWithVirtualBand(singleBundle);
      assert.equal(singleValidation.ok, true, `${form.label}: ${singleValidation.errors.join('\n')}`);

      const mixedOrderBundle = structuredClone(onlyOverrideBundle);
      appendUseToChat(
        mixedOrderBundle,
        `<blueprint-use kind="component" ref="defaulted-band">${form.override}</blueprint-use><blueprint-use kind="component" ref="defaulted-band"></blueprint-use>`
      );
      const mixedOrder = compilePrototypeDocument({ bundle: mixedOrderBundle, target: { kind: 'screen', id: 'chat' } });
      assert.equal(mixedOrder.observedUses.filter(use => use.sourceBoundaryId.endsWith('/defaulted-band') && use.id === 'badge').length, 1, form.label);
      const mixedValidation = validateWithVirtualBand(mixedOrderBundle);
      assert.equal(mixedValidation.ok, true, `${form.label} mixed: ${mixedValidation.errors.join('\n')}`);

      const unusedDeclaredBundle = structuredClone(singleBundle);
      const band = unusedDeclaredBundle.components.components.find(component => component.id === 'defaulted-band');
      assert.ok(band);
      band.uses.push({ kind: 'primitive', id: 'icon', reason: 'Absent dependency.' });
      assert.throws(
        () => compilePrototypeDocument({ bundle: unusedDeclaredBundle, target: { kind: 'screen', id: 'chat' } }),
        /component "defaulted-band" rendered uses do not match its declared reusable dependencies/,
        `${form.label} unused declared`
      );
    }
  });

  it('accounts for nested uses authored inside replaced default slots and rejects undeclared ones', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const [templateComponent] = bundle.components.components;
    const onlyDefault = { default: 'default', values: [{ id: 'default', name: 'Default', description: 'Default value.' }] };
    bundle.prototypeSourceContents['prototype/components/inner-box.html'] = '<section data-blueprint-component="inner-box"><div data-blueprint-slot="body">Empty</div></section>';
    bundle.prototypeSourceContents['prototype/components/outer-band.html'] =
      '<div data-blueprint-component="outer-band"><div data-blueprint-slot="main"><blueprint-use kind="component" ref="inner-box"><div slot="body"><blueprint-use kind="primitive" ref="badge" state="default"><span slot="label">Live</span></blueprint-use></div></blueprint-use></div></div>';
    bundle.components.components.push(
      {
        ...structuredClone(templateComponent),
        id: 'inner-box',
        name: 'Inner box',
        uses: [{ kind: 'primitive', id: 'button', reason: 'baseline' }],
        variants: structuredClone(onlyDefault),
        sizes: structuredClone(onlyDefault),
        states: structuredClone(onlyDefault),
        unsupported: [],
        slots: [{ id: 'body', name: 'Body', description: 'Box body.', accepts: ['text', 'primitive:badge'] }],
        prototype: { source: 'prototype/components/inner-box.html', styles: [], localValueExceptions: [] }
      },
      {
        ...structuredClone(templateComponent),
        id: 'outer-band',
        name: 'Outer band',
        uses: [
          { kind: 'component', id: 'inner-box', reason: 'default box container' },
          { kind: 'primitive', id: 'badge', reason: 'default slotted badge authored by outer-band' }
        ],
        variants: structuredClone(onlyDefault),
        sizes: structuredClone(onlyDefault),
        states: structuredClone(onlyDefault),
        unsupported: [],
        slots: [{ id: 'main', name: 'Main', description: 'Main region.', accepts: ['text', 'component:inner-box'] }],
        prototype: { source: 'prototype/components/outer-band.html', styles: [], localValueExceptions: [] }
      }
    );
    const innerBox = bundle.components.components.find(component => component.id === 'inner-box');
    assert.ok(innerBox);
    innerBox.uses = [];
    focusChat(
      bundle,
      '<main><blueprint-use kind="component" ref="outer-band"><p slot="main">Overridden</p></blueprint-use></main>',
      [{ kind: 'component', id: 'outer-band', reason: 'overridden outer band' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /Overridden/);
    assert.equal(inspectPrototypeSourceGraph(bundle).filter(issue => issue.boundaryId.endsWith('/outer-band') || issue.boundaryId.endsWith('/chat')).length, 0);

    const missingCredit = structuredClone(bundle);
    const outer = missingCredit.components.components.find(component => component.id === 'outer-band');
    assert.ok(outer);
    outer.uses = [{ kind: 'component', id: 'inner-box', reason: 'container only' }];
    assert.throws(
      () => compilePrototypeDocument({ bundle: missingCredit, target: { kind: 'component', id: 'outer-band' } }),
      /outer-band" renders undeclared primitive "badge" inside component "inner-box"/
    );
  });

  it('replaces slots in a single pass without rewriting data-blueprint-slot markup supplied inside another slot', async () => {
    const bundle = await loadProjectFromFs(fixtureRoot);
    const [templateComponent] = bundle.components.components;
    bundle.prototypeSourceContents['prototype/components/two-slot.html'] =
      '<div data-blueprint-component="two-slot"><blueprint-use kind="primitive" ref="badge" state="default"><span slot="label">Item</span></blueprint-use><div data-blueprint-slot="a">A</div><div data-blueprint-slot="b">B</div></div>';
    bundle.components.components.push({
      ...structuredClone(templateComponent),
      id: 'two-slot',
      name: 'Two slot',
      uses: [{ kind: 'primitive', id: 'badge', reason: 'Item badge.' }],
      unsupported: [],
      slots: [
        { id: 'a', name: 'A', description: 'First slot.', accepts: ['text'] },
        { id: 'b', name: 'B', description: 'Second slot.', accepts: ['text'] }
      ],
      prototype: { source: 'prototype/components/two-slot.html', styles: [], localValueExceptions: [] }
    });
    focusChat(
      bundle,
      '<main><blueprint-use kind="component" ref="two-slot"><div slot="a"><span data-blueprint-slot="b">Keep literal inside A</span></div><div slot="b">Updated B</div></blueprint-use></main>',
      [{ kind: 'component', id: 'two-slot', reason: 'two-slot test' }]
    );

    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'chat' } });
    assert.match(compiled.html, /data-blueprint-slot="a"><div><span data-blueprint-slot="b">Keep literal inside A<\/span><\/div><\/div>/);
    assert.match(compiled.html, /data-blueprint-slot="b"><div>Updated B<\/div><\/div>/);
  });

  it('parses component selectors through the public boundary-address contract', () => {
    assert.deepEqual(parseBoundarySelector('component:insight-chart'), {
      kind: 'component',
      id: 'insight-chart'
    });
  });
});

function compileWithStyle(bundle: BlueprintProjectBundle, css: string): string {
  bundle.prototypeSourceContents['prototype/screens/launch.css'] += `\n${css}\n`;
  return compilePrototypeDocument({ bundle, target: { kind: 'screen', id: 'launch' }, state: 'default' }).html;
}

function focusChat(bundle: BlueprintProjectBundle, markup: string, uses: BoundaryDependency[]): void {
  const screen = bundle.screens.screens.find(candidate => candidate.id === 'chat');
  assert.ok(screen?.prototype);
  screen.sections = [{ ...screen.sections[0], uses }];
  delete screen.prototype.renderedUses;
  bundle.prototypeSourceContents[chatSource] = markup;
}

function acceptInSlot(reusables: ReusableDefinition[], reusableId: string, slotId: string, accept: string): void {
  const slot = reusables.find(reusable => reusable.id === reusableId)?.slots.find(candidate => candidate.id === slotId);
  assert.ok(slot, `expected ${reusableId} slot ${slotId}`);
  slot.accepts.push(accept);
}

function placeInActionCluster(bundle: BlueprintProjectBundle, markup: string): void {
  const source = 'prototype/components/action-cluster.html';
  bundle.prototypeSourceContents[source] = bundle.prototypeSourceContents[source].replace('>', `>${markup}`);
}

function escapeRegExpForTest(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
