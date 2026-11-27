import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { parseColorWithAlpha } from '../../src/core/color';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle } from '../../src/core/types';
import { compilePrototypeDocument, compilePrototypeShadow } from '../../src/prototype/compiler';
import { applyReferenceFoundation, loadReferenceFoundationSuites } from '../support/reference-foundations';

const starterRoot = 'starter/design/blueprint';
const NON_ELLIPSIS_CONTROLS = new Set([
  'button',
  'badge',
  'segmented-control',
  'otp-input',
  'alert-dialog',
  'bottom-sheet',
  'toast',
  'tabs'
]);

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function assertContained(inner: Box, outer: Box, label: string): void {
  assert.ok(inner.width > 0 && inner.height > 0, `${label}: empty inner box ${JSON.stringify(inner)}`);
  assert.ok(
    inner.left >= outer.left - 0.5 &&
      inner.right <= outer.right + 0.5 &&
      inner.top >= outer.top - 0.5 &&
      inner.bottom <= outer.bottom + 0.5,
    `${label}: inner ${JSON.stringify(inner)} escapes outer ${JSON.stringify(outer)}`
  );
}

async function renderPrimitive(
  page: Page,
  bundle: BlueprintProjectBundle,
  id: string,
  options: { variant?: string; size?: string; state?: string } = {}
): Promise<void> {
  const { html } = compilePrototypeDocument({
    bundle,
    target: { kind: 'primitive', id },
    ...options
  });
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
}

