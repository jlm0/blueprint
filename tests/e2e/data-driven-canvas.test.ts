import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { inferPrimitiveFamily, primitiveCellWidth, reusableWidthPresets } from '../../src/app/primitive-families';
import { boundaryId } from '../../src/core/address';
import { canvasLocationParams } from '../../src/core/canvas-location';
import { deriveSurfaceLadder, parseOpaqueColor } from '../../src/core/color';
import { loadProjectFromFs } from '../../src/core/load';
import { reusableSpecimens } from '../../src/core/reusable-contract';
import { validateVisibleBoundaryRecords, type VisibleBoundaryRecord } from '../../src/core/review';
import type { BlueprintProjectBundle } from '../../src/core/types';
import { validateProject } from '../../src/prototype/validate-project';

const starterRoot = 'starter/design/blueprint';
const miraRoot = 'fixtures/valid/mira-ai/design/blueprint';
const umbraRoot = 'fixtures/valid/umbra-gaming/design/blueprint';
const meridianRoot = 'fixtures/valid/meridian-finance/design/blueprint';

let server: ViteDevServer;
let browser: Browser;
let baseUrl: string;

describe('Blueprint data-driven pages and screens canvas', () => {
  before(async () => {
    server = await createServer({
      logLevel: 'error',
      server: {
        host: '127.0.0.1',
        port: 0
      }
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address !== 'object') {
      throw new Error('Vite test server did not expose a port.');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch();
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  it('opens every foundation, primitive, and component as its own page from the sub-navigation', async () => {
    const bundles = await Promise.all([starterRoot, miraRoot, umbraRoot, meridianRoot].map(root => loadProjectFromFs(root)));
    const allPrimitiveIds = new Set(bundles.flatMap(bundle => bundle.primitives.primitives.map(primitive => primitive.id)));

    for (const bundle of bundles) {
      const projectId = bundle.manifest.project.id;
      const page = await openDocumentSection(bundle, 'foundations');
      try {
        const records: VisibleBoundaryRecord[] = [];
        assert.deepEqual(
          await navItemIds(page),
          [...(bundle.brand ? ['brand'] : []), ...bundle.tokens.tokenGroups.map(group => group.id)],
          `${projectId} foundations should open with the brand, when there is one, then list every token group`
        );
        for (const group of bundle.tokens.tokenGroups) {
          const item = await showItem(page, group.id);
          records.push(...await collectPrimitiveRecords(page));
          assert.equal(new URL(page.url()).searchParams.get('item'), group.id, `${projectId}/${group.id} should be deep-linkable`);
          assert.equal(await item.locator('.token-specimen').count(), group.tokens.length, `${projectId}/${group.id} should show one specimen per token`);
        }

        await page.locator('.bp-chrome-board-switcher [data-section="primitives"]').click();
        await page.waitForSelector('.board-primitives .bp-chrome-doc-page[data-boundary-kind="primitive"]', { timeout: 5000 });
        const primitiveIds = await navItemIds(page);
        const expectedPrimitiveIds = bundle.primitives.primitives.map(primitive => primitive.id).sort();
        assert.deepEqual([...primitiveIds].sort(), expectedPrimitiveIds, `${projectId} primitives should list every structured primitive`);
        assert.deepEqual(
          [...allPrimitiveIds].filter(id => !expectedPrimitiveIds.includes(id) && primitiveIds.includes(id)),
          [],
          `${projectId} should not inherit primitives from another project`
        );

        const families = new Set<string>();
        for (const primitive of bundle.primitives.primitives) {
          const item = await showItem(page, primitive.id);
          records.push(...await collectPrimitiveRecords(page));
          const label = `${projectId}/${primitive.id}`;
          const evidence = await item.evaluate(element => ({
            title: element.querySelector('.bp-chrome-doc-title')?.textContent ?? '',
            family: (element as HTMLElement).dataset.primitiveFamily ?? '',
            renderModes: [...element.querySelectorAll<HTMLElement>('[data-prototype-render-mode]')].map(node => node.dataset.prototypeRenderMode),
            specimens: element.querySelectorAll('.canonical-primitive-specimen').length,
            surfaces: element.querySelectorAll('.canonical-primitive-surface').length,
            compileErrors: element.querySelectorAll('.prototype-compile-error').length,
            overflow: document.querySelector('#document')!.scrollWidth - document.querySelector('#document')!.clientWidth
          }));
          assert.equal(evidence.title, primitive.name, `${label} page should be titled by the primitive name`);
          assert.notEqual(evidence.family, '', `${label} should name its family`);
          families.add(evidence.family);
          assert.deepEqual(evidence.renderModes, ['canonical-app-owned'], `${label} should render only its canonical app-owned specimen`);
          assert.equal(evidence.specimens, 1, `${label} should render one canonical specimen`);
          assert.equal(evidence.compileErrors, 0, `${label} canonical specimen should compile`);
          assert.equal(
            evidence.surfaces,
            reusableSpecimens(primitive).length,
            `${label} should render one canonical specimen per offered variant × state and size × state combination`
          );
          assert.ok(evidence.overflow <= 1, `${label} page should not scroll sideways (${evidence.overflow}px)`);
        }
        assert.ok(families.size >= Math.min(2, bundle.primitives.primitives.length), `${projectId} should spread primitives across families`);
        assert.ok([...families].some(family => family !== 'generic'), `${projectId} should recognise known primitive families`);

        await page.locator('.bp-chrome-board-switcher [data-section="components"]').click();
        await page.waitForSelector('.board-primitives[data-section="components"] .bp-chrome-doc-page', { timeout: 5000 });
        const componentsByGroup = bundle.components.groups
          .map(group => ({ group, members: bundle.components.components.filter(component => component.group === group.id) }))
          .filter(({ members }) => members.length > 0);
        assert.deepEqual(
          await navItemIds(page),
          componentsByGroup.flatMap(({ members }) => members.map(component => component.id)),
          `${projectId} components should list every component under its declared group`
        );
        assert.deepEqual(
          await page.locator('.bp-chrome-item-nav .bp-chrome-nav-group-name').allTextContents(),
          componentsByGroup.map(({ group }) => group.name),
          `${projectId} component groups should follow their declaration order`
        );
        if (bundle.components.components.length === 0) {
          assert.equal(await page.locator('.board-primitives .bp-chrome-doc-empty').count(), 1, `${projectId} should explain an empty components section`);
        }
        for (const component of bundle.components.components) {
          const item = await showItem(page, component.id);
          records.push(...await collectPrimitiveRecords(page));
          assert.equal(
            await item.locator('.canonical-primitive-surface').count(),
            reusableSpecimens(component).length,
            `${projectId}/${component.id} should preview every offered variant, size, and state`
          );
          assert.equal(await item.locator('.prototype-compile-error').count(), 0, `${projectId}/${component.id} previews should compile`);
          const overflow = await page.locator('#document').evaluate(element => element.scrollWidth - element.clientWidth);
          assert.ok(overflow <= 1, `${projectId}/${component.id} page should not scroll sideways (${overflow}px)`);
        }

        const sync = validateVisibleBoundaryRecords(bundle, records);
        assert.equal(sync.ok, true, sync.errors.join('\n'));
        assertTokenGroupsVisible(bundle, records);
        assert.deepEqual(localIdsForKind(records, 'primitive'), expectedPrimitiveIds, `${projectId} primitive pages should match its structured file`);
        assert.deepEqual(
          localIdsForKind(records, 'component'),
          bundle.components.components.map(component => component.id).sort(),
          `${projectId} component pages should match its structured file`
        );
      } finally {
        await page.close();
      }
    }
  });

  it('opens foundations with the brand guideline drawn from brand.json and its mark sources', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const brand = bundle.brand;
    assert.ok(brand, 'Meridian should declare its brand');
    const page = await openDocumentSection(bundle, 'foundations');

    try {
      const brandPage = page.locator('.board-primitives .bp-chrome-doc-page[data-brand]');
      await brandPage.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await brandPage.locator('.bp-chrome-doc-title').innerText(), brand.name);
      assert.equal(await brandPage.locator('.bp-chrome-doc-lede').innerText(), brand.tagline);
      assert.deepEqual(await brandPage.locator('.bp-chrome-brand-trait-name').allTextContents(), brand.personality?.map(trait => trait.name));

      const marks = await brandPage.locator('[data-brand-mark]').evaluateAll(specimens => specimens.map(specimen => ({
        id: (specimen as HTMLElement).dataset.brandMark,
        variants: [...specimen.querySelectorAll<HTMLElement>('.bp-chrome-brand-tile')].map(tile => tile.dataset.brandVariant),
        graphics: specimen.querySelectorAll('svg[role="img"]').length
      })));
      assert.deepEqual(
        marks,
        brand.marks.map(mark => {
          const variants = mark.variants.map(variant => variant.id);
          return { id: mark.id, variants: [...variants, variants[0], variants[0]], graphics: variants.length + 2 };
        }),
        'Each mark should show every approved variant, then its clear space and minimum size on the primary variant'
      );

      const ink = brandPage.locator('[data-brand-mark="globe"] .bp-chrome-brand-tile[data-brand-variant="ink"]').first();
      assert.deepEqual(
        await ink.locator('.bp-chrome-brand-surface').evaluate(surface => ({
          background: getComputedStyle(surface).backgroundColor,
          color: getComputedStyle(surface).color,
          meridian: getComputedStyle(surface.querySelector('path[style]')!).stroke
        })),
        { background: 'rgb(243, 240, 232)', color: 'rgb(22, 20, 15)', meridian: 'rgb(45, 69, 224)' },
        'Variants should color marks from their token refs, with the accent reaching var(--brand-accent)'
      );

      const globe = brand.marks.find(mark => mark.id === 'globe')!;
      assert.equal(
        await brandPage.locator('[data-brand-mark="globe"] .bp-chrome-brand-clearspace').evaluate(area => getComputedStyle(area).paddingTop),
        `${globe.clearSpace.ratio * 56}px`
      );
      const minimumBox = async (id: string) => brandPage.locator(`[data-brand-mark="${id}"] .bp-chrome-brand-tile`).last().locator('svg').boundingBox();
      assert.equal(Math.round((await minimumBox('globe'))!.height), 16, 'The globe should render at its minimum height');
      assert.equal(Math.round((await minimumBox('wordmark'))!.width), 72, 'The wordmark should render at its minimum width');

      const examples = (tone: string, section: number) => brandPage.locator('.bp-chrome-brand-examples').nth(section).locator(`[data-tone="${tone}"] li`).allTextContents();
      assert.deepEqual(await examples('do', 0), brand.voice?.do.map(line => `“${line}”`));
      assert.deepEqual(await examples('dont', 1), brand.usage?.dont);
      assert.ok(await page.locator('#document').evaluate(element => element.scrollWidth - element.clientWidth <= 1), 'The brand page should not scroll sideways');
    } finally {
      await page.close();
    }

    const starter = cloneBundle(await loadProjectFromFs(starterRoot));
    starter.prototypeSourceContents['brand/mark.svg'] = starter.prototypeSourceContents['brand/mark.svg']!.replace('<path', '<path onclick="alert(1)"');
    const starterPage = await openDocumentSection(starter, 'foundations', 'brand');
    try {
      const unsafe = starterPage.locator('[data-brand-mark="mark"]');
      await unsafe.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await unsafe.locator('svg').count(), 0, 'A mark that fails the source checks should not be drawn');
      assert.match(await unsafe.locator('.bp-chrome-doc-notice').innerText(), /failed the brand mark source checks/);
      assert.equal(await starterPage.locator('[data-brand-mark="wordmark"] svg[role="img"]').count(), 4);
    } finally {
      await starterPage.close();
    }
  });

  it('themes the Blueprint chrome from project tokens and falls back to neutral when contrast fails', async () => {
    const starter = await loadProjectFromFs(starterRoot);
    const fixtures = [
      { name: 'starter', bundle: starter, surround: 'light', theme: 'app', canvas: 'rgb(250, 250, 250)', foreground: 'rgb(24, 24, 27)' },
      { name: 'umbra-gaming', bundle: await loadProjectFromFs(umbraRoot), surround: 'dark', theme: 'app', canvas: 'rgb(7, 7, 11)', foreground: 'rgb(243, 240, 232)' },
      { name: 'low-contrast starter', bundle: mutateToken(starter, 'color', 'foreground', '#d4d4d8'), surround: 'light', theme: 'neutral', canvas: 'rgb(229, 229, 229)' }
    ];

    for (const fixture of fixtures) {
      const page = await openDocumentSection(fixture.bundle, 'foundations', 'color');
      try {
        const chrome = await page.locator('#document').evaluate(element => ({
          surround: document.documentElement.dataset.surround,
          theme: document.documentElement.dataset.chromeTheme,
          canvas: window.getComputedStyle(element).backgroundColor,
          foreground: window.getComputedStyle(element).color,
          radius: document.documentElement.style.getPropertyValue('--bp-chrome-radius')
        }));
        assert.equal(chrome.surround, fixture.surround, `${fixture.name} surround`);
        assert.equal(chrome.theme, fixture.theme, `${fixture.name} chrome theme`);
        assert.equal(chrome.canvas, fixture.canvas, `${fixture.name} page background`);
        assert.equal(chrome.radius, '6px', `${fixture.name} chrome should take its radius from shape.radius-md`);
        if (fixture.foreground) {
          assert.equal(chrome.foreground, fixture.foreground, `${fixture.name} chrome text should use color.foreground`);
          const colorPage = page.locator(`[data-boundary-id="${fixture.bundle.manifest.project.id}/token-group/color"] .bp-chrome-doc-body`);
          const body = await colorPage.evaluate(element => {
            const style = window.getComputedStyle(element);
            return { background: style.backgroundColor, border: style.borderTopWidth, padding: style.paddingTop };
          });
          assert.deepEqual(body, { background: fixture.canvas, border: '0px', padding: '0px' }, `${fixture.name} token pages sit on the page without a box`);
          assert.equal(await colorPage.locator('.token-ladder-step').count(), 7, `${fixture.name} should nest the full surface ladder`);
          const pairs = await colorPage.locator('.token-pair').evaluateAll(rows =>
            rows.map(row => ({
              pair: (row as HTMLElement).dataset.tokenPair,
              passes: row.querySelector<HTMLElement>('.token-pair-ratio')?.dataset.passes
            }))
          );
          assert.equal(pairs.length, 7, `${fixture.name} should show every linted color role pair`);
          assert.ok(pairs.every(pair => pair.passes === 'true'), `${fixture.name} pairs should all pass: ${JSON.stringify(pairs)}`);
        }
      } finally {
        await page.close();
      }
    }

    const umbraPage = await openDocumentSection(fixtures[1].bundle, 'primitives', 'button');
    try {
      const title = await umbraPage.locator('.bp-chrome-doc-title').evaluate(element => window.getComputedStyle(element).fontFamily);
      assert.match(title, /Unbounded/, 'page titles should use the project display font');
    } finally {
      await umbraPage.close();
    }
  });

  it('renders every starter primitive page as a human-facing canonical specimen rather than token probe cards', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const page = await openDocumentSection(bundle, 'primitives');

    try {
      const canonicalExpectations = [
        'button',
        'input',
        'checkbox',
        'switch',
        'otp-input',
        'slider',
        'surface',
        'card',
        'nav-bar',
        'back-button',
        'separator',
        'list',
        'pressable-row',
        'row-layout',
        'loading-mark',
        'badge',
        'icon',
        'skeleton',
        'alert-dialog',
        'context-menu',
        'bottom-sheet',
        'text',
        'radio',
        'select',
        'tabs',
        'toast',
        'textarea',
        'avatar',
        'progress',
        'tooltip',
        'inline-alert',
        'segmented-control',
        'table-row'
      ];

      for (const primitiveId of canonicalExpectations) {
        const primitive = bundle.primitives.primitives.find(candidate => candidate.id === primitiveId);
        assert.ok(primitive?.prototype, `${primitiveId} should declare a canonical starter prototype source`);
        const item = await showItem(page, primitiveId);
        const specimen = item.locator('.bp-chrome-doc-specimen');
        assert.equal(await item.locator('.token-probe').count(), 0, `${primitiveId} should not show token probe chips`);
        assert.equal(
          await item.locator('.bp-chrome-doc-specimen[data-prototype-render-mode="canonical-app-owned"]').count(),
          1,
          `${primitiveId} should render its canonical app-owned specimen`
        );
        const frame = page
          .locator(`${boundarySelector(boundaryId(bundle.manifest.project.id, 'primitive', primitiveId))} .canonical-primitive-surface`)
          .first();
        assert.equal(
          await frame.locator(`[data-blueprint-primitive="${primitiveId}"]`).count(),
          1,
          `${primitiveId} canonical specimen should render its governed primitive root`
        );
        assert.doesNotMatch(await specimen.innerText(), /\b(?:RADIUS|SHADOW)\b|\bstate set\b/, `${primitiveId} specimen should not foreground token/debug labels`);
      }

      const backSpecimen = (await showItem(page, 'back-button')).locator('.bp-chrome-doc-specimen');
      assert.doesNotMatch(
        await backSpecimen.innerText(),
        /Navigation back command primitive/i,
        'Back button specimen should show back-button states, not the primitive schema description'
      );
    } finally {
      await page.close();
    }
  });

  it('preserves human-facing primitive semantics for matrices, slots, surfaces, cards, and compact controls', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const page = await openDocumentSection(bundle, 'primitives', 'button');
    const projectId = bundle.manifest.project.id;

    try {
      const buttonSpecimen = page
        .locator(`${boundarySelector(boundaryId(projectId, 'primitive', 'button'))} .canonical-primitive-surface`)
        .nth(0);
      const buttonStyles = await buttonSpecimen.locator('[data-blueprint-primitive="button"]').evaluate(element => {
        const style = window.getComputedStyle(element);
        return {
          fontSize: style.fontSize,
          borderRadius: style.borderTopLeftRadius,
          minHeight: style.minHeight,
          background: style.backgroundColor
        };
      });
      assert.equal(buttonStyles.fontSize, '14px', 'canonical button should use the default typography.body size');
      assert.equal(buttonStyles.borderRadius, '6px', 'canonical button should use the default shape.radius-md radius');
      assert.equal(buttonStyles.minHeight, '40px', 'canonical button should keep its control height');
      assert.equal(buttonStyles.background, 'rgb(24, 24, 27)', 'canonical button should use the default color.primary background');

      await showItem(page, 'input');
      const inputSpecimen = page
        .locator(`${boundarySelector(boundaryId(projectId, 'primitive', 'input'))} .canonical-primitive-surface`)
        .nth(2);
      const focusedInputStyles = await inputSpecimen.locator('.input__control').evaluate(element => {
        const style = window.getComputedStyle(element);
        return { borderColor: style.borderTopColor, boxShadow: style.boxShadow };
      });
      assert.equal(focusedInputStyles.borderColor, 'rgb(37, 99, 235)', 'focused input should use the default color.focus-ring');
      assert.notEqual(focusedInputStyles.boxShadow, 'none', 'focused input should render a visible focus halo');

      await showItem(page, 'back-button');
      const backButtons: Array<{ text: string; width: number; height: number; borderRadius: string; overflowX: number; overflowY: number }> = [];
      for (const title of ['Back button · default · md · normal', 'Back button · default · sm · normal', 'Back button · default · md · disabled']) {
        backButtons.push(
          await page.locator(
            `${boundarySelector(boundaryId(projectId, 'primitive', 'back-button'))} .canonical-primitive-surface[aria-label="${title}"]`
          ).first().locator('[data-blueprint-primitive="back-button"]').evaluate(element => {
            const node = element as HTMLElement;
            return {
              text: node.textContent?.trim() ?? '',
              width: node.clientWidth,
              height: node.clientHeight,
              borderRadius: window.getComputedStyle(node).borderTopLeftRadius,
              overflowX: node.scrollWidth - node.clientWidth,
              overflowY: node.scrollHeight - node.clientHeight
            };
          })
        );
      }
      assert.equal(backButtons.length, 3, 'back button should show medium, small, and disabled icon controls');
      assert.ok(backButtons.every(button => button.text.length === 0), 'back buttons should be icon-only visual controls');
      assert.ok(backButtons.every(button => Math.abs(button.width - button.height) <= 1), 'back buttons should stay square');
      assert.ok(backButtons.every(button => button.overflowX <= 1 && button.overflowY <= 1), 'back buttons should not overflow');
      assert.ok(backButtons[0] && backButtons[1] && backButtons[1].width < backButtons[0].width, 'small back button should be visibly smaller than medium');
      assert.equal(backButtons[0]?.borderRadius, '8px', 'medium back button should use the default shape.radius-lg radius');
      assert.equal(backButtons[1]?.borderRadius, '6px', 'small back button should use the default shape.radius-md radius');

      await showItem(page, 'nav-bar');
      const navBarFrames = page.locator(
        `${boundarySelector(boundaryId(projectId, 'primitive', 'nav-bar'))} .canonical-primitive-surface`
      );
      const navigationSlots: Array<{ slots: string[]; visibleActions: number }> = [];
      for (let index = 0; index < 3; index += 1) {
        navigationSlots.push(
          await navBarFrames.nth(index).locator('[data-blueprint-primitive="nav-bar"]').evaluate(element => ({
            slots: [...element.children].map(child => (child as HTMLElement).className),
            visibleActions: [...element.querySelectorAll<HTMLElement>('[data-blueprint-primitive="back-button"], [data-blueprint-primitive="button"]')].filter(
              action => window.getComputedStyle(action).visibility !== 'hidden'
            ).length
          }))
        );
      }
      assert.equal(navigationSlots.length, 3, 'navigation should render every declared slot composition');
      assert.ok(
        navigationSlots.every(
          nav =>
            nav.slots.length === 3 &&
            nav.slots[0] === 'nav-bar__side nav-bar__side--left' &&
            nav.slots[1] === 'nav-bar__center' &&
            nav.slots[2] === 'nav-bar__side nav-bar__side--right'
        ),
        `navigation bars should keep left, center, and right slots: ${JSON.stringify(navigationSlots)}`
      );
      assert.deepEqual(
        navigationSlots.map(nav => nav.visibleActions),
        [2, 1, 1],
        'navigation slot compositions should toggle the back and right actions'
      );

      await showItem(page, 'surface');
      const surfaceFrames = page.locator(
        `${boundarySelector(boundaryId(projectId, 'primitive', 'surface'))} .canonical-primitive-surface`
      );
      const ladder = deriveSurfaceLadder('#ffffff', '-0.021').map(
        step => parseOpaqueColor(step.css) as [number, number, number]
      );
      for (let level = 1; level <= 5; level += 1) {
        const evidence = await surfaceFrames.nth(level - 1).locator('[data-blueprint-primitive="surface"]').evaluate(element => {
          const tile = element.querySelector<HTMLElement>('.surface__nested');
          const card = document.createElement('article');
          card.setAttribute('data-blueprint-surface', '');
          tile?.append(card);
          return {
            label: `Surface ${window.getComputedStyle(element.querySelector('.surface__level') as Element, '::after').content.replace(/"/g, '')}`,
            surface: window.getComputedStyle(element).backgroundColor,
            tile: tile ? window.getComputedStyle(tile).backgroundColor : '',
            nestedCard: window.getComputedStyle(card).backgroundColor
          };
        });
        assert.equal(evidence.label, `Surface ${level}`, 'each surface specimen should name its own level');
        const observed = [parseOpaqueColor(evidence.surface), parseOpaqueColor(evidence.tile), parseOpaqueColor(evidence.nestedCard)];
        const expected = [ladder[level - 1], ladder[level], ladder[Math.min(level + 1, 5)]];
        for (let slot = 0; slot < observed.length; slot += 1) {
          const actual = observed[slot];
          const target = expected[slot];
          assert.ok(actual && target, `surface ${level} slot ${slot} should resolve to opaque RGB`);
          for (let ch = 0; ch < 3; ch += 1) {
            assert.ok(
              Math.abs(actual[ch] - target[ch]) <= 1,
              `surface ${level} slot ${slot} channel ${ch}: got ${actual.join(',')} expected ~${target.join(',')}`
            );
          }
        }
      }

      await showItem(page, 'card');
      const cardSpecimen = page
        .locator(`${boundarySelector(boundaryId(projectId, 'primitive', 'card'))} .canonical-primitive-surface`)
        .first();
      const cardStyles = await cardSpecimen.locator('[data-blueprint-primitive="card"]').evaluate(element => {
        const style = window.getComputedStyle(element);
        return { background: style.backgroundColor, borderRadius: style.borderTopLeftRadius };
      });
      assert.deepEqual(parseOpaqueColor(cardStyles.background), [255, 255, 255], 'a top-level card should sit on surface level 1');
      assert.equal(cardStyles.borderRadius, '8px', 'canonical card should use the default shape.radius-lg radius');

      await showItem(page, 'badge');
      const badgeSpecimen = page
        .locator(`${boundarySelector(boundaryId(projectId, 'primitive', 'badge'))} .canonical-primitive-surface`)
        .first();
      const badgeEvidence = await badgeSpecimen.locator('[data-blueprint-primitive="badge"]').evaluate(element => {
        const node = element as HTMLElement;
        return {
          label: node.textContent?.trim() ?? '',
          overflowX: node.scrollWidth - node.clientWidth,
          overflowY: node.scrollHeight - node.clientHeight,
          borderRadius: window.getComputedStyle(node).borderTopLeftRadius
        };
      });
      assert.ok(badgeEvidence.label.length > 0, 'canonical badge should render a text-backed label');
      assert.notEqual(badgeEvidence.borderRadius, '0px', 'canonical badge should keep its default shape.radius-sm radius');
      assert.ok(badgeEvidence.overflowX <= 1 && badgeEvidence.overflowY <= 1, 'canonical badge should remain a non-overflowing pill label');

      await showItem(page, 'checkbox');
      const checkboxOnSpecimen = page
        .locator(`${boundarySelector(boundaryId(projectId, 'primitive', 'checkbox'))} .canonical-primitive-surface`)
        .nth(1);
      const checkboxOnStyles = await checkboxOnSpecimen.locator('.checkbox__box').evaluate(element => {
        const style = window.getComputedStyle(element);
        return { background: style.backgroundColor, borderColor: style.borderTopColor };
      });
      assert.equal(checkboxOnStyles.background, 'rgb(24, 24, 27)', 'checked checkbox should use the default color.primary fill');
      assert.equal(checkboxOnStyles.borderColor, 'rgb(24, 24, 27)', 'checked checkbox should keep its color.primary frame');

      await showItem(page, 'switch');
      const switchOnSpecimen = page
        .locator(`${boundarySelector(boundaryId(projectId, 'primitive', 'switch'))} .canonical-primitive-surface`)
        .nth(1);
      const switchOnStyles = await switchOnSpecimen.locator('.switch__track').evaluate(element => {
        const style = window.getComputedStyle(element);
        return { background: style.backgroundColor };
      });
      assert.equal(switchOnStyles.background, 'rgb(24, 24, 27)', 'on switch should use the default color.primary track');

      await showItem(page, 'slider');
      const sliderFrame = (title: string) => page.locator(
        `${boundarySelector(boundaryId(projectId, 'primitive', 'slider'))} .canonical-primitive-surface[aria-label="Slider · ${title}"]`
      ).first();
      const sliderFills: string[] = [];
      for (const title of ['primary · default · normal', 'secondary · default · normal', 'contrast · default · normal']) {
        const target = sliderFrame(title);
        await target.scrollIntoViewIfNeeded();
        await target.locator('.slider__fill').waitFor({ state: 'attached', timeout: 5000 });
        sliderFills.push(await target.locator('.slider__fill').evaluate(element => window.getComputedStyle(element).backgroundColor));
      }
      assert.equal(sliderFills[0], 'rgb(24, 24, 27)', 'primary slider should use the default color.primary fill');
      assert.equal(sliderFills[1], 'rgb(99, 99, 107)', 'secondary slider should use the default color.muted fill');
      assert.equal(sliderFills[2], 'rgb(24, 24, 27)', 'contrast slider should use the default color.foreground fill');
      const disabledSlider = sliderFrame('primary · default · disabled');
      await disabledSlider.scrollIntoViewIfNeeded();
      await disabledSlider.locator('[data-blueprint-primitive="slider"]').waitFor({ state: 'attached', timeout: 5000 });
      assert.equal(
        await disabledSlider.locator('[data-blueprint-primitive="slider"]').evaluate(element => window.getComputedStyle(element).opacity),
        '0.5',
        'disabled slider should dim the whole control'
      );

      await showItem(page, 'alert-dialog');
      const destructiveDialog = page
        .locator(`${boundarySelector(boundaryId(projectId, 'primitive', 'alert-dialog'))} .canonical-primitive-surface`)
        .nth(1);
      const confirmStyles = await destructiveDialog.locator('.alert-dialog__confirm-destructive').evaluate(element => {
        const style = window.getComputedStyle(element);
        return { background: style.backgroundColor, color: style.color };
      });
      assert.equal(confirmStyles.background, 'rgb(220, 38, 38)', 'destructive dialog confirm should use the default color.destructive action');
      assert.equal(confirmStyles.color, 'rgb(255, 255, 255)', 'destructive dialog confirm should use color.on-destructive text');
    } finally {
      await page.close();
    }
  });

  it('maps token mutations into canonical primitive specimens through their app token variables', async () => {
    const cases: Array<{
      primitiveId: string;
      frameTitle?: string;
      tokenRef: string;
      groupId: string;
      tokenId: string;
      mutatedValue: string;
      cssProperty: string;
      baseExpected: string;
      mutatedExpected: string;
    }> = [
      {
        primitiveId: 'button',
        tokenRef: 'color.primary',
        groupId: 'color',
        tokenId: 'primary',
        mutatedValue: '#ff00aa',
        cssProperty: 'background-color',
        baseExpected: 'rgb(24, 24, 27)',
        mutatedExpected: 'rgb(255, 0, 170)'
      },
      {
        primitiveId: 'button',
        tokenRef: 'space.control-x',
        groupId: 'space',
        tokenId: 'control-x',
        mutatedValue: '32px',
        cssProperty: 'padding-left',
        baseExpected: '16px',
        mutatedExpected: '32px'
      },
      {
        primitiveId: 'button',
        tokenRef: 'shape.radius-md',
        groupId: 'shape',
        tokenId: 'radius-md',
        mutatedValue: '21px',
        cssProperty: 'border-top-left-radius',
        baseExpected: '6px',
        mutatedExpected: '21px'
      },
      {
        primitiveId: 'button',
        tokenRef: 'typography.body',
        groupId: 'typography',
        tokenId: 'body',
        mutatedValue: '700 22px/1.1 system-ui',
        cssProperty: 'font-size',
        baseExpected: '14px',
        mutatedExpected: '22px'
      },
      {
        primitiveId: 'card',
        frameTitle: 'Card · elevated · default · default',
        tokenRef: 'shape.shadow-md',
        groupId: 'shape',
        tokenId: 'shadow-md',
        mutatedValue: '0 4px 12px rgba(255, 0, 170, 0.35)',
        cssProperty: 'box-shadow',
        baseExpected: 'rgba(9, 9, 11, 0.08) 0px 4px 12px 0px, rgba(9, 9, 11, 0.06) 0px 1px 3px 0px',
        mutatedExpected: 'rgba(255, 0, 170, 0.35) 0px 4px 12px 0px'
      },
      {
        primitiveId: 'button',
        tokenRef: 'size.control-md',
        groupId: 'size',
        tokenId: 'control-md',
        mutatedValue: '52px',
        cssProperty: 'min-height',
        baseExpected: '40px',
        mutatedExpected: '52px'
      },
      {
        primitiveId: 'card',
        tokenRef: 'stroke.width',
        groupId: 'stroke',
        tokenId: 'width',
        mutatedValue: '3px',
        cssProperty: 'border-top-width',
        baseExpected: '1px',
        mutatedExpected: '3px'
      },
      {
        primitiveId: 'card',
        tokenRef: 'stroke.style',
        groupId: 'stroke',
        tokenId: 'style',
        mutatedValue: 'dashed',
        cssProperty: 'border-top-style',
        baseExpected: 'solid',
        mutatedExpected: 'dashed'
      },
      {
        primitiveId: 'card',
        tokenRef: 'surface.blur',
        groupId: 'surface',
        tokenId: 'blur',
        mutatedValue: 'blur(12px)',
        cssProperty: 'backdrop-filter',
        baseExpected: 'none',
        mutatedExpected: 'blur(12px)'
      },
      {
        primitiveId: 'card',
        tokenRef: 'surface.opacity',
        groupId: 'surface',
        tokenId: 'opacity',
        mutatedValue: '70%',
        cssProperty: 'background-color',
        baseExpected: 'color(srgb 1 1 1)',
        mutatedExpected: 'color(srgb 1 1 1 / 0.7)'
      },
      {
        primitiveId: 'badge',
        tokenRef: 'typography.label-case',
        groupId: 'typography',
        tokenId: 'label-case',
        mutatedValue: 'uppercase',
        cssProperty: 'text-transform',
        baseExpected: 'none',
        mutatedExpected: 'uppercase'
      },
      {
        primitiveId: 'badge',
        tokenRef: 'typography.label-tracking',
        groupId: 'typography',
        tokenId: 'label-tracking',
        mutatedValue: '0.08em',
        cssProperty: 'letter-spacing',
        baseExpected: 'normal',
        mutatedExpected: '0.96px'
      },
      {
        primitiveId: 'text',
        frameTitle: 'Text · default · display · default',
        tokenRef: 'typography.display-weight',
        groupId: 'typography',
        tokenId: 'display-weight',
        mutatedValue: '800',
        cssProperty: 'font-weight',
        baseExpected: '600',
        mutatedExpected: '800'
      }
    ];

    const baseBundle = await loadProjectFromFs(starterRoot);
    const basePage = await openDocumentSection(baseBundle, 'primitives', 'button');
    try {
      for (const item of cases) {
        const mutatedPage = await openDocumentSection(mutateToken(baseBundle, item.groupId, item.tokenId, item.mutatedValue), 'primitives', item.primitiveId);
        try {
          const readCanonicalStyle = async (page: Page): Promise<string> => {
            await showItem(page, item.primitiveId);
            const surfaceSelector = `${boundarySelector(boundaryId(baseBundle.manifest.project.id, 'primitive', item.primitiveId))} .canonical-primitive-surface${
              item.frameTitle ? `[aria-label="${escapeAttribute(item.frameTitle)}"]` : ''
            }`;
            const target = page.locator(surfaceSelector).first();
            await target.scrollIntoViewIfNeeded();
            const primitiveNode = target.locator(`[data-blueprint-primitive="${item.primitiveId}"]`);
            await primitiveNode.waitFor({ state: 'attached', timeout: 5000 });
            const value = await primitiveNode
              .evaluate((element, property) => window.getComputedStyle(element).getPropertyValue(property), item.cssProperty);
            assert.ok(value.trim().length > 0, `canonical ${item.primitiveId} should expose computed ${item.cssProperty}`);
            return value;
          };
          const baseStyle = await readCanonicalStyle(basePage);
          const mutatedStyle = await readCanonicalStyle(mutatedPage);
          assert.equal(baseStyle, item.baseExpected, `${item.tokenRef} should drive canonical ${item.cssProperty} before mutation`);
          assert.equal(mutatedStyle, item.mutatedExpected, `${item.tokenRef} should drive canonical ${item.cssProperty} after mutation`);
          assert.notEqual(mutatedStyle, baseStyle, `${item.tokenRef} should change ${item.cssProperty} through the canonical specimen`);
        } finally {
          await mutatedPage.close();
        }
      }
    } finally {
      await basePage.close();
    }
  });

  it('validates, compiles, and live-updates an explicit optional motion token group on button', async () => {
    const baseBundle = structuredClone(await loadProjectFromFs(starterRoot));
    baseBundle.tokens.tokenGroups.push({
      id: 'motion',
      name: 'Motion',
      description: 'Timing tokens for interactive state transitions.',
      styleRefs: ['tokens.motion'],
      notes: [],
      tokens: [
        {
          id: 'state',
          name: 'State transition',
          type: 'motion',
          value: '160ms ease',
          description: 'Transition duration and easing for state updates.',
          styleRef: '--app-motion-state'
        }
      ]
    });
    const button = baseBundle.primitives.primitives.find(primitive => primitive.id === 'button')!;
    button.tokenGroupIds.push('motion');
    const buttonCssPath = button.prototype.styles[0];
    baseBundle.prototypeSourceContents[buttonCssPath] = baseBundle.prototypeSourceContents[buttonCssPath].replace(
      'cursor: pointer;',
      'cursor: pointer;\n  transition: background-color var(--app-motion-state);'
    );
    assert.equal(validateProject(baseBundle).ok, true, 'optional motion group should validate cleanly');

    const mutatedBundle = mutateToken(baseBundle, 'motion', 'state', '240ms linear');
    assert.equal(validateProject(mutatedBundle).ok, true, 'mutated motion token should validate cleanly');

    const readDuration = async (bundle: BlueprintProjectBundle): Promise<string> => {
      const page = await openDocumentSection(bundle, 'primitives', 'button');
      try {
        await showItem(page, 'button');
        const target = page.locator(`${boundarySelector(boundaryId(bundle.manifest.project.id, 'primitive', 'button'))} .canonical-primitive-surface`).first();
        await target.scrollIntoViewIfNeeded();
        const node = target.locator('[data-blueprint-primitive="button"]');
        await node.waitFor({ state: 'attached', timeout: 5000 });
        return await node.evaluate(el => window.getComputedStyle(el).getPropertyValue('transition-duration'));
      } finally {
        await page.close();
      }
    };

    const baseDuration = await readDuration(baseBundle);
    const mutatedDuration = await readDuration(mutatedBundle);
    assert.equal(baseDuration, '0.16s');
    assert.equal(mutatedDuration, '0.24s');
  });


  it('fits every canonical primitive specimen inside its review cell and root', async () => {
    for (const root of [starterRoot, umbraRoot, meridianRoot]) {
      const bundle = await loadProjectFromFs(root);
      const page = await openDocumentSection(bundle, 'primitives');
      await page.emulateMedia({ reducedMotion: 'reduce' });

      try {
        const problems: string[] = [];
        for (const primitive of bundle.primitives.primitives) {
          const item = await showItem(page, primitive.id);
          await waitForPreviews(item);
          const issuesList = await item.locator('.canonical-primitive-surface').evaluateAll(surfaces => surfaces.flatMap(surface => {
            const host = surface as HTMLElement;
            const title = host.getAttribute('aria-label') ?? '';
            const shadow = host.shadowRoot;
            const found: string[] = [];
            if (!shadow) return [`${title}: missing shadowRoot`];
            const cellWidth = host.clientWidth;
            const cellHeight = host.clientHeight;
            if (host.scrollWidth > cellWidth + 1 || host.scrollHeight > cellHeight + 1) {
              found.push(`document ${host.scrollWidth}x${host.scrollHeight} exceeds cell ${cellWidth}x${cellHeight}`);
            }
            const primitiveRoot = shadow.querySelector<HTMLElement>('[data-blueprint-primitive]');
            if (!primitiveRoot) return found.map(issue => `${title}: ${issue}`);
            // A root with `display: contents` draws no box, so its children hold the extent that the cell must fit.
            const drawn = getComputedStyle(primitiveRoot).display === 'contents' ? [...primitiveRoot.children] : [primitiveRoot];
            const hostRect = host.getBoundingClientRect();
            const rects = drawn.map(element => element.getBoundingClientRect());
            const bounds = {
              left: Math.min(...rects.map(rect => rect.left - hostRect.left)),
              top: Math.min(...rects.map(rect => rect.top - hostRect.top)),
              right: Math.max(...rects.map(rect => rect.right - hostRect.left)),
              bottom: Math.max(...rects.map(rect => rect.bottom - hostRect.top))
            };
            if (bounds.left < -1 || bounds.top < -1 || bounds.right > cellWidth + 1 || bounds.bottom > cellHeight + 1) {
              found.push(`root extent ${Math.round(bounds.left)},${Math.round(bounds.top)} to ${Math.round(bounds.right)},${Math.round(bounds.bottom)} leaves cell ${cellWidth}x${cellHeight}`);
            }
            for (const element of primitiveRoot.querySelectorAll('*')) {
              let clipped = false;
              for (let ancestor = element.parentElement; ancestor && ancestor !== primitiveRoot.parentElement; ancestor = ancestor.parentElement) {
                if (getComputedStyle(ancestor).overflowX !== 'visible') {
                  clipped = true;
                }
              }
              const rect = element.getBoundingClientRect();
              const relLeft = rect.left - hostRect.left;
              const relRight = rect.right - hostRect.left;
              if (!clipped && rect.width > 0 && (relLeft < bounds.left - 1 || relRight > bounds.right + 1)) {
                found.push(`${element.tagName.toLowerCase()}.${element.className} spills ${Math.round(Math.max(bounds.left - relLeft, relRight - bounds.right))}px past the root`);
              }
            }
            return found.map(issue => `${title}: ${issue}`);
          }));
          problems.push(...issuesList);
        }
        assert.deepEqual(problems, [], `${bundle.manifest.project.id} primitive specimens should not overflow`);
      } finally {
        await page.close();
      }
    }
  });

  it('groups primitives by purpose and flags any primitive outside the closed set', async () => {
    const starter = await loadProjectFromFs(starterRoot);
    const page = await openDocumentSection(starter, 'primitives');

    try {
      const groups = await page.locator('.bp-chrome-item-nav .bp-chrome-nav-group-name').allTextContents();
      assert.deepEqual(groups, ['Actions', 'Inputs', 'Text', 'Surfaces', 'Navigation', 'Structure', 'Feedback', 'Overlays']);
      assert.equal(await page.locator('.bp-chrome-item-nav [data-notice]').count(), 0, 'starter primitives should all be in the set');

      for (const [primitiveId, platform] of [['nav-bar', 'Mobile'], ['table-row', 'Web and desktop'], ['button', 'Web, mobile and desktop']]) {
        const item = await showItem(page, primitiveId);
        assert.equal(await item.locator('.bp-chrome-doc-platform').getAttribute('aria-label'), platform, `${primitiveId} should state its platform beside the title`);
      }
    } finally {
      await page.close();
    }

    const meridian = cloneBundle(await loadProjectFromFs(meridianRoot));
    const statChip = structuredClone(meridian.primitives.primitives.find(primitive => primitive.id === 'badge')!);
    statChip.id = 'stat-chip';
    statChip.name = 'Stat Chip';
    meridian.primitives.primitives.push(statChip);
    const meridianPage = await openDocumentSection(meridian, 'primitives');
    try {
      const flagged = await meridianPage.locator('.bp-chrome-item-nav [data-notice]').evaluateAll(buttons =>
        buttons.map(button => (button as HTMLElement).dataset.item)
      );
      assert.deepEqual(flagged, ['stat-chip'], 'primitives outside the closed set should be flagged in the sub-navigation');
      const statChipPage = await showItem(meridianPage, 'stat-chip');
      assert.match(await statChipPage.locator('.bp-chrome-doc-notice').innerText(), /belong in components/);
    } finally {
      await meridianPage.close();
    }
  });

  it('steps through section items with the arrow keys and remembers a collapsed sidebar', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const page = await openDocumentSection(bundle, 'primitives', 'button');

    try {
      const ids = await navItemIds(page);
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector(`.board-primitives .bp-chrome-doc-page[data-boundary-local-id="${ids[1]}"]`, { timeout: 5000 });
      assert.equal(await page.locator(`.bp-chrome-item-nav [data-item="${ids[1]}"]`).getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('ArrowLeft');
      await page.waitForSelector(`.board-primitives .bp-chrome-doc-page[data-boundary-local-id="${ids[0]}"]`, { timeout: 5000 });

      const nextGroup = page.locator('.bp-chrome-nav-group', { has: page.locator(`[data-item="${ids[2]}"]`) });
      await nextGroup.locator('.bp-chrome-nav-group-toggle').click();
      assert.equal(await nextGroup.locator('.bp-chrome-nav-group-items').isVisible(), false);
      assert.equal(await page.locator(`.bp-chrome-item-nav [data-item="${ids[0]}"]`).isVisible(), true, 'Sections should collapse independently');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.waitForSelector(`.board-primitives .bp-chrome-doc-page[data-boundary-local-id="${ids[2]}"]`, { timeout: 5000 });
      assert.equal(await nextGroup.locator('.bp-chrome-nav-group-items').isVisible(), true, 'Selecting an item should reveal its collapsed section');

      const shell = page.locator('#app-shell');
      const toggle = page.locator('.bp-chrome-subnav-toggle');
      assert.equal(await shell.getAttribute('data-subnav'), 'open');
      const openLeft = await page.locator('.bp-chrome-stage').evaluate(element => element.getBoundingClientRect().left);
      await toggle.click();
      assert.equal(await shell.getAttribute('data-subnav'), 'collapsed');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      await page.waitForFunction(left => document.querySelector('.bp-chrome-stage')!.getBoundingClientRect().left < left, openLeft, { timeout: 5000 });

      await page.reload();
      await page.waitForSelector('[data-board-root="primitives"]:not([hidden]) .bp-chrome-doc-page', { timeout: 5000 });
      assert.equal(await page.locator('#app-shell').getAttribute('data-subnav'), 'collapsed', 'collapsed sidebar should survive a reload');
    } finally {
      await page.close();
    }
  });

  it('renders every screen frame and section boundary from structured screen composition', async () => {
    const bundle = await loadProjectFromFs(miraRoot);
    const page = await openScreensBoard(allScreensOnOnePage(bundle));
    const projectId = bundle.manifest.project.id;

    try {
      const records = await collectScreenRecords(page);
      const sync = validateVisibleBoundaryRecords(bundle, records);
      assert.equal(sync.ok, true, sync.errors.join('\n'));

      const expectedScreenBoundaries = bundle.screens.screens
        .flatMap(screen => screen.prototype.reviewConditions.map(() => boundaryId(projectId, 'screen', screen.id)))
        .sort();
      const screenRecords = records.filter(record => record.kind === 'screen');
      assert.deepEqual(screenRecords.map(record => record.id).sort(), expectedScreenBoundaries, 'Screens board should render every screen review condition in the loaded bundle');
      assert.ok(
        screenRecords.every(record => record.id === boundaryId(projectId, 'screen', record.screenId ?? '')),
        'Screen review records should carry their own screenId context'
      );

      for (const screen of bundle.screens.screens) {
        for (const condition of screen.prototype.reviewConditions) {
          const label = `${screen.id} ${condition.state}`;
          const frame = page.locator(screenFrameSelector(boundaryId(projectId, 'screen', screen.id), condition.state));
          await revealScreenFrame(page, frame);
          assert.equal(
            await frame.locator('.canonical-prototype-screen[data-prototype-render-mode="canonical-app-owned"] .canonical-prototype-surface').count(),
            1,
            `${label} should render one canonical prototype surface`
          );
          assert.equal(await frame.locator('.prototype-compile-error').count(), 0, `${label} prototype should compile`);
          const prototype = await screenPrototype(page, boundaryId(projectId, 'screen', screen.id), condition.state);
          assert.equal(await prototype.locator(`[data-blueprint-screen="${escapeAttribute(screen.id)}"]`).count(), 1, `${label} prototype should render its own screen root`);
          const sectionBoundaries = await prototype.locator('[data-blueprint-section-boundary-id]').evaluateAll(elements =>
            elements.map(element => (element as HTMLElement).dataset.blueprintSectionBoundaryId ?? '')
          );
          assert.deepEqual(
            sectionBoundaries.sort(),
            screen.sections.map(section => boundaryId(projectId, 'section', `${screen.id}/${section.id}`)).sort(),
            `${label} prototype should mark every declared section boundary inside its owning frame`
          );
        }
      }

      const collisions = await frameCollisions(page);
      assert.deepEqual(collisions, [], `Screen frames should not overlap:\n${collisions.join('\n')}`);
    } finally {
      await page.close();
    }
  });

  it('renders desktop web frames and mobile frames from frame presets on the same canvas', async () => {
    const bundle = await loadProjectFromFs(miraRoot);
    const page = await openScreensBoard(allScreensOnOnePage(bundle));

    try {
      const mobileFrame = page.locator(screenFrameSelector('mira-ai/screen/chat'));
      const desktopFrame = page.locator(screenFrameSelector('mira-ai/screen/workspace'));
      await mobileFrame.waitFor({ state: 'visible', timeout: 5000 });
      await desktopFrame.waitFor({ state: 'visible', timeout: 5000 });

      assert.equal(await mobileFrame.getAttribute('data-frame-type'), 'mobile');
      assert.equal(await mobileFrame.getAttribute('data-frame-preset-id'), 'phone');
      assert.equal(await desktopFrame.getAttribute('data-frame-type'), 'desktop');
      assert.equal(await desktopFrame.getAttribute('data-frame-preset-id'), 'desktop-web');

      const mobileSize = await mobileFrame.locator('.screen').evaluate(element => {
        const computed = window.getComputedStyle(element);
        return {
          width: parseFloat(computed.width),
          height: parseFloat(computed.height)
        };
      });
      const desktopSize = await desktopFrame.locator('.screen').evaluate(element => {
        const computed = window.getComputedStyle(element);
        return {
          width: parseFloat(computed.width),
          height: parseFloat(computed.height)
        };
      });
      assert.deepEqual(mobileSize, { width: 393, height: 852 });
      assert.deepEqual(desktopSize, { width: 1440, height: 900 });

      assert.equal(await mobileFrame.locator('.status-bar').count(), 1, 'mobile frame should keep phone status chrome');
      assert.equal(await mobileFrame.locator('.home-indicator').count(), 1, 'mobile frame should keep phone home indicator');
      assert.equal(await mobileFrame.locator('.browser-bar').count(), 0, 'mobile frame should not render browser chrome');
      assert.equal(await desktopFrame.locator('.status-bar').count(), 0, 'desktop frame should not render phone status chrome');
      assert.equal(await desktopFrame.locator('.home-indicator').count(), 0, 'desktop frame should not render phone home indicator');
      assert.equal(await desktopFrame.locator('.browser-bar').count(), 1, 'desktop frame should render browser chrome');
      assert.equal((await desktopFrame.locator('.browser-address').textContent())?.trim(), '/threads/:threadId', 'desktop frame should show its production route in the address bar');

      const collisions = await frameCollisions(page);
      assert.deepEqual(collisions, [], `Mixed mobile and desktop screen frames should not overlap:\n${collisions.join('\n')}`);
    } finally {
      await page.close();
    }
  });

  it('lists each screen page as a sub-navigation group whose label switches the canvas', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    const page = await openScreensBoard(bundle);
    const pageLabel = (pageId: string) => page.locator(`.bp-chrome-nav-group-label[data-page="${pageId}"]`);
    const pageItems = (pageId: string) => page.locator(`.bp-chrome-nav-group:has([data-page="${pageId}"]) .bp-chrome-nav-group-items`);
    const screenFrames = () => page.locator('.board-screens .frame[data-boundary-kind="screen"]').evaluateAll(elements =>
      elements.map(element => (element as HTMLElement).dataset.boundaryId)
    );

    try {
      assert.deepEqual(
        await page.locator('.bp-chrome-item-nav .bp-chrome-nav-group-name').allTextContents(),
        bundle.screens.pages.map(screenPage => screenPage.name),
        'Pages should follow their declaration order'
      );
      assert.equal(await pageLabel('overview').getAttribute('aria-pressed'), 'true', 'First declared page should be the default canvas');
      assert.deepEqual(
        await page.locator('.bp-chrome-nav-group').evaluateAll(groups =>
          groups.map(group => [...group.querySelectorAll<HTMLElement>('[data-screen]')].map(button => button.dataset.screen))
        ),
        bundle.screens.pages.map(screenPage => bundle.screens.screens.filter(screen => screen.page === screenPage.id).map(screen => screen.id)),
        'Each page should nest its screens'
      );
      assert.equal((await screenFrames()).length, 2);

      await pageLabel('ledger').click();
      await page.waitForFunction(() => document.querySelectorAll('.board-screens .frame[data-boundary-kind="screen"]').length === 1, undefined, { timeout: 5000 });
      assert.deepEqual(await screenFrames(), ['meridian-finance/screen/transactions'], 'Ledger page should mount only its frames');
      assert.equal(await pageLabel('ledger').getAttribute('aria-pressed'), 'true');
      assert.match(page.url(), /page=ledger/);

      const transferId = bundle.screens.screens.find(screen => screen.page === 'send-payment')!.id;
      await page.locator(`.bp-chrome-item-nav [data-screen="${transferId}"]`).click();
      await page.waitForFunction(id => {
        const frames = [...document.querySelectorAll<HTMLElement>('.board-screens .frame[data-boundary-kind="screen"]')];
        return frames.length > 0 && frames.every(frame => frame.dataset.screenId === id);
      }, transferId, { timeout: 5000 });
      assert.equal(await pageLabel('send-payment').getAttribute('aria-pressed'), 'true', 'Picking a screen on another page should switch to that page');

      await page.locator('.bp-chrome-nav-group-toggle[aria-label="Collapse Overview"]').click();
      assert.equal(await pageItems('overview').isVisible(), false);
      assert.equal(await pageItems('ledger').isVisible(), true, 'Pages open and close independently');
      await page.reload();
      await page.waitForSelector('.board-screens .frame-chip', { timeout: 5000 });
      assert.equal(await page.locator('.bp-chrome-nav-group-toggle[aria-label="Expand Overview"]').count(), 1, 'Collapsed pages should survive a reload');
      await pageLabel('overview').click();
      await page.waitForFunction(() => document.querySelectorAll('.board-screens .frame[data-boundary-kind="screen"]').length === 2, undefined, { timeout: 5000 });
      assert.equal(await pageItems('overview').isVisible(), true, 'Opening a page should expand it');

      // Deep links (state/viewport, used by capture) resolve every screen regardless of the active page.
      await page.goto(`${baseUrl}?board=screens&page=ledger&state=review&viewport=phone`);
      await page.waitForSelector('.board-screens [data-boundary-id="meridian-finance/screen/transfer-mobile"]', { timeout: 5000 });
    } finally {
      await page.close();
    }
  });

  it('keeps the starter screens board at one empty base frame on each declared page', async () => {
    const bundle = await loadProjectFromFs(starterRoot);
    const page = await openScreensBoard(bundle);

    try {
      assert.deepEqual(
        bundle.screens.screens.map(screen => ({ id: screen.id, preset: screen.framePresetId, sections: screen.sections.length })),
        [
          { id: 'home', preset: 'phone', sections: 0 },
          { id: 'web-home', preset: 'desktop-web', sections: 0 }
        ]
      );

      assert.deepEqual(
        bundle.screens.pages.map(screenPage => [screenPage.id, bundle.screens.screens.filter(screen => screen.page === screenPage.id).map(screen => screen.id)]),
        [['mobile', ['home']], ['web', ['web-home']]]
      );

      for (const [pageId, screenId, frameType, condition] of [['mobile', 'home', 'mobile', 'phone-default'], ['web', 'web-home', 'desktop', 'desktop-web-default']]) {
        await page.locator(`.bp-chrome-nav-group-label[data-page="${pageId}"]`).click();
        await page.waitForSelector(`.board-screens .frame[data-screen-id="${screenId}"]`, { timeout: 5000 });
        const frames = page.locator('.board-screens .frame');
        assert.equal(await frames.count(), 1, `${pageId} page should hold one base frame`);
        assert.equal(await frames.getAttribute('data-frame-type'), frameType);
        assert.equal(await frames.getAttribute('data-review-condition-id'), condition);
        assert.equal(await frames.locator('[data-boundary-kind="section"]').count(), 0);
        assert.equal(await frames.locator('.prototype-compile-error').count(), 0);
        const prototype = await screenPrototype(page, boundaryId(bundle.manifest.project.id, 'screen', screenId));
        assert.equal(await prototype.locator('[data-blueprint-section-boundary-id]').count(), 0, `${screenId} should mark no sections`);
        assert.equal(
          (await prototype.locator(`[data-blueprint-screen="${screenId}"]`).evaluate(element => element.innerHTML)).trim(),
          '',
          `${screenId} should render an empty base prototype`
        );
      }
    } finally {
      await page.close();
    }
  });

  it('keeps all-screens review evidence tied to rendered screen frames without a false top-level screen context', async () => {
    const bundle = allScreensOnOnePage(await loadProjectFromFs(meridianRoot));
    const page = await openScreensBoard(bundle);

    try {
      const expectedScreenBoundaries = bundle.screens.screens
        .flatMap(screen => screen.prototype.reviewConditions.map(() => boundaryId(bundle.manifest.project.id, 'screen', screen.id)))
        .sort();
      const manifest = await page.evaluate(() => window.__BLUEPRINT_REVIEW__?.manifest);
      assert.ok(manifest, 'Screens board should expose a review manifest');
      assert.equal(manifest.screenId, undefined, 'All-screens board review manifest should not claim one top-level screenId');
      const manifestScreens = manifest.boundaries.filter(boundary => boundary.kind === 'screen');
      assert.deepEqual(manifestScreens.map(boundary => boundary.boundaryId).sort(), expectedScreenBoundaries);
      assert.ok(
        manifestScreens.every(boundary => boundary.screenId === boundary.localId
          && boundary.screenshot.status === 'capture-ready'
          && boundary.packet.status === 'available'
          && boundary.packet.tool?.name === 'extract'
          && boundary.packet.tool.arguments.boundary === `screen:${boundary.localId}`),
        'Screen manifest entries should carry screen context, screenshot status, and extraction packet commands'
      );

      const styleEvidence = await page.evaluate(() => window.__BLUEPRINT_REVIEW__?.styleEvidence);
      assert.ok(styleEvidence, 'Screens board should expose style evidence');
      const styleScreens = styleEvidence.boundaries.filter(boundary => boundary.kind === 'screen');
      assert.deepEqual(styleScreens.map(boundary => boundary.boundaryId).sort(), expectedScreenBoundaries);
      assert.ok(styleScreens.every(boundary => boundary.status === 'captured'), 'Screen style evidence should be DOM-captured');
    } finally {
      await page.close();
    }
  });

  it('renders screen composition as prototype content rather than primary metadata labels', async () => {
    const bundle = await loadProjectFromFs(miraRoot);
    const page = await openScreensBoard(allScreensOnOnePage(bundle));

    try {
      assert.equal(
        await page.locator('.board-screens .frame .screen:not(.canonical-prototype-screen)').count(),
        0,
        'Every screen frame should render its canonical prototype rather than a projected section template'
      );
      const frame = page.locator(screenFrameSelector('mira-ai/screen/chat'));
      const prototypeText = await (await screenPrototype(page, 'mira-ai/screen/chat')).locator('.bp-shadow-body').innerText();
      assert.match(prototypeText, /Why did churn jump in Q3\?/);
      assert.match(prototypeText, /Three drivers explain 71% of the Q3 increase\./);
      assert.match(prototypeText, /Retention export/);
      const primaryMetadata = /\b(?:Conversation|Composer|Insight Chart|Badge|Button|outline|compact|normal)\b/;
      assert.doesNotMatch(
        prototypeText,
        primaryMetadata,
        'Phone body should not foreground section names, primitive implementation names, or variant chips as primary prototype content'
      );
      assert.doesNotMatch(
        await frame.innerText(),
        primaryMetadata,
        'Frame chrome should not overlay section or primitive metadata on the prototype'
      );
    } finally {
      await page.close();
    }
  });

  it('composes screen frames from the same visual primitive vocabulary shown on the primitive pages', async () => {
    const bundle = mutatePrototypeSource(await loadProjectFromFs(miraRoot), 'prototype/screens/workspace.html', ' class="artifact__open"', '');
    const screensPage = await openScreensBoard(bundle);
    const primitivesPage = await openDocumentSection(bundle, 'primitives');
    const projectId = bundle.manifest.project.id;

    try {
      const prototype = await screenPrototype(screensPage, boundaryId(projectId, 'screen', 'workspace'));
      const featured = prototype.locator(`[data-blueprint-section-boundary-id="${boundaryId(projectId, 'section', 'workspace/sources')}"]`);
      for (const use of [
        { primitiveId: 'badge', variant: 'tonal', state: 'default' },
        { primitiveId: 'button', variant: 'primary', state: 'normal' }
      ]) {
        const primitive = bundle.primitives.primitives.find(candidate => candidate.id === use.primitiveId);
        assert.ok(primitive, `${use.primitiveId} should be declared`);
        await showItem(primitivesPage, use.primitiveId);
        const screenSignature = await primitiveSignature(featured.locator(`[data-blueprint-primitive="${use.primitiveId}"]`));
        const boardSurface = primitivesPage
          .locator(
            `${boundarySelector(boundaryId(projectId, 'primitive', use.primitiveId))} .canonical-primitive-surface[aria-label="${escapeAttribute(`${primitive.name} · ${use.variant} · ${primitive.sizes.default} · ${use.state}`)}"]`
          )
          .first();
        await boardSurface.scrollIntoViewIfNeeded();
        await boardSurface.locator(`[data-blueprint-primitive="${use.primitiveId}"]`).waitFor({ state: 'attached', timeout: 5000 });
        const boardSignature = await primitiveSignature(
          boardSurface.locator(`[data-blueprint-primitive="${use.primitiveId}"]`)
        );
        assert.equal(screenSignature.boundaryId, boundaryId(projectId, 'primitive', use.primitiveId), `screen ${use.primitiveId} should be the governed primitive boundary`);
        assert.deepEqual(
          { variant: screenSignature.variant, state: screenSignature.state },
          { variant: use.variant, state: use.state },
          `screen ${use.primitiveId} should render the invoked variant and state`
        );
        assert.deepEqual(screenSignature, boardSignature, `screen ${use.primitiveId} should render the same compiled specimen shown on its primitive page`);
      }
    } finally {
      await screensPage.close();
      await primitivesPage.close();
    }
  });

  it('changes visible screen output when a section prototype source changes', async () => {
    const baseBundle = await loadProjectFromFs(miraRoot);
    const mutatedBundle = mutatePrototypeSource(baseBundle, 'prototype/screens/chat.html', 'Three drivers explain 71% of the Q3 increase.', 'Two drivers explain most of the Q3 increase.');
    const basePage = await openScreensBoard(allScreensOnOnePage(baseBundle));
    const mutatedPage = await openScreensBoard(allScreensOnOnePage(mutatedBundle));

    try {
      const screenBoundary = boundaryId(baseBundle.manifest.project.id, 'screen', 'chat');
      const sectionSelector = `[data-blueprint-section-boundary-id="${boundaryId(baseBundle.manifest.project.id, 'section', 'chat/conversation')}"]`;
      const baseText = await (await screenPrototype(basePage, screenBoundary)).locator(sectionSelector).innerText();
      const mutatedText = await (await screenPrototype(mutatedPage, screenBoundary)).locator(sectionSelector).innerText();

      assert.match(baseText, /Three drivers explain 71%/);
      assert.match(mutatedText, /Two drivers explain most/);
      assert.notEqual(mutatedText, baseText, 'Changing the prototype source should visibly change the rendered section output');
    } finally {
      await basePage.close();
      await mutatedPage.close();
    }
  });

  it('selects the screen and mounts the frame when a click lands on a frame that is not mounted', async () => {
    const bundle = allScreensOnOnePage(await loadProjectFromFs(meridianRoot));
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.clock.install();
    await page.addInitScript(projectBundle => {
      Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
    }, bundle);
    try {
      await page.goto(`${baseUrl}?board=screens`);
      await page.waitForSelector('.board-screens .frame[data-boundary-kind="screen"]', { timeout: 5000 });
      await page.clock.runFor(2000);
      const frame = page.locator('.board-screens .frame:has(.bp-chrome-frame-placeholder)').first();
      const boundary = await frame.getAttribute('data-boundary-id');
      const pan = await frame.evaluate(element => {
        const view = document.getElementById('viewport')!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return { x: view.left + 8, y: view.top + 8, dx: box.left + box.width / 2 - (view.left + view.width / 2), dy: box.top + box.height / 2 - (view.top + view.height / 2) };
      });
      await page.mouse.move(pan.x, pan.y);
      await page.mouse.wheel(pan.dx, pan.dy);
      const target = page.locator(`.board-screens .frame[data-boundary-id="${boundary}"] .bp-chrome-frame-placeholder`).first();
      await target.click();

      const selected = page.locator(`.board-screens .frame[data-boundary-id="${boundary}"]`).first();
      assert.match(await selected.getAttribute('class') ?? '', /bp-chrome-selected/);
      assert.equal(await page.locator('.bp-chrome-selection-layer').count(), 0, 'A click on a frame that is not mounted should not select a boundary the person cannot see');
      await page.clock.runFor(2000);
      await selected.locator('.canonical-prototype-surface').waitFor({ state: 'attached', timeout: 5000 });
    } finally {
      await page.close();
    }
  });

  it('shows the thumbnail of each mounted frame in its placeholder after the frame unmounts, whatever its element count', async () => {
    const bundle = allScreensOnOnePage(await loadProjectFromFs(meridianRoot));
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(projectBundle => {
      Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
      const thumbnailUrls: string[] = [];
      Object.defineProperty(window, '__thumbnailUrls', { value: thumbnailUrls });
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = object => {
        const url = createObjectURL(object);
        thumbnailUrls.push(url);
        return url;
      };
    }, bundle);
    try {
      await page.goto(`${baseUrl}?board=screens`);
      await page.locator('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]').first().waitFor({ state: 'attached', timeout: 5000 });
      await revealScreenFrame(page, page.locator('.board-screens .frame[data-screen-id="home"]'));
      await page.waitForFunction(() => {
        const view = document.getElementById('viewport')!.getBoundingClientRect();
        return [...document.querySelectorAll('.board-screens .canonical-prototype-screen')].every(screen => {
          const box = screen.getBoundingClientRect();
          const inView = box.right > view.left && box.left < view.right && box.bottom > view.top && box.top < view.bottom;
          return !inView || screen.querySelector('.canonical-prototype-surface[data-blueprint-ready="true"]');
        });
      }, undefined, { timeout: 10000 });
      const documents = await page.locator('.board-screens .canonical-prototype-surface').evaluateAll(surfaces => surfaces.map(surface => surface.shadowRoot?.innerHTML ?? ''));
      const elementCounts = documents.map(html => html.match(/<[a-z]/gi)?.length ?? 0);
      assert.ok(Math.max(...elementCounts) > 300, 'The fixture must mount a frame with many elements, or this test proves nothing.');
      await page.locator('.board-screens .canonical-prototype-surface').evaluateAll(surfaces => {
        for (const surface of surfaces) surface.closest<HTMLElement>('.canonical-prototype-screen')!.dataset.testThumbnail = 'mounted';
      });
      await page.waitForFunction(count => (window as unknown as { __thumbnailUrls: string[] }).__thumbnailUrls.length >= count, documents.length, { timeout: 30000 });

      const view = await page.locator('#viewport').boundingBox();
      assert.ok(view);
      await page.mouse.move(view.x + 8, view.y + 8);
      await page.mouse.wheel(0, 40000);
      await page.waitForFunction(() => document.querySelectorAll('.board-screens .canonical-prototype-surface').length === 0, undefined, { timeout: 5000 });
      const shown = await page.locator('[data-test-thumbnail="mounted"] .bp-chrome-frame-placeholder-thumbnail').evaluateAll(async images => Promise.all(images.map(async image => {
        const element = image as HTMLImageElement;
        await element.decode();
        return element.naturalWidth > 0 && (window as unknown as { __thumbnailUrls: string[] }).__thumbnailUrls.includes(element.src);
      })));
      assert.deepEqual(shown, documents.map(() => true), 'Each mounted frame should show the raster thumbnail made while it was mounted');
    } finally {
      await page.close();
    }
  });

  it('keeps a separate thumbnail for each frame size when two presets compile to the same html', async () => {
    const bundle = cloneBundle(await loadProjectFromFs(starterRoot));
    const screen = bundle.screens.screens.find(candidate => candidate.id === 'web-home');
    assert.ok(screen);
    screen.prototype.reviewConditions.push({ id: 'desktop-web-page-default', framePresetId: 'desktop-web-page', state: 'default' });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(projectBundle => {
      Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
      const thumbnailUrls: string[] = [];
      Object.defineProperty(window, '__thumbnailUrls', { value: thumbnailUrls });
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = object => {
        const url = createObjectURL(object);
        thumbnailUrls.push(url);
        return url;
      };
    }, bundle);
    try {
      await page.goto(`${baseUrl}?board=screens&page=web`);
      await page.waitForFunction(() => document.querySelectorAll('.board-screens .canonical-prototype-surface[data-blueprint-ready="true"]').length === 2, undefined, { timeout: 10000 });
      const documents = await page.locator('.board-screens .canonical-prototype-surface').evaluateAll(surfaces => surfaces.map(surface => surface.shadowRoot?.querySelector('.bp-shadow-body')?.innerHTML ?? ''));
      assert.equal(documents[0], documents[1], 'Both presets should compile to the same body html');
      await page.waitForFunction(() => (window as unknown as { __thumbnailUrls: string[] }).__thumbnailUrls.length >= 2, undefined, { timeout: 8000 }).catch(() => undefined);

      const view = await page.locator('#viewport').boundingBox();
      assert.ok(view);
      await page.mouse.move(view.x + 8, view.y + 8);
      await page.mouse.wheel(0, 40000);
      await page.waitForFunction(() => document.querySelectorAll('.board-screens .canonical-prototype-surface').length === 0, undefined, { timeout: 5000 });
      const shapes = await page.locator('.board-screens .canonical-prototype-screen').evaluateAll(async hosts => Promise.all(hosts.map(async host => {
        const image = host.querySelector<HTMLImageElement>('.bp-chrome-frame-placeholder-thumbnail');
        if (!image) return undefined;
        await image.decode();
        return { host: host.clientHeight / host.clientWidth, image: image.naturalHeight / image.naturalWidth };
      })));
      assert.equal(shapes.length, 2);
      for (const shape of shapes) {
        assert.ok(shape, 'Each frame should show a thumbnail');
        assert.ok(Math.abs(shape.image - shape.host) < 0.01, `The thumbnail should have the shape of its frame, not of the other preset: ${JSON.stringify(shape)}`);
      }
    } finally {
      await page.close();
    }
  });

  it('opens the page a serve focus link names and centers a linked screen', async () => {
    const bundle = await loadProjectFromFs(meridianRoot);
    assert.deepEqual(canvasLocationParams(bundle, 'project:root'), { board: 'primitives', section: 'foundations', item: 'brand' });
    assert.deepEqual(canvasLocationParams(bundle, 'token-group:color'), { board: 'primitives', section: 'foundations', item: 'color' });
    assert.deepEqual(canvasLocationParams(bundle, 'component:web-header'), { board: 'primitives', section: 'components', item: 'web-header' });
    assert.deepEqual(canvasLocationParams(bundle, 'section:transactions/header'), { board: 'screens', page: 'ledger', screen: 'transactions' });
    assert.throws(() => canvasLocationParams(bundle, 'component:missing'), /missing/);

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(projectBundle => {
      Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', { configurable: true, value: projectBundle });
    }, bundle);
    try {
      await page.goto(`${baseUrl}?${new URLSearchParams(canvasLocationParams(bundle, 'screen:transfer-mobile'))}`);
      const target = page.locator('.board-screens .frame[data-screen-id="transfer-mobile"]').first();
      await target.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await page.locator('.bp-chrome-nav-group-label[data-page="phone"]').getAttribute('aria-pressed'), 'true');
      await page.waitForFunction(() => !new URL(location.href).searchParams.has('screen'));
      await page.waitForTimeout(150);
      const view = await page.locator('#viewport').boundingBox();
      const frames = await page.locator('.board-screens .frame[data-screen-id="transfer-mobile"]').evaluateAll(elements => {
        const rects = elements.map(element => element.getBoundingClientRect());
        return { top: Math.min(...rects.map(rect => rect.top)), bottom: Math.max(...rects.map(rect => rect.bottom)) };
      });
      assert.ok(view);
      const frameCenter = (frames.top + frames.bottom) / 2;
      const viewCenter = view.y + view.height / 2;
      assert.ok(Math.abs(frameCenter - viewCenter) < view.height * 0.1, `transfer-mobile frames should be centered; frame center ${frameCenter}, view center ${viewCenter}`);
    } finally {
      await page.close();
    }
  });

  it('changes visible screen output when a section renders a different primitive', async () => {
    const baseBundle = await loadProjectFromFs(miraRoot);
    const mutatedBundle = mutatePrototypeSource(
      baseBundle,
      'prototype/screens/chat.html',
      '<blueprint-use kind="primitive" ref="badge" state="default" variant="quiet"><span slot="label">+4</span></blueprint-use>',
      '<blueprint-use kind="primitive" ref="button" state="normal" variant="secondary"><span slot="label">+4</span></blueprint-use>'
    );
    const mutatedChat = mutatedBundle.screens.screens.find(screen => screen.id === 'chat');
    const mutatedSection = mutatedChat?.sections.find(section => section.id === 'conversation');
    assert.ok(mutatedChat && mutatedSection, 'Mira chat should declare the conversation section');
    mutatedChat.prototype.renderedUses = [...(mutatedChat.prototype.renderedUses ?? []), { kind: 'primitive', id: 'button' }];
    mutatedSection.uses = [...mutatedSection.uses, { ...mutatedSection.uses.find(use => use.id === 'badge')!, id: 'button' }];
    const basePage = await openScreensBoard(allScreensOnOnePage(baseBundle));
    const mutatedPage = await openScreensBoard(allScreensOnOnePage(mutatedBundle));

    try {
      const screenBoundary = boundaryId(baseBundle.manifest.project.id, 'screen', 'chat');
      const sectionSelector = `[data-blueprint-section-boundary-id="${boundaryId(baseBundle.manifest.project.id, 'section', 'chat/conversation')}"]`;
      const readRenderedPrimitives = async (page: Page) =>
        (await screenPrototype(page, screenBoundary)).locator(`${sectionSelector} [data-blueprint-primitive]`).evaluateAll(elements =>
          elements.map(element => `${(element as HTMLElement).dataset.blueprintPrimitive}:${(element as HTMLElement).dataset.blueprintVariant}`)
        );

      assert.deepEqual(await readRenderedPrimitives(basePage), ['icon:inherit', 'segmented-control:default', 'badge:quiet', 'badge:quiet', 'badge:quiet']);
      assert.deepEqual(await readRenderedPrimitives(mutatedPage), ['icon:inherit', 'segmented-control:default', 'badge:quiet', 'badge:quiet', 'button:secondary']);
    } finally {
      await basePage.close();
      await mutatedPage.close();
    }
  });

  it('provides platform-aware monotonic width presets and switches specimen container widths cleanly', async () => {
    const starter = await loadProjectFromFs(starterRoot);
    assert.deepEqual(
      reusableWidthPresets(['mobile'], 'primitive', 340).map(preset => [preset.id, preset.width]),
      [['narrow', 280], ['default', 340], ['wide', 430]]
    );
    assert.deepEqual(
      reusableWidthPresets(['web', 'desktop'], 'primitive', 440).map(preset => [preset.id, preset.width]),
      [['narrow', 360], ['default', 440], ['wide', 840]]
    );
    assert.deepEqual(
      reusableWidthPresets(['web', 'mobile', 'desktop'], 'primitive', 320).map(preset => [preset.id, preset.width]),
      [['narrow', 240], ['default', 320], ['wide', 640]]
    );
    assert.deepEqual(
      reusableWidthPresets(['web', 'mobile'], 'component', 393).map(preset => [preset.id, preset.width]),
      [['narrow', 320], ['default', 393], ['wide', 960]]
    );

    for (const primitiveId of ['card', 'alert-dialog', 'list', 'pressable-row', 'row-layout', 'bottom-sheet', 'surface', 'nav-bar']) {
      const primitive = starter.primitives.primitives.find(candidate => candidate.id === primitiveId);
      assert.ok(primitive, `${primitiveId} should exist in starter`);
      const defaultWidth = primitiveCellWidth(inferPrimitiveFamily(primitive), primitive.id);
      assert.ok(defaultWidth >= 320 && defaultWidth <= 360, `${primitiveId} default width should be 320-360px, got ${defaultWidth}`);
      const presets = reusableWidthPresets(primitive.platforms, 'primitive', defaultWidth);
      assert.ok(
        presets[0].width < presets[1].width && presets[1].width < presets[2].width,
        `${primitiveId} presets should be strictly monotonic: ${JSON.stringify(presets)}`
      );
    }

    const page = await openDocumentSection(starter, 'primitives', 'card');
    try {
      const cardDef = starter.primitives.primitives.find(candidate => candidate.id === 'card')!;
      const cardPage = page.locator(`.board-primitives .bp-chrome-doc-page[data-boundary-local-id="card"]`);
      const switcher = cardPage.locator('.bp-chrome-width-switcher');
      await switcher.waitFor({ state: 'visible', timeout: 5000 });

      const switcherShadows = await cardPage.locator('.bp-chrome-width-switcher, .bp-chrome-width-option').evaluateAll(elements =>
        elements.filter(element => window.getComputedStyle(element).boxShadow !== 'none').map(element => element.className)
      );
      assert.deepEqual(switcherShadows, [], 'Width switcher controls must stay flat without box-shadow');

      const readSurfaceWidths = async () => cardPage.locator('.canonical-primitive-surface').evaluateAll(surfaces =>
        surfaces.map(surface => {
          const host = surface as HTMLElement;
          const body = host.shadowRoot?.querySelector<HTMLElement>('.bp-shadow-body');
          return {
            hostWidth: parseFloat(host.style.width || '0'),
            bodyInnerWidth: body ? body.clientWidth - 24 : 0,
            transform: host.style.transform
          };
        })
      );

      assert.equal(await switcher.locator('[data-width-preset="default"]').getAttribute('aria-pressed'), 'true');
      await switcher.locator('[data-width-preset="narrow"]').click();
      await waitForPreviews(cardPage);
      assert.equal(await cardPage.locator('.canonical-primitive-surface').count(), reusableSpecimens(cardDef).length);
      assert.equal(await switcher.locator('[data-width-preset="narrow"]').getAttribute('aria-pressed'), 'true');
      const narrowMetrics = await readSurfaceWidths();
      assert.ok(narrowMetrics.every(metric => metric.hostWidth === 264 && metric.bodyInnerWidth === 240), `Narrow card should pin inner width to 240px: ${JSON.stringify(narrowMetrics)}`);

      await switcher.locator('[data-width-preset="wide"]').click();
      await waitForPreviews(cardPage);
      assert.equal(await cardPage.locator('.canonical-primitive-surface').count(), reusableSpecimens(cardDef).length);
      const wideMetrics = await readSurfaceWidths();
      assert.ok(wideMetrics.every(metric => metric.hostWidth === 664 && metric.bodyInnerWidth === 640), `Wide card should pin inner width to 640px: ${JSON.stringify(wideMetrics)}`);
      assert.ok(await page.locator('#document').evaluate(element => element.scrollWidth - element.clientWidth <= 1));

      // Persists selected width preset across reload.
      await page.reload();
      await page.waitForSelector('.board-primitives .bp-chrome-doc-page[data-boundary-local-id="card"]', { timeout: 5000 });
      await waitForPreviews(cardPage);
      assert.equal(await cardPage.locator('.bp-chrome-width-option[data-width-preset="wide"]').getAttribute('aria-pressed'), 'true', 'Selected preset should persist across reload');
      const reloadedMetrics = await readSurfaceWidths();
      assert.ok(reloadedMetrics.every(metric => metric.hostWidth === 664), `Reloaded card should keep Wide width: ${JSON.stringify(reloadedMetrics)}`);

      // Scaled re-measurement: narrower viewport scales Wide down, then switching back to Default re-measures cleanly without scale distortion.
      await page.setViewportSize({ width: 760, height: 800 });
      await page.waitForFunction(() => {
        const host = document.querySelector<HTMLElement>('.board-primitives .canonical-primitive-surface');
        return Boolean(host && host.style.transform.includes('scale('));
      }, undefined, { timeout: 5000 });
      const scaledOrigin = await cardPage.locator('.canonical-primitive-surface').first().evaluate(el => window.getComputedStyle(el).transformOrigin);
      assert.equal(scaledOrigin, '0px 0px', 'Scaled canonical primitive surface should scale from top-left origin');
      assert.ok(await page.locator('#document').evaluate(element => element.scrollWidth - element.clientWidth <= 1), 'Scaled Wide view should not overflow narrow viewport');

      await switcher.locator('[data-width-preset="default"]').click();
      await waitForPreviews(cardPage);
      const restoredDefault = await readSurfaceWidths();
      assert.ok(restoredDefault.every(metric => metric.hostWidth === 320 && metric.transform === ''), `Returning to Default after scaling should re-measure accurately: ${JSON.stringify(restoredDefault)}`);

      // Pending lazy cells on primitives with >8 specimens mount at the newly selected width when scrolled into view.
      await showItem(page, 'slider');
      const sliderPage = page.locator('.board-primitives .bp-chrome-doc-page[data-boundary-local-id="slider"]');
      await sliderPage.locator('.bp-chrome-width-switcher [data-width-preset="wide"]').click();
      await waitForPreviews(sliderPage);
      assert.equal(
        await sliderPage.locator('.canonical-primitive-surface').evaluateAll(surfaces =>
          surfaces.every(surface => parseFloat((surface as HTMLElement).style.width || '0') === 664)
        ),
        true,
        'Switching to Wide before scrolling should mount pending lazy cells at 664px container width'
      );
    } finally {
      await page.close();
    }

    // Component multi-width + lazy cells verification.
    const mira = await loadProjectFromFs(miraRoot);
    const componentPage = await openDocumentSection(mira, 'components', 'prompt-card');
    try {
      const promptCard = mira.components.components.find(candidate => candidate.id === 'prompt-card')!;
      const docPage = componentPage.locator('.board-primitives .bp-chrome-doc-page[data-boundary-local-id="prompt-card"]');
      const switcher = docPage.locator('.bp-chrome-width-switcher');
      await switcher.locator('[data-width-preset="wide"]').click();
      await waitForPreviews(docPage);
      assert.equal(await docPage.locator('.canonical-primitive-surface').count(), reusableSpecimens(promptCard).length);
      const componentWidths = await docPage.locator('.canonical-primitive-surface').evaluateAll(surfaces =>
        surfaces.map(surface => parseFloat((surface as HTMLElement).style.width || '0'))
      );
      assert.ok(componentWidths.every(width => width === 984), `Wide cross-platform component should pin container width to 960 + 24 = 984px: ${JSON.stringify(componentWidths)}`);
      assert.ok(await componentPage.locator('#document').evaluate(element => element.scrollWidth - element.clientWidth <= 1));
    } finally {
      await componentPage.close();
    }
  });
});

