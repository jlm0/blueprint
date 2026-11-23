import assert from 'node:assert/strict';
import test from 'node:test';
import { scopeCssForShadowRoot } from '../../src/core/css';

test('scopeCssForShadowRoot rewrites document roots, standalone :root, and compounds without breaking keyframes', () => {
  const input = [
    ':root { --accent: #2563eb; }',
    ':root[data-theme="dark"] .card { color: var(--accent); }',
    'html { font-size: 16px; }',
    'html > body .shell { display: grid; }',
    '@keyframes fade { from { opacity: 0; } to { opacity: 1; } }'
  ].join('\n');

  const scoped = scopeCssForShadowRoot(input, { viewportWidth: 390, viewportHeight: 844 });
  assert.match(scoped.css, /:host,\s*\.bp-shadow-root\s*\{\s*--accent:\s*#2563eb;/);
  assert.match(scoped.css, /\.bp-shadow-root\[data-theme="dark"\] \.card/);
  assert.match(scoped.css, /\.bp-shadow-root\s*\{\s*font-size:\s*16px;/);
  assert.match(scoped.css, /\.bp-shadow-root > \.bp-shadow-body \.shell/);
  assert.match(scoped.css, /@keyframes fade \{\s*from \{ opacity: 0; \}\s*to \{ opacity: 1; \}/);
});

test('scopeCssForShadowRoot extracts @font-face declarations cleanly', () => {
  const input = `
    @font-face {
      font-family: "Inter";
      src: url(/fonts/inter.woff2) format("woff2");
    }
    @layer blueprint-screen {
      .title { font-family: "Inter", sans-serif; }
    }
  `;

  const scoped = scopeCssForShadowRoot(input, { viewportWidth: 1440, viewportHeight: 900 });
  assert.equal(scoped.fontFaces.length, 1);
  assert.match(scoped.fontFaces[0]!, /font-family:\s*"Inter"/);
  assert.doesNotMatch(scoped.css, /@font-face/);
  assert.match(scoped.css, /@layer blueprint-screen/);
});

test('scopeCssForShadowRoot statically evaluates width, height, orientation, and range @media while keeping prefers-reduced-motion', () => {
  const input = `
    @layer blueprint-screen {
      @media (max-width: 767px) {
        .mobile-only { display: block; }
      }
      @media (min-width: 1024px) {
        .desktop-only { display: flex; }
      }
      @media (400px <= width <= 900px) {
        .tablet { color: red; }
      }
      @media screen and (orientation: portrait) {
        .portrait { padding: 12px; }
      }
      @media (min-width: 320px) and (prefers-reduced-motion: reduce) {
        .card { transition: none; }
      }
      @media print {
        .no-print { display: none; }
      }
    }
  `;

  const mobile = scopeCssForShadowRoot(input, { viewportWidth: 390, viewportHeight: 844 });
  assert.match(mobile.css, /\.mobile-only \{/);
  assert.match(mobile.css, /\.portrait \{/);
  assert.doesNotMatch(mobile.css, /\.desktop-only/);
  assert.doesNotMatch(mobile.css, /\.tablet/);
  assert.doesNotMatch(mobile.css, /\.no-print/);
  assert.match(mobile.css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(mobile.css, /min-width:\s*320px/);

  const desktop = scopeCssForShadowRoot(input, { viewportWidth: 1440, viewportHeight: 900 });
  assert.doesNotMatch(desktop.css, /\.mobile-only/);
  assert.doesNotMatch(desktop.css, /\.portrait/);
  assert.match(desktop.css, /\.desktop-only \{/);
});

test('scopeCssForShadowRoot rewrites viewport units to exact container pixel metrics and leaves url() paths intact', () => {
  const input = `
    body {
      min-height: 100vh;
      width: 50vw;
      padding: clamp(12px, 4vw, 24px);
      gap: 2vmin;
      margin-top: calc(100dvh - 64px);
      background-image: url("/assets/100vw-hero.png");
    }
  `;

  const scoped = scopeCssForShadowRoot(input, { viewportWidth: 390, viewportHeight: 844 });
  assert.match(scoped.css, /min-height:\s*844px;/);
  assert.match(scoped.css, /width:\s*195px;/);
  assert.match(scoped.css, /padding:\s*clamp\(12px,\s*15\.6px,\s*24px\);/);
  assert.match(scoped.css, /gap:\s*7\.8px;/);
  assert.match(scoped.css, /margin-top:\s*calc\(844px - 64px\);/);
  assert.match(scoped.css, /url\("\/assets\/100vw-hero\.png"\)/);
});