describe('reference foundation suites in Chromium', () => {
  let browser: Browser;
  let page: Page;

  before(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  });

  after(async () => {
    await page?.close();
    await browser?.close();
  });

  it('renders all 33 unmodified starter primitives cleanly and diverges visually across all 4 suites', async () => {
    const starter = await loadProjectFromFs(starterRoot);
    const suites = await loadReferenceFoundationSuites();

    const expectedBodyBg: Record<string, string> = {
      glassmorphic: 'rgb(11, 16, 32)',
      retro: 'rgb(242, 234, 216)',
      brutalist: 'rgb(244, 241, 234)',
      'heavy-typographic': 'rgb(250, 247, 242)'
    };

    for (const suite of suites) {
      const bundle = applyReferenceFoundation(starter, suite);

      for (const primitive of bundle.primitives.primitives) {
        await renderPrimitive(page, bundle, primitive.id);
        const metrics = await page.evaluate(
          ({ id, checkScroll }) => {
            const root = document.querySelector<HTMLElement>(`[data-blueprint-primitive="${id}"]`);
            if (!root) return null;
            const rect = root.getBoundingClientRect();
            return {
              width: rect.width,
              height: rect.height,
              right: rect.right,
              scrollWidth: root.scrollWidth,
              clientWidth: root.clientWidth,
              bodyBg: getComputedStyle(document.body).backgroundColor,
              checkScroll
            };
          },
          { id: primitive.id, checkScroll: NON_ELLIPSIS_CONTROLS.has(primitive.id) }
        );
        assert.ok(metrics, `${suite.id}/${primitive.id} root did not render`);
        assert.equal(metrics.bodyBg, expectedBodyBg[suite.id], `${suite.id}/${primitive.id} body background mismatch`);
        assert.ok(metrics.width > 0, `${suite.id}/${primitive.id} width must be > 0`);
        if (primitive.id !== 'separator') {
          assert.ok(metrics.height > 0, `${suite.id}/${primitive.id} height must be > 0`);
        }
        assert.ok(metrics.right <= 376, `${suite.id}/${primitive.id} overflowed 375px viewport (right=${metrics.right})`);
        if (metrics.checkScroll) {
          assert.ok(
            metrics.scrollWidth <= metrics.clientWidth + 1,
            `${suite.id}/${primitive.id} clipped horizontally (${metrics.scrollWidth} > ${metrics.clientWidth})`
          );
        }
      }

      // Inner-part geometric containment across suites
      await renderPrimitive(page, bundle, 'switch', { state: 'off' });
      const switchOff = await page.evaluate(() => {
        const track = document.querySelector('.switch__track')!.getBoundingClientRect();
        const thumb = document.querySelector('.switch__thumb')!.getBoundingClientRect();
        return { track, thumb };
      });
      assertContained(switchOff.thumb, switchOff.track, `${suite.id}/switch[off]`);

      await renderPrimitive(page, bundle, 'switch', { state: 'on' });
      const switchOn = await page.evaluate(() => {
        const track = document.querySelector('.switch__track')!.getBoundingClientRect();
        const thumb = document.querySelector('.switch__thumb')!.getBoundingClientRect();
        return { track, thumb };
      });
      assertContained(switchOn.thumb, switchOn.track, `${suite.id}/switch[on]`);
      const offCenterX = (switchOff.thumb.left + switchOff.thumb.right) / 2;
      const onCenterX = (switchOn.thumb.left + switchOn.thumb.right) / 2;
      assert.ok(onCenterX > offCenterX, `${suite.id}/switch[on] thumb did not move right`);

      await renderPrimitive(page, bundle, 'checkbox', { state: 'on' });
      const checkbox = await page.evaluate(() => ({
        box: document.querySelector('.checkbox__box')!.getBoundingClientRect(),
        check: document.querySelector('.checkbox__check')!.getBoundingClientRect()
      }));
      assertContained(checkbox.check, checkbox.box, `${suite.id}/checkbox[on]`);

      await renderPrimitive(page, bundle, 'radio', { state: 'on' });
      const radio = await page.evaluate(() => ({
        box: document.querySelector('.radio__box')!.getBoundingClientRect(),
        dot: document.querySelector('.radio__dot')!.getBoundingClientRect()
      }));
      assertContained(radio.dot, radio.box, `${suite.id}/radio[on]`);

      await renderPrimitive(page, bundle, 'slider');
      const slider = await page.evaluate(() => ({
        root: document.querySelector('[data-blueprint-primitive="slider"]')!.getBoundingClientRect(),
        thumb: document.querySelector('.slider__thumb')!.getBoundingClientRect()
      }));
      assertContained(slider.thumb, slider.root, `${suite.id}/slider`);

      await renderPrimitive(page, bundle, 'otp-input', { state: 'filled' });
      const otpOverflow = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.otp-input__cell')].map(cell => ({
          sw: cell.scrollWidth,
          cw: cell.clientWidth,
          sh: cell.scrollHeight,
          ch: cell.clientHeight
        }))
      );
      for (const cell of otpOverflow) {
        assert.ok(cell.sw <= cell.cw + 1 && cell.sh <= cell.ch + 1, `${suite.id}/otp-input cell overflow: ${JSON.stringify(cell)}`);
      }

      await renderPrimitive(page, bundle, 'progress', { state: 'value' });
      const progress = await page.evaluate(() => ({
        track: document.querySelector('.progress__track')!.getBoundingClientRect(),
        bar: document.querySelector('.progress__bar')!.getBoundingClientRect()
      }));
      assertContained(progress.bar, progress.track, `${suite.id}/progress[value]`);

      // Suite-specific computed visual grammar checks
      if (suite.id === 'glassmorphic') {
        await renderPrimitive(page, bundle, 'card');
        const cardStyle = await page.evaluate(() => {
          const s = getComputedStyle(document.querySelector('[data-blueprint-primitive="card"]')!);
          return { blur: s.backdropFilter, bg: s.backgroundColor, radius: s.borderRadius };
        });
        assert.match(cardStyle.blur, /blur\(18px\)/);
        const cardAlpha = parseColorWithAlpha(cardStyle.bg)?.alpha;
        assert.ok(cardAlpha !== undefined && cardAlpha < 1, `glassmorphic card background should be translucent, got ${cardStyle.bg}`);
        assert.equal(cardStyle.radius, '20px');

        await renderPrimitive(page, bundle, 'button', { variant: 'secondary' });
        const btnStyle = await page.evaluate(() => {
          const s = getComputedStyle(document.querySelector('[data-blueprint-primitive="button"]')!);
          return { blur: s.backdropFilter, bg: s.backgroundColor };
        });
        assert.match(btnStyle.blur, /blur\(18px\)/);
        const btnAlpha = parseColorWithAlpha(btnStyle.bg)?.alpha;
        assert.ok(btnAlpha !== undefined && btnAlpha < 1, `glassmorphic button background should be translucent, got ${btnStyle.bg}`);

        await renderPrimitive(page, bundle, 'alert-dialog');
        const dialogBlur = await page.evaluate(() => getComputedStyle(document.querySelector('[data-blueprint-primitive="alert-dialog"]')!).backdropFilter);
        assert.match(dialogBlur, /blur\(24px\)/);
      }

      if (suite.id === 'retro') {
        for (const id of ['card', 'button'] as const) {
          await renderPrimitive(page, bundle, id);
          const s = await page.evaluate(name => {
            const c = getComputedStyle(document.querySelector(`[data-blueprint-primitive="${name}"]`)!);
            return { style: c.borderTopStyle, width: c.borderTopWidth, shadow: c.boxShadow };
          }, id);
          assert.equal(s.style, 'double');
          assert.equal(s.width, '3px');
          assert.notEqual(s.shadow, 'none');
        }
        await renderPrimitive(page, bundle, 'separator');
        const sepStyle = await page.evaluate(() => getComputedStyle(document.querySelector('[data-blueprint-primitive="separator"]')!).borderTopStyle);
        assert.equal(sepStyle, 'dashed');

        await renderPrimitive(page, bundle, 'badge');
        const badgeRadius = await page.evaluate(() => getComputedStyle(document.querySelector('[data-blueprint-primitive="badge"]')!).borderRadius);
        assert.equal(badgeRadius, '4px');
      }

      if (suite.id === 'brutalist') {
        for (const [id, selector] of [
          ['card', '[data-blueprint-primitive="card"]'],
          ['button', '[data-blueprint-primitive="button"]'],
          ['badge', '[data-blueprint-primitive="badge"]'],
          ['input', '.input__control'],
          ['switch', '.switch__track']
        ] as const) {
          await renderPrimitive(page, bundle, id);
          const radius = await page.evaluate(sel => getComputedStyle(document.querySelector(sel)!).borderRadius, selector);
          assert.equal(radius, '0px', `brutalist ${id} should have 0px radius`);
        }
        await renderPrimitive(page, bundle, 'button');
        const btn = await page.evaluate(() => {
          const s = getComputedStyle(document.querySelector('[data-blueprint-primitive="button"]')!);
          return { width: s.borderTopWidth, shadow: s.boxShadow, duration: s.transitionDuration, transform: s.textTransform };
        });
        assert.equal(btn.width, '3px');
        assert.notEqual(btn.shadow, 'none');
        assert.equal(btn.duration, '0s, 0s, 0s, 0s');
        assert.equal(btn.transform, 'uppercase');

        await renderPrimitive(page, bundle, 'card');
        const card = await page.evaluate(() => {
          const s = getComputedStyle(document.querySelector('[data-blueprint-primitive="card"]')!);
          return { width: s.borderTopWidth, shadow: s.boxShadow };
        });
        assert.equal(card.width, '3px');
        assert.notEqual(card.shadow, 'none');
      }

      if (suite.id === 'heavy-typographic') {
        await renderPrimitive(page, bundle, 'text', { size: 'display' });
        const displayType = await page.evaluate(() => {
          const s = getComputedStyle(document.querySelector('[data-blueprint-primitive="text"]')!);
          return { size: s.fontSize, weight: s.fontWeight, transform: s.textTransform };
        });
        assert.equal(displayType.size, '54px');
        assert.equal(displayType.weight, '900');
        assert.equal(displayType.transform, 'uppercase');

        for (const id of ['card', 'button'] as const) {
          await renderPrimitive(page, bundle, id);
          const s = await page.evaluate(name => {
            const c = getComputedStyle(document.querySelector(`[data-blueprint-primitive="${name}"]`)!);
            return { shadow: c.boxShadow, radius: c.borderRadius };
          }, id);
          assert.equal(s.shadow, 'none');
          assert.equal(s.radius, '0px');
        }

        await renderPrimitive(page, bundle, 'skeleton');
        const skeletonHeight = await page.evaluate(() => document.querySelector('.skeleton__line')!.getBoundingClientRect().height);
        assert.equal(skeletonHeight, 17);
      }
    }
  });

  it('derives concentric corner radii across nested containers in document and shadow DOM', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const compiled = compilePrototypeDocument({ bundle, target: { kind: 'primitive', id: 'card' } });
    const shadow = compilePrototypeShadow({ bundle, target: { kind: 'primitive', id: 'card' } });
    const nestingMarkup = `
      <div id="s1" data-blueprint-surface data-blueprint-container style="--blueprint-container-radius: 24px; --blueprint-container-padding: 12px; border-radius: var(--blueprint-radius-outer); padding: 12px;">
        <div id="s2" data-blueprint-container style="--blueprint-container-padding: 4px; border-radius: var(--blueprint-radius-outer); padding: 4px;">
          <div id="leaf2" style="border-radius: var(--blueprint-radius-inner);"></div>
          <div id="s3" data-blueprint-surface style="--blueprint-container-padding: 2px; border-radius: var(--blueprint-radius-outer); padding: 2px;">
            <div id="leaf3" style="border-radius: var(--blueprint-radius-inner);"></div>
          </div>
        </div>
        <div id="s2nopad" data-blueprint-container style="border-radius: var(--blueprint-radius-outer);">
          <div id="s3nopad" data-blueprint-container style="border-radius: var(--blueprint-radius-outer);"></div>
        </div>
      </div>
      <div id="standalone" data-blueprint-container style="--blueprint-container-radius: 10px; border-radius: var(--blueprint-radius-outer);"></div>
    `;
    await page.setContent(compiled.html, { waitUntil: 'domcontentloaded' });
    const documentRadii = await page.evaluate(markup => {
      document.body.innerHTML = markup;
      return {
        s1: getComputedStyle(document.getElementById('s1')!).borderTopLeftRadius,
        s2: getComputedStyle(document.getElementById('s2')!).borderTopLeftRadius,
        leaf2: getComputedStyle(document.getElementById('leaf2')!).borderTopLeftRadius,
        s3: getComputedStyle(document.getElementById('s3')!).borderTopLeftRadius,
        leaf3: getComputedStyle(document.getElementById('leaf3')!).borderTopLeftRadius,
        s2nopad: getComputedStyle(document.getElementById('s2nopad')!).borderTopLeftRadius,
        s3nopad: getComputedStyle(document.getElementById('s3nopad')!).borderTopLeftRadius,
        standalone: getComputedStyle(document.getElementById('standalone')!).borderTopLeftRadius
      };
    }, nestingMarkup);

    await page.setContent('<!doctype html><html><body></body></html>', { waitUntil: 'domcontentloaded' });
    const shadowRadii = await page.evaluate(({ tokenCss, css, markup }) => {
      const host = document.createElement('div');
      document.body.append(host);
      const shadowRoot = host.attachShadow({ mode: 'open' });
      shadowRoot.innerHTML = `<style>${tokenCss}\n${css}</style><div class="bp-shadow-root"><div class="bp-shadow-body">${markup}</div></div>`;
      return {
        s1: getComputedStyle(shadowRoot.querySelector('#s1')!).borderTopLeftRadius,
        s2: getComputedStyle(shadowRoot.querySelector('#s2')!).borderTopLeftRadius,
        leaf2: getComputedStyle(shadowRoot.querySelector('#leaf2')!).borderTopLeftRadius,
        s3: getComputedStyle(shadowRoot.querySelector('#s3')!).borderTopLeftRadius,
        leaf3: getComputedStyle(shadowRoot.querySelector('#leaf3')!).borderTopLeftRadius,
        s2nopad: getComputedStyle(shadowRoot.querySelector('#s2nopad')!).borderTopLeftRadius,
        s3nopad: getComputedStyle(shadowRoot.querySelector('#s3nopad')!).borderTopLeftRadius,
        standalone: getComputedStyle(shadowRoot.querySelector('#standalone')!).borderTopLeftRadius
      };
    }, { tokenCss: shadow.tokenCss, css: shadow.css, markup: nestingMarkup });

    const expectedRadii = {
      s1: '24px',
      s2: '12px',
      leaf2: '8px',
      s3: '8px',
      leaf3: '6px',
      s2nopad: '12px',
      s3nopad: '12px',
      standalone: '10px'
    };
    assert.deepEqual(documentRadii, expectedRadii);
    assert.deepEqual(shadowRadii, expectedRadii);
  });

  it('auto-derives monotonic OKLCH surface levels when surface-2..6 are omitted', async () => {
    const lightBundle = structuredClone(await loadProjectFromFs(starterRoot));
    const colorGroup = lightBundle.tokens.tokenGroups.find(group => group.id === 'color')!;
    colorGroup.tokens = colorGroup.tokens.filter(token => !/^surface-[2-6]$/.test(token.id));
    await renderPrimitive(page, lightBundle, 'surface', { variant: '1' });
    const lightComputed = await page.evaluate(() => {
      const outer = document.querySelector<HTMLElement>('[data-blueprint-primitive="surface"]')!;
      const nested = outer.querySelector<HTMLElement>('.surface__nested')!;
      return {
        s1: getComputedStyle(outer).backgroundColor,
        s2: getComputedStyle(nested).backgroundColor
      };
    });
    const s1Rgb = parseColorWithAlpha(lightComputed.s1)?.rgb;
    const s2Rgb = parseColorWithAlpha(lightComputed.s2)?.rgb;
    assert.ok(s1Rgb && s2Rgb && s2Rgb[0] < s1Rgb[0], `expected auto-derived light surface-2 (${s2Rgb}) darker than surface (${s1Rgb})`);
  });
});