async function openDocumentSection(bundle: BlueprintProjectBundle, section: 'foundations' | 'primitives' | 'components', item?: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(projectBundle => {
    Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', {
      configurable: true,
      value: projectBundle
    });
  }, bundle);
  const query = new URLSearchParams({ board: 'primitives', section, ...(item ? { item } : {}) });
  await page.goto(`${baseUrl}?${query}`);
  await page.waitForSelector('[data-board-root="primitives"]:not([hidden]) .bp-chrome-doc-page', { timeout: 5000 });
  await waitForPreviews(page.locator('.board-primitives .bp-chrome-doc-page'));
  return page;
}

async function showItem(page: Page, id: string): Promise<Locator> {
  await page.locator(`.bp-chrome-item-nav [data-item="${escapeAttribute(id)}"]`).click();
  const item = page.locator(`.board-primitives .bp-chrome-doc-page[data-boundary-local-id="${escapeAttribute(id)}"]`);
  await item.waitFor({ state: 'visible', timeout: 5000 });
  await waitForPreviews(item);
  return item;
}

async function waitForPreviews(item: Locator): Promise<void> {
  const cells = item.locator('.bp-chrome-specimen-cell');
  const count = await cells.count();
  for (let index = 0; index < count; index += 1) {
    const cell = cells.nth(index);
    if (await cell.locator('.bp-chrome-specimen-empty').count() > 0) continue;
    await cell.scrollIntoViewIfNeeded();
    const surface = cell.locator('.canonical-primitive-surface[data-blueprint-ready="true"]');
    await surface.waitFor({ state: 'attached', timeout: 5000 });
    await surface.locator('[data-blueprint-primitive], [data-blueprint-component]').first().waitFor({ state: 'attached', timeout: 5000 });
    await surface.evaluate(node => new Promise<void>(resolve => {
      if ((node as HTMLElement).style.height !== '') {
        resolve();
        return;
      }
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
  }
}

async function navItemIds(page: Page): Promise<string[]> {
  return page.locator('.bp-chrome-item-nav [data-item]').evaluateAll(buttons => buttons.map(button => (button as HTMLElement).dataset.item ?? ''));
}

async function openScreensBoard(bundle: BlueprintProjectBundle): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(projectBundle => {
    Object.defineProperty(window, '__BLUEPRINT_PROJECT_BUNDLE__', {
      configurable: true,
      value: projectBundle
    });
  }, bundle);
  await page.goto(`${baseUrl}?board=screens`);
  await page.waitForSelector('[data-board-root="screens"]:not([hidden])', { timeout: 5000 });
  await page.waitForSelector('.board-screens .frame[data-boundary-kind="screen"]', { timeout: 5000 });
  await page.waitForFunction(() => {
    const view = document.getElementById('viewport')!.getBoundingClientRect();
    return [...document.querySelectorAll('.board-screens .canonical-prototype-screen')].every(screen => {
      const box = screen.getBoundingClientRect();
      const inView = box.right > view.left && box.left < view.right && box.bottom > view.top && box.top < view.bottom;
      return !inView || screen.querySelector('.canonical-prototype-surface[data-blueprint-ready="true"], .prototype-compile-error');
    });
  }, undefined, { timeout: 10000 });
  return page;
}

async function revealScreenFrame(page: Page, frame: Locator): Promise<void> {
  const pan = await frame.first().evaluate(element => {
    const view = document.getElementById('viewport')!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    if (box.right > view.left && box.left < view.right && box.bottom > view.top && box.top < view.bottom) return undefined;
    return {
      x: view.left + 8,
      y: view.top + 8,
      dx: box.left + box.width / 2 - (view.left + view.width / 2),
      dy: box.top + box.height / 2 - (view.top + view.height / 2)
    };
  });
  if (pan) {
    await page.mouse.move(pan.x, pan.y);
    await page.mouse.wheel(pan.dx, pan.dy);
  }
  await frame.locator('.canonical-prototype-surface[data-blueprint-ready="true"], .prototype-compile-error').first().waitFor({ state: 'attached', timeout: 5000 });
}

async function collectPrimitiveRecords(page: Page): Promise<VisibleBoundaryRecord[]> {
  return page.locator('.board-primitives [data-boundary-id][data-boundary-kind]').evaluateAll(elements =>
    elements.map(element => {
      const node = element as HTMLElement;
      return {
        id: node.dataset.boundaryId ?? '',
        kind: node.dataset.boundaryKind ?? 'project',
        board: 'primitives',
        label: node.dataset.boundaryLabel ?? node.textContent?.trim().replace(/\s+/g, ' ').slice(0, 80) ?? ''
      };
    })
  ) as Promise<VisibleBoundaryRecord[]>;
}

function localIdsForKind(records: VisibleBoundaryRecord[], kind: string): string[] {
  return records.filter(record => record.kind === kind).map(record => record.id.split('/').slice(2).join('/')).sort();
}

async function collectScreenRecords(page: Page): Promise<VisibleBoundaryRecord[]> {
  return page.locator('.board-screens [data-boundary-id][data-boundary-kind]').evaluateAll(elements =>
    elements.map(element => {
      const node = element as HTMLElement;
      return {
        id: node.dataset.boundaryId ?? '',
        kind: node.dataset.boundaryKind ?? 'project',
        board: 'screens',
        label: node.dataset.boundaryLabel ?? node.textContent?.trim().replace(/\s+/g, ' ').slice(0, 80) ?? '',
        screenId: node.dataset.screenId,
        renderedSnippet: node.outerHTML.slice(0, 900)
      };
    })
  ) as Promise<VisibleBoundaryRecord[]>;
}

function assertTokenGroupsVisible(bundle: BlueprintProjectBundle, records: VisibleBoundaryRecord[]): void {
  for (const group of bundle.tokens.tokenGroups) {
    assert.ok(
      records.some(record => record.id === boundaryId(bundle.manifest.project.id, 'token-group', group.id)),
      `missing visible token-group boundary for ${bundle.manifest.project.id}/${group.id}`
    );
  }
}

function mutateToken(bundle: BlueprintProjectBundle, groupId: string, tokenId: string, value: string): BlueprintProjectBundle {
  const cloned = cloneBundle(bundle);
  const token = cloned.tokens.tokenGroups.find(group => group.id === groupId)?.tokens.find(candidate => candidate.id === tokenId);
  if (!token) {
    throw new Error(`Missing token ${groupId}.${tokenId}`);
  }
  token.value = value;
  return cloned;
}

async function frameCollisions(page: Page): Promise<string[]> {
  return page.locator('.board-screens .frame-slot').evaluateAll(elements => {
    const boxes = elements.map(element => {
      const node = element as HTMLElement;
      const frame = node.querySelector<HTMLElement>('.frame');
      const left = parseFloat(node.style.left || '0');
      const top = parseFloat(node.style.top || '0');
      return {
        label: frame?.dataset.boundaryId ?? node.textContent?.trim().replace(/\s+/g, ' ').slice(0, 80) ?? 'screen',
        left,
        right: left + node.offsetWidth,
        top,
        bottom: top + node.offsetHeight
      };
    });
    const collisions: string[] = [];
    for (let a = 0; a < boxes.length; a += 1) {
      for (let b = a + 1; b < boxes.length; b += 1) {
        const one = boxes[a];
        const two = boxes[b];
        if (one.left < two.right && one.right > two.left && one.top < two.bottom && one.bottom > two.top) {
          collisions.push(`${one.label} overlaps ${two.label}`);
        }
      }
    }
    return collisions;
  });
}

function mutatePrototypeSource(bundle: BlueprintProjectBundle, sourcePath: string, search: string, replacement: string): BlueprintProjectBundle {
  const cloned = cloneBundle(bundle);
  const source = cloned.prototypeSourceContents[sourcePath];
  if (!source?.includes(search)) {
    throw new Error(`Missing "${search}" in ${sourcePath}`);
  }
  cloned.prototypeSourceContents[sourcePath] = source.replace(search, replacement);
  return cloned;
}

async function screenPrototype(page: Page, screenBoundaryId: string, state = 'default'): Promise<Locator> {
  await revealScreenFrame(page, page.locator(screenFrameSelector(screenBoundaryId, state)).first());
  const prototype = page.locator(`${screenFrameSelector(screenBoundaryId, state)} .canonical-prototype-surface[data-blueprint-ready="true"]`);
  await prototype.locator('[data-blueprint-screen]').waitFor({ state: 'attached', timeout: 5000 });
  return prototype;
}

async function primitiveSignature(locator: Locator): Promise<{ boundaryId: string; variant: string; state: string; structure: string[] }> {
  return locator.evaluate(element => {
    const root = element as HTMLElement;
    return {
      boundaryId: root.dataset.blueprintBoundaryId ?? '',
      variant: root.dataset.blueprintVariant ?? '',
      state: root.dataset.blueprintState ?? '',
      structure: [root, ...root.querySelectorAll<HTMLElement>('*')]
        .filter(node => {
          const slot = node.parentElement?.closest('[data-blueprint-slot]');
          return !slot || !root.contains(slot);
        })
        .map(node => [node.tagName.toLowerCase(), node.getAttribute('class') ?? '', node.dataset.blueprintSlot ?? ''].join('|'))
    };
  });
}

function allScreensOnOnePage(bundle: BlueprintProjectBundle): BlueprintProjectBundle {
  const clone = cloneBundle(bundle);
  clone.screens.pages = [{ id: 'all', name: 'All screens', description: 'Every screen of the fixture.' }];
  for (const screen of clone.screens.screens) {
    screen.page = 'all';
  }
  return clone;
}

function cloneBundle(bundle: BlueprintProjectBundle): BlueprintProjectBundle {
  return JSON.parse(JSON.stringify(bundle)) as BlueprintProjectBundle;
}

function boundarySelector(id: string): string {
  return `[data-boundary-id="${escapeAttribute(id)}"]`;
}

function screenFrameSelector(id: string, state = 'default'): string {
  return `${boundarySelector(id)}[data-review-state="${escapeAttribute(state)}"]`;
}

function escapeAttribute(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
