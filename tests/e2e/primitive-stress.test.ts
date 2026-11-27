import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { loadProjectFromFs } from '../../src/core/load';
import type { BlueprintProjectBundle, Platform, ReusableDefinition } from '../../src/core/types';
import { closeSharedBrowserPool, sharedBrowserPool } from '../../src/mcp/browser-pool';
import { waitForPrototypeCaptureReadiness } from '../../src/mcp/capture';
import { compilePrototypeDocument } from '../../src/prototype/compiler';

const STRESS_TIMEOUT_MS = 180_000;
const EXTREME_PROSE_200 =
  'Design system verification copy that stresses line wrapping, height growth, and responsive containment when realistic interface prose grows far beyond short specimen defaults across all widths. End copy.'.slice(0, 200);
const EXTREME_TOKEN_80 =
  'unbreakable_identifier_token_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLM';

const SPECIMEN_PADDING_TOTAL = 24;

function widthsForPlatforms(platforms: readonly Platform[]): Array<{ label: string; width: number }> {
  const hasMobile = platforms.includes('mobile');
  const hasDesktopOrWeb = platforms.includes('web') || platforms.includes('desktop');
  if (hasMobile && !hasDesktopOrWeb) {
    return [
      { label: 'narrow', width: 280 },
      { label: 'default', width: 393 },
      { label: 'wide', width: 430 }
    ];
  }
  if (!hasMobile) {
    return [
      { label: 'narrow', width: 360 },
      { label: 'default', width: 768 },
      { label: 'wide', width: 840 }
    ];
  }
  return [
    { label: 'narrow', width: 240 },
    { label: 'default', width: 480 },
    { label: 'wide', width: 640 }
  ];
}

type StressMode = 'extreme-prose' | 'extreme-token' | 'empty-template' | 'empty-span';

function buildSlotContent(primitive: ReusableDefinition, mode: StressMode): string {
  if (primitive.slots.length === 0) return '';
  if (mode === 'empty-template') {
    return primitive.slots
      .filter(slot => slot.id !== 'default')
      .map(slot => `<template slot="${slot.id}"></template>`)
      .join('');
  }
  if (mode === 'empty-span') {
    return primitive.slots
      .filter(slot => slot.id !== 'default')
      .map(slot => `<span slot="${slot.id}"></span>`)
      .join('');
  }
  const copy = mode === 'extreme-prose' ? EXTREME_PROSE_200 : EXTREME_TOKEN_80;
  return primitive.slots
    .filter(slot => slot.accepts.includes('text'))
    .map(slot => (slot.id === 'default' ? `<span>${copy}</span>` : `<span slot="${slot.id}">${copy}</span>`))
    .join('');
}

function compilePrimitiveStressHtml(
  starter: BlueprintProjectBundle,
  primitive: ReusableDefinition,
  slotChildren: string
): string {
  const hostId = '__stress_host';
  const hostPath = '__stress/host.html';
  const syntheticBundle: BlueprintProjectBundle = {
    ...starter,
    screens: {
      ...starter.screens,
      screens: [
        ...starter.screens.screens,
        {
          id: hostId,
          name: 'Stress host',
          description: 'Stress harness host screen.',
          framePresetId: starter.manifest.framePresets[0]?.id ?? 'desktop-web',
          page: starter.screens.pages[0]?.id ?? 'web',
          styleRefs: [],
          styleEvidence: [],
          notes: [],
          prototypeOnly: true,
          implementationHints: [],
          implementationTargets: [],
          prototype: {
            source: hostPath,
            styles: [],
            assetRefs: Object.keys(starter.prototypeAssetContents),
            states: ['default'],
            reviewConditions: [],
            renderedUses: [{ kind: 'primitive', id: primitive.id }]
          },
          sections: []
        }
      ]
    },
    prototypeSourceContents: {
      ...starter.prototypeSourceContents,
      [hostPath]: `<div style="padding:12px;box-sizing:border-box;"><blueprint-use kind="primitive" ref="${primitive.id}">${slotChildren}</blueprint-use></div>`
    }
  };
  return compilePrototypeDocument({
    bundle: syntheticBundle,
    target: { kind: 'screen', id: hostId },
    state: 'default'
  }).html;
}

describe('starter primitive stress matrix across widths', () => {
  after(async () => {
    await closeSharedBrowserPool();
  });

  it('renders all 33 starter primitives at narrow/default/wide widths without overflow, clipping, or dead empty wrappers', async () => {
    assert.equal(EXTREME_PROSE_200.length, 200);
    assert.equal(EXTREME_TOKEN_80.length, 80);

    const starter = await loadProjectFromFs('starter/design/blueprint');
    assert.equal(starter.primitives.primitives.length, 33);

    const failures: string[] = [];
    const modes: readonly StressMode[] = ['extreme-prose', 'extreme-token', 'empty-template', 'empty-span'];

    for (const primitive of starter.primitives.primitives) {
      const widths = widthsForPlatforms(primitive.platforms);
      const activeModes = primitive.slots.length === 0
        ? (['empty-template'] as const)
        : modes;

      for (const mode of activeModes) {
        const html = compilePrimitiveStressHtml(starter, primitive, buildSlotContent(primitive, mode));
        for (const w of widths) {
          const viewport = { width: w.width + SPECIMEN_PADDING_TOTAL, height: 800 };
          const issues = await sharedBrowserPool.withPage(
            viewport,
            async handle => {
              const doc = handle.registerDocument(html);
              try {
                await handle.page.goto(doc.url, { waitUntil: 'load' });
                await waitForPrototypeCaptureReadiness(handle.page);

                return await handle.page.evaluate(
                  ({ primitiveId, viewportWidth, checkEmptySlots }) => {
                    const found: string[] = [];
                    const root = document.querySelector<HTMLElement>(`[data-blueprint-primitive="${primitiveId}"]`);
                    if (!root) return ['missing primitive root'];

                    if (document.documentElement.scrollWidth > viewportWidth + 2) {
                      found.push(`document scrollWidth ${document.documentElement.scrollWidth} > viewport ${viewportWidth}`);
                    }

                    const rootRect = root.getBoundingClientRect();
                    const rootDisplay = getComputedStyle(root).display;
                    if (rootDisplay !== 'contents' && (rootRect.left < -2 || rootRect.right > viewportWidth + 2)) {
                      found.push(`root rect ${Math.round(rootRect.left)}..${Math.round(rootRect.right)} exceeds [0, ${viewportWidth}]`);
                    }

                    for (const el of Array.from(root.querySelectorAll('*'))) {
                      const cs = getComputedStyle(el);
                      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                      const rawRect = el.getBoundingClientRect();
                      if (rawRect.width <= 0 || rawRect.height <= 0) continue;

                      let hScroll = false;
                      let left = rawRect.left;
                      let right = rawRect.right;
                      for (let cur: Element | null = el.parentElement; cur; cur = cur.parentElement) {
                        const curStyle = getComputedStyle(cur);
                        if (curStyle.overflowX === 'auto' || curStyle.overflowX === 'scroll') {
                          hScroll = true;
                          break;
                        }
                        if (curStyle.overflowX === 'hidden' || curStyle.overflowX === 'clip') {
                          const cr = cur.getBoundingClientRect();
                          left = Math.max(left, cr.left);
                          right = Math.min(right, cr.right);
                        }
                      }
                      if (right <= left) continue;

                      if (!hScroll && (left < -2 || right > viewportWidth + 2)) {
                        found.push(`${el.tagName.toLowerCase()}.${el.className} overflows viewport (${Math.round(left)}..${Math.round(right)} > ${viewportWidth})`);
                      }

                      if (
                        rootDisplay !== 'contents' &&
                        !hScroll &&
                        (left < rootRect.left - 2 || right > rootRect.right + 2)
                      ) {
                        found.push(`${el.tagName.toLowerCase()}.${el.className} breaks containment (${Math.round(left)}..${Math.round(right)} outside root ${Math.round(rootRect.left)}..${Math.round(rootRect.right)})`);
                      }

                      // Zero clipped controls or non-ellipsis clipped text.
                      const isSrOnly = rawRect.width <= 2 && rawRect.height <= 2 && cs.overflow === 'hidden';
                      const hasEllipsis = cs.textOverflow === 'ellipsis';
                      if (!isSrOnly && !hasEllipsis && (cs.overflowX === 'hidden' || cs.overflowX === 'clip')) {
                        if (el.scrollWidth > el.clientWidth + 2) {
                          found.push(`${el.tagName.toLowerCase()}.${el.className} clips horizontally (${el.scrollWidth} > ${el.clientWidth})`);
                        }
                      }
                      if (!isSrOnly && (cs.overflowY === 'hidden' || cs.overflowY === 'clip') && !cs.webkitLineClamp?.match(/^\d+$/)) {
                        if (el.scrollHeight > el.clientHeight + 2) {
                          found.push(`${el.tagName.toLowerCase()}.${el.className} clips vertically (${el.scrollHeight} > ${el.clientHeight})`);
                        }
                      }
                    }

                    if (checkEmptySlots) {
                      for (const slotEl of Array.from(root.querySelectorAll('[data-blueprint-slot]'))) {
                        const slotName = slotEl.getAttribute('data-blueprint-slot');
                        if (!slotName || slotName === 'default') continue;
                        if (slotEl.matches(':empty, :has(> :empty:only-child)')) {
                          const cs = getComputedStyle(slotEl);
                          const r = slotEl.getBoundingClientRect();
                          if (cs.display !== 'none' && r.width > 0 && r.height > 0) {
                            found.push(`empty slot "${slotName}" left non-collapsed wrapper (${Math.round(r.width)}x${Math.round(r.height)})`);
                          }
                        }
                      }
                    }

                    return found;
                  },
                  {
                    primitiveId: primitive.id,
                    viewportWidth: viewport.width,
                    checkEmptySlots: mode === 'empty-template' || mode === 'empty-span'
                  }
                );
              } finally {
                doc.release();
              }
            },
            AbortSignal.timeout(STRESS_TIMEOUT_MS)
          );

          for (const issue of issues) {
            failures.push(`${primitive.id} [${mode} @ ${w.label}=${w.width}px]: ${issue}`);
          }
        }
      }
    }

    assert.deepEqual(failures, [], failures.join('\n'));
  });
});
