import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DecodedPng } from '../../src/core/png-decode';
import {
  evaluateRenderedAudit,
  isLargeText,
  percentile10,
  sampleTextLinePoints,
  type RenderedAuditSnapshot,
  type RenderedBox,
  type RenderedBrandMark,
  type RenderedInteractiveTarget,
  type RenderedTextRun
} from '../../src/core/rendered-rules';

function makePng(width: number, height: number, fill: [number, number, number, number]): DecodedPng {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = fill[0];
    rgba[i * 4 + 1] = fill[1];
    rgba[i * 4 + 2] = fill[2];
    rgba[i * 4 + 3] = fill[3];
  }
  return { width, height, rgba };
}

function paintRect(png: DecodedPng, box: RenderedBox, rgb: [number, number, number]): void {
  for (let y = Math.max(0, Math.floor(box.top)); y < Math.min(png.height, Math.ceil(box.bottom)); y += 1) {
    for (let x = Math.max(0, Math.floor(box.left)); x < Math.min(png.width, Math.ceil(box.right)); x += 1) {
      const idx = (y * png.width + x) * 4;
      png.rgba[idx] = rgb[0];
      png.rgba[idx + 1] = rgb[1];
      png.rgba[idx + 2] = rgb[2];
      png.rgba[idx + 3] = 255;
    }
  }
}

function baseSnapshot(overrides: Partial<RenderedAuditSnapshot> = {}): RenderedAuditSnapshot {
  return {
    targetKind: 'screen',
    boundaryId: 'demo/screen/home',
    presetType: 'desktop',
    viewport: { width: 1280, height: 800 },
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    textRuns: [],
    foregroundLeafRects: [],
    clipCandidates: [],
    interactiveTargets: [],
    fontFaces: [],
    brandMarks: [],
    paintedBoxes: [],
    orphanedHeadings: [],
    borderlessStacks: [],
    visibleSectionCount: 0,
    accentMaskBoxes: [],
    ...overrides
  };
}

function makeTextRun(overrides: Partial<RenderedTextRun> = {}): RenderedTextRun {
  const box = overrides.box ?? { left: 10, top: 70, right: 200, bottom: 90 };
  return {
    id: 'p.copy',
    enter: 1,
    exit: 2,
    text: 'Hello world',
    lineRects: [box],
    box,
    fontSize: 16,
    fontWeight: 400,
    fontFamilies: ['Inter', 'sans-serif'],
    color: [20, 20, 20],
    colorAlpha: 1,
    effectiveOpacity: 1,
    backgroundClipText: false,
    disabled: false,
    loadingDimmed: false,
    srOnly: false,
    ariaHidden: false,
    isInputFakeText: false,
    inChromeOverlay: false,
    proseExcluded: false,
    ...overrides
  };
}

function makeTarget(overrides: Partial<RenderedInteractiveTarget> = {}): RenderedInteractiveTarget {
  return {
    id: 'button.cta',
    enter: 10,
    exit: 11,
    box: { left: 20, top: 80, right: 120, bottom: 124 },
    disabled: false,
    inlineInProse: false,
    inChromeOverlay: false,
    ...overrides
  };
}

describe('rendered-rules helpers', () => {
  it('classifies large text boundaries and computes P10', () => {
    assert.equal(isLargeText(24, 400), true);
    assert.equal(isLargeText(23.9, 400), false);
    assert.equal(isLargeText(18.66, 700), true);
    assert.equal(isLargeText(18.65, 700), false);
    assert.equal(isLargeText(18.66, 699), false);

    assert.equal(percentile10([]), 0);
    assert.equal(percentile10([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), 2);
    assert.equal(percentile10([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), 2);
  });

  it('samples text line points with 1px vertical inset and caps at 64 samples', () => {
    const thin = sampleTextLinePoints([{ left: -2, top: 10, right: 5, bottom: 12 }], 20, 20);
    assert.deepEqual(thin, [[0, 11], [2, 11], [4, 11]]);

    const clampedThin = sampleTextLinePoints([{ left: 0, top: 19.5, right: 2, bottom: 20.5 }], 20, 20);
    assert.deepEqual(clampedThin, [[0, 19]]);

    const exactH2 = sampleTextLinePoints([{ left: 0, top: 0.2, right: 4, bottom: 2.2 }], 10, 10);
    assert.deepEqual(exactH2, [[0, 1], [2, 1]]);

    const exactX1 = sampleTextLinePoints([{ left: 10, top: 10, right: 10.015, bottom: 12 }], 20, 20);
    assert.deepEqual(exactX1, [[10, 11]]);

    const taller = sampleTextLinePoints([{ left: 0, top: 0, right: 4, bottom: 5 }], 10, 10);
    assert.deepEqual(taller, [[0, 1], [2, 1], [0, 3], [2, 3]]);

    const empty = sampleTextLinePoints(
      [
        { left: 25, top: 0, right: 30, bottom: 10 },
        { left: 0, top: 50, right: 5, bottom: 60 },
        { left: 0, top: 0.1, right: 10, bottom: 2.2 }
      ],
      20,
      20
    );
    assert.deepEqual(empty, []);

    const exact64 = sampleTextLinePoints([{ left: 0, top: 0, right: 32, bottom: 9 }], 32, 9);
    assert.equal(exact64.length, 64);
    assert.deepEqual(exact64[exact64.length - 1], [30, 7]);

    const dense = sampleTextLinePoints([{ left: 0, top: 0, right: 40, bottom: 18 }], 40, 18);
    assert.equal(dense.length, 64);
    assert.deepEqual(dense[0], [0, 1]);
    assert.deepEqual(dense[3], [16, 1]);
    assert.deepEqual(dense[63], [34, 17]);
  });
});

describe('rendered-contrast', () => {
  it('uses DOM fast path and enforces AA normal (4.5) and large (3.0) thresholds', () => {
    const failNormal = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [makeTextRun({ color: [119, 119, 119], opaqueBgColor: [255, 255, 255] })]
      })
    );
    assert.equal(failNormal.errors[0].ruleId, 'rendered-contrast');
    assert.match(failNormal.errors[0].message, /p\.copy contrast is 4\.48:1.*WCAG AA 4\.5:1.*Fix: adjust the text color/);

    const passNormal = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [
          makeTextRun({ color: [118, 118, 118], opaqueBgColor: [255, 255, 255] }),
          makeTextRun({ id: 'exact-45', color: [255, 255, 255], opaqueBgColor: [0, 138.54358222483657, 0] })
        ]
      })
    );
    assert.equal(passNormal.errors.length, 0);

    const failAlphaOp = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [makeTextRun({ color: [0, 0, 0], colorAlpha: 0.6, effectiveOpacity: 0.6, opaqueBgColor: [255, 255, 255] })]
      })
    );
    assert.equal(failAlphaOp.errors[0].ruleId, 'rendered-contrast');

    const passLarge = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [makeTextRun({ fontSize: 24, color: [148, 148, 148], opaqueBgColor: [255, 255, 255] })]
      })
    );
    assert.equal(passLarge.errors.length, 0);

    const failLarge = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [makeTextRun({ fontSize: 18.66, fontWeight: 700, color: [165, 165, 165], opaqueBgColor: [255, 255, 255] })]
      })
    );
    assert.equal(failLarge.errors[0].ruleId, 'rendered-contrast');
    assert.match(failLarge.errors[0].message, /3:1/);
  });

  it('samples Pass-B backdrop pixels at P10 and composites ancestor opacity', () => {
    const passB = makePng(100, 40, [0, 200, 0, 255]);
    paintRect(passB, { left: 0, top: 0, right: 30, bottom: 40 }, [20, 20, 240]);
    const run = makeTextRun({
      box: { left: 0, top: 0, right: 100, bottom: 20 },
      lineRects: [{ left: 0, top: 0, right: 100, bottom: 20 }],
      color: [20, 20, 20],
      colorAlpha: 0.6,
      effectiveOpacity: 0.6
    });
    const res = evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passB });
    assert.equal(res.errors[0].ruleId, 'rendered-contrast');
    assert.match(res.errors[0].message, /sampled P10 contrast is \d+\.\d+:1.*4\.5:1.*Fix:/);

    const passBWhite = makePng(20, 10, [255, 255, 255, 255]);
    const failPassBAlphaOp = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [
          makeTextRun({
            box: { left: 0, top: 0, right: 20, bottom: 10 },
            lineRects: [{ left: 0, top: 0, right: 20, bottom: 10 }],
            color: [0, 0, 0],
            colorAlpha: 0.6,
            effectiveOpacity: 0.6
          })
        ]
      }),
      { passB: passBWhite }
    );
    assert.equal(failPassBAlphaOp.errors[0].ruleId, 'rendered-contrast');

    // Distinct RGB pixel spots at the end ensure idx+2, y*width+x, and P10 ascending sort
    const spotPng = makePng(20, 10, [255, 255, 255, 255]);
    paintRect(spotPng, { left: 12, top: 7, right: 20, bottom: 8 }, [10, 40, 10]);
    const spotRun = makeTextRun({
      box: { left: 0, top: 0, right: 20, bottom: 9 },
      lineRects: [{ left: 0, top: 0, right: 20, bottom: 9 }],
      color: [20, 20, 20]
    });
    assert.equal(evaluateRenderedAudit(baseSnapshot({ textRuns: [spotRun] }), { passB: spotPng }).errors[0].ruleId, 'rendered-contrast');

    // (1,3)=[0,0,0], (2,3)=[0,0,255], fg=[0,200,0]: true B=255 gives 3.79:1 (fail), mutated idx-2 reads (1,3).B=0 giving 9.26:1 (pass)
    const blueSpotPng = makePng(10, 10, [0, 0, 0, 255]);
    paintRect(blueSpotPng, { left: 2, top: 2, right: 4, bottom: 5 }, [0, 0, 255]);
    const greenFgRun = makeTextRun({
      box: { left: 2, top: 2, right: 4, bottom: 5 },
      lineRects: [{ left: 2, top: 2, right: 4, bottom: 5 }],
      color: [0, 200, 0]
    });
    assert.equal(evaluateRenderedAudit(baseSnapshot({ textRuns: [greenFgRun] }), { passB: blueSpotPng }).errors[0].ruleId, 'rendered-contrast');

    const greenPatch = makePng(40, 20, [0, 220, 0, 255]);
    const bluePass = evaluateRenderedAudit(
      baseSnapshot({ textRuns: [makeTextRun({ box: { left: 0, top: 0, right: 40, bottom: 20 }, lineRects: [{ left: 0, top: 0, right: 40, bottom: 20 }], color: [10, 10, 10] })] }),
      { passB: greenPatch }
    );
    assert.equal(bluePass.errors.length, 0);

    const emptyLineRes = evaluateRenderedAudit(
      baseSnapshot({ textRuns: [makeTextRun({ lineRects: [{ left: 200, top: 200, right: 220, bottom: 220 }] })] }),
      { passB }
    );
    assert.equal(emptyLineRes.errors.length, 0);
  });

  it('exempts disabled, loading-dimmed, sr-only, zero-opacity, and aria-hidden except input fake text', () => {
    const lowColor = [230, 230, 230] as [number, number, number];
    const bg = [255, 255, 255] as [number, number, number];
    const res = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [
          makeTextRun({ id: 'dis', disabled: true, color: lowColor, opaqueBgColor: bg }),
          makeTextRun({ id: 'load', loadingDimmed: true, color: lowColor, opaqueBgColor: bg }),
          makeTextRun({ id: 'sr', srOnly: true, color: lowColor, opaqueBgColor: bg }),
          makeTextRun({ id: 'ah', ariaHidden: true, color: lowColor, opaqueBgColor: bg }),
          makeTextRun({ id: 'op0', effectiveOpacity: 0, color: lowColor, opaqueBgColor: bg }),
          makeTextRun({ id: 'a0', colorAlpha: 0, color: lowColor, opaqueBgColor: bg }),
          makeTextRun({ id: 'input-ph', ariaHidden: true, isInputFakeText: true, color: lowColor, opaqueBgColor: bg })
        ]
      })
    );
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].target, 'input-ph');
  });

  it('evaluates background-clip: text via Pass-A vs Pass-B delta core pixels', () => {
    const box = { left: 0, top: 0, right: 40, bottom: 20 };
    const run = makeTextRun({ id: 'h1.hero', backgroundClipText: true, box, lineRects: [box] });

    const passB = makePng(40, 20, [20, 20, 20, 255]);
    const sameDelta8 = makePng(40, 20, [20, 20, 28, 255]);
    const noDelta = evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passA: sameDelta8, passB });
    assert.equal(noDelta.errors[0].ruleId, 'rendered-contrast');
    assert.match(noDelta.errors[0].message, /negligible contrast.*Fix:.*at least 4\.5:1/);

    // Blue-channel reverse delta (passB brighter than passA) verifies abs(a[2] - b[2])
    const brightBlueBg = makePng(40, 20, [20, 20, 240, 255]);
    const darkBlueInk = makePng(40, 20, [20, 20, 180, 255]);
    const revClip = evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passA: darkBlueInk, passB: brightBlueBg });
    assert.equal(revClip.errors[0].ruleId, 'rendered-contrast');
    assert.match(revClip.errors[0].message, /background-clip text P10 contrast.*below 4\.5:1.*Fix:/);

    // Green-channel delta + threshold filtering (aa edges < coreThreshold ignored, core > 4.5 passes)
    const mixBg = makePng(40, 20, [20, 20, 20, 255]);
    const mixInk = makePng(40, 20, [20, 240, 20, 255]);
    paintRect(mixInk, { left: 0, top: 0, right: 20, bottom: 20 }, [20, 40, 20]);
    const filteredCorePass = evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passA: mixInk, passB: mixBg });
    assert.equal(filteredCorePass.errors.length, 0);

    // Core filter & ascending sort: 9 high-contrast pixels + last pixel at exact delta=20 with low contrast (1.26:1)
    const zeroBg = makePng(20, 4, [0, 0, 0, 255]);
    const clipEdgeInk = makePng(20, 4, [0, 240, 0, 255]);
    paintRect(clipEdgeInk, { left: 18, top: 0, right: 20, bottom: 4 }, [0, 0, 120]);
    const edgeCoreFail = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [makeTextRun({ id: 'h1.core', backgroundClipText: true, box: { left: 0, top: 0, right: 20, bottom: 4 }, lineRects: [{ left: 0, top: 0, right: 20, bottom: 4 }] })]
      }),
      { passA: clipEdgeInk, passB: zeroBg }
    );
    assert.equal(edgeCoreFail.errors[0].ruleId, 'rendered-contrast');

    // Different Pass-A and Pass-B dimensions are bounded to min(width), min(height)
    const smallPassA = makePng(8, 8, [255, 255, 255, 255]);
    const largePassB = makePng(40, 40, [20, 20, 20, 255]);
    assert.equal(evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passA: smallPassA, passB: largePassB }).errors.length, 0);
    assert.equal(evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passA: largePassB, passB: smallPassA }).errors.length, 0);

    // Missing either pass or off-screen rect skips safely
    assert.equal(evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passA: mixInk }).errors.length, 0);
    assert.equal(evaluateRenderedAudit(baseSnapshot({ textRuns: [run] }), { passB }).errors.length, 0);
    assert.equal(
      evaluateRenderedAudit(baseSnapshot({ textRuns: [{ ...run, lineRects: [{ left: 100, top: 0, right: 140, bottom: 20 }] }] }), { passA: mixInk, passB }).errors.length,
      0
    );
  });
});

describe('rendered-overflow & rendered-clipping', () => {
  it('flags horizontal viewport overflow > 2px while honoring exemptions', () => {
    const res = evaluateRenderedAudit(
      baseSnapshot({
        viewport: { width: 393, height: 852 },
        foregroundLeafRects: [
          { id: 'ok-edge', box: { left: -2, top: 0, right: 395, bottom: 20 }, decorative: false, exemptHorizontalScroll: false, exemptPeekingStrip: false },
          { id: 'deco', box: { left: -50, top: 0, right: 450, bottom: 20 }, decorative: true, exemptHorizontalScroll: false, exemptPeekingStrip: false },
          { id: 'scroll', box: { left: 0, top: 0, right: 500, bottom: 20 }, decorative: false, exemptHorizontalScroll: true, exemptPeekingStrip: false },
          { id: 'strip', box: { left: 0, top: 0, right: 500, bottom: 20 }, decorative: false, exemptHorizontalScroll: false, exemptPeekingStrip: true },
          { id: 'empty-w', box: { left: 500, top: 0, right: 500, bottom: 20 }, decorative: false, exemptHorizontalScroll: false, exemptPeekingStrip: false },
          { id: 'empty-h', box: { left: 0, top: 20, right: 500, bottom: 20 }, decorative: false, exemptHorizontalScroll: false, exemptPeekingStrip: false },
          { id: 'bad-right', box: { left: 100, top: 0, right: 395.5, bottom: 20 }, decorative: false, exemptHorizontalScroll: false, exemptPeekingStrip: false },
          { id: 'bad-left', box: { left: -2.5, top: 20, right: 100, bottom: 40 }, decorative: false, exemptHorizontalScroll: false, exemptPeekingStrip: false }
        ]
      })
    );
    assert.deepEqual(res.errors.map(e => [e.ruleId, e.target]), [
      ['rendered-overflow', 'bad-right'],
      ['rendered-overflow', 'bad-left']
    ]);
    assert.match(res.errors[0].message, /393px viewport horizontally.*100\.\.396px.*Fix:/);
  });

  it('flags horizontal and vertical text clipping without ellipsis or line-clamp', () => {
    const res = evaluateRenderedAudit(
      baseSnapshot({
        clipCandidates: [
          { id: 'sr', clipBox: { left: 0, top: 0, right: 1, bottom: 1 }, lineRects: [{ left: 0, top: 0, right: 10, bottom: 10 }], overflowHiddenX: true, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: true },
          { id: 'ell', clipBox: { left: 0, top: 0, right: 50, bottom: 20 }, lineRects: [{ left: 0, top: 0, right: 90, bottom: 20 }], overflowHiddenX: true, overflowHiddenY: false, hasEllipsis: true, hasLineClamp: false, srOnly: false },
          { id: 'clamp', clipBox: { left: 0, top: 0, right: 50, bottom: 20 }, lineRects: [{ left: 0, top: 15, right: 40, bottom: 30 }], overflowHiddenX: false, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: true, srOnly: false },
          { id: 'no-hide', clipBox: { left: 0, top: 0, right: 50, bottom: 20 }, lineRects: [{ left: 0, top: 0, right: 90, bottom: 20 }], overflowHiddenX: false, overflowHiddenY: false, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'y-only-no-x', clipBox: { left: 10, top: 0, right: 50, bottom: 30 }, lineRects: [{ left: 0, top: 5, right: 90, bottom: 20 }], overflowHiddenX: false, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'x-only-no-y', clipBox: { left: 10, top: 0, right: 100, bottom: 20 }, lineRects: [{ left: 10, top: 10, right: 90, bottom: 30 }], overflowHiddenX: true, overflowHiddenY: false, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'empty-clip', clipBox: { left: 10, top: 20, right: 100, bottom: 20 }, lineRects: [{ left: 0, top: 0, right: 200, bottom: 50 }], overflowHiddenX: true, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'empty-line', clipBox: { left: 10, top: 0, right: 50, bottom: 20 }, lineRects: [{ left: 100, top: 0, right: 100, bottom: 50 }], overflowHiddenX: true, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'tol-ok', clipBox: { left: 10, top: 0, right: 50, bottom: 30 }, lineRects: [{ left: 8, top: 28, right: 52, bottom: 32 }], overflowHiddenX: true, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'clip-x', clipBox: { left: 10, top: 0, right: 50, bottom: 20 }, lineRects: [{ left: 10, top: 0, right: 52.5, bottom: 18 }], overflowHiddenX: true, overflowHiddenY: false, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'clip-left', clipBox: { left: 10, top: 0, right: 50, bottom: 20 }, lineRects: [{ left: 7.5, top: 0, right: 50, bottom: 18 }], overflowHiddenX: true, overflowHiddenY: false, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'clip-y', clipBox: { left: 10, top: 0, right: 100, bottom: 30 }, lineRects: [{ left: 10, top: 20, right: 80, bottom: 32.5 }], overflowHiddenX: false, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'ok-below', clipBox: { left: 10, top: 0, right: 100, bottom: 30 }, lineRects: [{ left: 10, top: 28, right: 80, bottom: 45 }], overflowHiddenX: false, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'ok-clip-y-tol', clipBox: { left: 10, top: 0, right: 100, bottom: 30 }, lineRects: [{ left: 10, top: 20, right: 80, bottom: 32 }], overflowHiddenX: false, overflowHiddenY: true, hasEllipsis: false, hasLineClamp: false, srOnly: false },
          { id: 'clip-no-ov', clipBox: { left: 10, top: 0, right: 20, bottom: 20 }, lineRects: [{ left: 0, top: 0, right: 500, bottom: 500 }], overflowHiddenX: false, overflowHiddenY: false, hasEllipsis: false, hasLineClamp: false, srOnly: false }
        ]
      })
    );
    assert.deepEqual(res.errors.map(e => [e.ruleId, e.target]), [
      ['rendered-clipping', 'clip-x'],
      ['rendered-clipping', 'clip-left'],
      ['rendered-clipping', 'clip-y']
    ]);
    assert.match(res.errors[0].message, /clips visible text.*Fix:/);
  });
});

describe('rendered-overlap, rendered-safe-area, and touch targets', () => {
  it('flags same-flow text and interactive overlaps while excluding ancestors and chrome overlays', () => {
    const res = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [
          makeTextRun({
            id: 't1',
            enter: 1,
            exit: 4,
            lineRects: [
              { left: 400, top: 400, right: 420, bottom: 420 },
              { left: 10, top: 10, right: 100, bottom: 30 }
            ],
            box: { left: 10, top: 10, right: 100, bottom: 30 }
          }),
          makeTextRun({ id: 't-child', enter: 2, exit: 3, box: { left: 10, top: 10, right: 60, bottom: 30 } }),
          makeTextRun({ id: 't-start-eq', enter: 1, exit: 3, box: { left: 10, top: 10, right: 60, bottom: 30 } }),
          makeTextRun({ id: 't3-outer', enter: 120, exit: 124, box: { left: 400, top: 10, right: 460, bottom: 30 } }),
          makeTextRun({ id: 't-tail-eq', enter: 122, exit: 124, box: { left: 400, top: 10, right: 460, bottom: 30 } }),
          makeTextRun({ id: 't-end-eq', enter: 102, exit: 105, box: { left: 200, top: 10, right: 260, bottom: 30 } }),
          makeTextRun({ id: 't2-outer', enter: 100, exit: 105, box: { left: 200, top: 10, right: 260, bottom: 30 } }),
          makeTextRun({ id: 't-rev-start-child', enter: 110, exit: 113, box: { left: 300, top: 10, right: 360, bottom: 30 } }),
          makeTextRun({ id: 't-rev-start-parent', enter: 110, exit: 115, box: { left: 300, top: 10, right: 360, bottom: 30 } }),
          makeTextRun({
            id: 't2',
            enter: 5,
            exit: 6,
            box: { left: 80, top: 15, right: 160, bottom: 35 },
            lineRects: [
              { left: 0, top: 0, right: 5, bottom: 5 },
              { left: 80, top: 15, right: 160, bottom: 35 }
            ]
          }),
          makeTextRun({ id: 'p-a', enter: 200, exit: 201, fontSize: 10, box: { left: 100, top: 100, right: 200, bottom: 120 } }),
          makeTextRun({ id: 'p-bx', enter: 202, exit: 203, fontSize: 10, box: { left: 198, top: 100, right: 250, bottom: 120 } }),
          makeTextRun({ id: 'p-by', enter: 204, exit: 205, fontSize: 10, box: { left: 100, top: 118, right: 200, bottom: 140 } }),
          makeTextRun({
            id: 'ml-a',
            enter: 206,
            exit: 207,
            fontSize: 10,
            box: { left: 0, top: 500, right: 200, bottom: 560 },
            lineRects: [{ left: 0, top: 500, right: 100, bottom: 520 }]
          }),
          makeTextRun({
            id: 'ml-edge-x',
            enter: 208,
            exit: 209,
            fontSize: 10,
            box: { left: 0, top: 500, right: 200, bottom: 560 },
            lineRects: [{ left: 98, top: 500, right: 180, bottom: 520 }]
          }),
          makeTextRun({
            id: 'ml-edge-y',
            enter: 210,
            exit: 211,
            fontSize: 10,
            box: { left: 0, top: 500, right: 200, bottom: 560 },
            lineRects: [{ left: 0, top: 518, right: 100, bottom: 540 }]
          }),
          makeTextRun({ id: 't-hidden', enter: 11, exit: 12, ariaHidden: true, box: { left: 10, top: 10, right: 100, bottom: 30 } }),
          makeTextRun({ id: 't-empty-lines', enter: 13, exit: 14, lineRects: [], box: { left: 10, top: 10, right: 100, bottom: 30 } }),
          makeTextRun({ id: 't-chrome', enter: 15, exit: 16, inChromeOverlay: true, chromeBarGroup: 'bar1', box: { left: 10, top: 10, right: 100, bottom: 30 } }),
          makeTextRun({ id: 't-clipped-bleed', enter: 210, exit: 211, box: { left: 500, top: 10, right: 550, bottom: 30 }, lineRects: [{ left: 500, top: 10, right: 650, bottom: 30 }] }),
          makeTextRun({ id: 't-clipped-sib', enter: 212, exit: 213, box: { left: 552, top: 10, right: 620, bottom: 30 } })
        ],
        interactiveTargets: [
          makeTarget({ id: 'b1', enter: 10, exit: 11, box: { left: 0, top: 50, right: 50, bottom: 94 } }),
          makeTarget({ id: 'b2', enter: 12, exit: 13, box: { left: 45, top: 50, right: 95, bottom: 94 } }),
          makeTarget({ id: 'b-edge-a', enter: 20, exit: 21, box: { left: 0, top: 200, right: 50, bottom: 244 } }),
          makeTarget({ id: 'b-edge-x', enter: 22, exit: 23, box: { left: 48, top: 200, right: 100, bottom: 244 } }),
          makeTarget({ id: 'b-edge-y', enter: 24, exit: 25, box: { left: 0, top: 242, right: 50, bottom: 280 } }),
          makeTarget({ id: 'b-dis', enter: 13, exit: 13, disabled: true, box: { left: 0, top: 50, right: 50, bottom: 94 } }),
          makeTarget({ id: 'b-bar-1', enter: 14, exit: 15, inChromeOverlay: true, chromeBarGroup: 'bar2', box: { left: 0, top: 750, right: 45, bottom: 794 } }),
          makeTarget({ id: 'b-bar-2', enter: 16, exit: 17, inChromeOverlay: true, chromeBarGroup: 'bar2', box: { left: 40, top: 750, right: 85, bottom: 794 } }),
          makeTarget({ id: 'b-bar-other', enter: 18, exit: 19, inChromeOverlay: true, chromeBarGroup: 'bar3', box: { left: 0, top: 750, right: 45, bottom: 794 } })
        ]
      })
    );
    assert.deepEqual(res.errors.map(e => [e.ruleId, e.target]), [
      ['rendered-overlap', 't1 <> t2'],
      ['rendered-overlap', 'b1 <> b2'],
      ['rendered-overlap', 'b-bar-1 <> b-bar-2']
    ]);
    assert.match(res.errors[0].message, /Text runs t1 and t2 overlap.*Fix:/);
    assert.match(res.errors[1].message, /Interactive targets b1 and b2 overlap.*Fix:/);
  });

  it('ignores minor display-font em-box vertical bleed <= 0.16*fontSize while flagging real vertical collision', () => {
    const res = evaluateRenderedAudit(
      baseSnapshot({
        textRuns: [
          makeTextRun({ id: 'lbl', enter: 1, exit: 2, fontSize: 8, box: { left: 10, top: 10, right: 50, bottom: 20 } }),
          makeTextRun({ id: 'bleed', enter: 3, exit: 4, fontSize: 21, box: { left: 10, top: 17, right: 50, bottom: 43 } }),
          makeTextRun({ id: 'lbl2', enter: 5, exit: 6, fontSize: 8, box: { left: 60, top: 10, right: 100, bottom: 20 } }),
          makeTextRun({ id: 'real-hit', enter: 7, exit: 8, fontSize: 21, box: { left: 60, top: 16, right: 100, bottom: 42 } })
        ]
      })
    );
    assert.deepEqual(
      res.errors.filter(e => e.ruleId === 'rendered-overlap').map(e => e.target),
      ['lbl2 <> real-hit']
    );
  });

  it('flags mobile safe area intrusion and WCAG 2.5.8 touch target blockers + 44px advisories', () => {
    const res = evaluateRenderedAudit(
      baseSnapshot({
        presetType: 'mobile',
        viewport: { width: 393, height: 852 },
        safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
        textRuns: [
          makeTextRun({
            id: 'top-text',
            lineRects: [
              { left: 16, top: 80, right: 120, bottom: 100 },
              { left: 16, top: 58.4, right: 120, bottom: 78 }
            ]
          }),
          makeTextRun({ id: 'tol-top', box: { left: 16, top: 58.5, right: 120, bottom: 78 } }),
          makeTextRun({ id: 'above-vp', box: { left: 16, top: -20, right: 120, bottom: 0 } }),
          makeTextRun({ id: 'below-vp', box: { left: 16, top: 852, right: 120, bottom: 872 } }),
          makeTextRun({ id: 'empty-sa', box: { left: 16, top: 10, right: 120, bottom: 10 } }),
          makeTextRun({ id: 'tol-bot', box: { left: 16, top: 800, right: 120, bottom: 818.5 } }),
          makeTextRun({ id: 'hidden-safe', ariaHidden: true, box: { left: 16, top: 10, right: 120, bottom: 30 } })
        ],
        interactiveTargets: [
          makeTarget({ id: 'bottom-btn', enter: 10, exit: 11, box: { left: 20, top: 774, right: 100, bottom: 818.6 } }),
          makeTarget({ id: 'dis-safe', enter: 11, exit: 11, disabled: true, box: { left: 20, top: 10, right: 100, bottom: 54 } }),
          makeTarget({ id: 'tiny-a', enter: 12, exit: 13, box: { left: 20, top: 200, right: 36, bottom: 216 } }),
          makeTarget({ id: 'tiny-b', enter: 14, exit: 15, box: { left: 40, top: 200, right: 56, bottom: 216 } }),
          makeTarget({ id: 'isolated-small', enter: 16, exit: 17, box: { left: 200, top: 300, right: 220, bottom: 320 } }),
          makeTarget({ id: 'edge-12', enter: 17, exit: 17, box: { left: 222, top: 300, right: 266, bottom: 344 } }),
          // Two 2x2 tiny targets spaced 23.9px vertically (blocked) and exactly 24.0px away (passes)
          makeTarget({ id: 'micro-1', enter: 22, exit: 23, box: { left: 300, top: 400, right: 302, bottom: 402 } }),
          makeTarget({ id: 'micro-2', enter: 24, exit: 25, box: { left: 300, top: 423.9, right: 302, bottom: 425.9 } }),
          makeTarget({ id: 'micro-far', enter: 26, exit: 27, box: { left: 300, top: 447.9, right: 302, bottom: 449.9 } }),
          // 24x24 & 24x44 & 44x24 exact boundaries (overlapping by 1px < 2px overlap tolerance so < 12px from neighbor center)
          makeTarget({ id: 'exact-24', enter: 28, exit: 29, box: { left: 20, top: 626, right: 44, bottom: 650 } }),
          makeTarget({ id: 'short-h', enter: 30, exit: 31, box: { left: 20, top: 650, right: 70, bottom: 673.5 } }),
          makeTarget({ id: 'tall-narrow', enter: 32, exit: 33, box: { left: 20, top: 700, right: 63, bottom: 744 } }),
          makeTarget({ id: 'min24-w', enter: 34, exit: 35, box: { left: 200, top: 500, right: 224, bottom: 544 } }),
          makeTarget({ id: 'min24-w-nbr', enter: 36, exit: 37, box: { left: 223, top: 500, right: 267, bottom: 544 } }),
          makeTarget({ id: 'min24-h', enter: 38, exit: 39, box: { left: 280, top: 500, right: 324, bottom: 524 } }),
          makeTarget({ id: 'min24-h-nbr', enter: 40, exit: 41, box: { left: 280, top: 523, right: 324, bottom: 567 } }),
          makeTarget({ id: 'min24-sq', enter: 42, exit: 43, box: { left: 340, top: 500, right: 364, bottom: 524 } }),
          makeTarget({ id: 'min24-sq-nbr', enter: 44, exit: 45, box: { left: 363, top: 500, right: 407, bottom: 544 } }),
          makeTarget({ id: 'narrow-tall', enter: 46, exit: 47, box: { left: 200, top: 620, right: 218, bottom: 650 } }),
          makeTarget({ id: 'narrow-tall-nbr', enter: 48, exit: 49, box: { left: 220, top: 620, right: 264, bottom: 664 } }),
          makeTarget({ id: 'inline-link', enter: 18, exit: 19, inlineInProse: true, box: { left: 10, top: 400, right: 20, bottom: 414 } }),
          makeTarget({ id: 'ergonomic-ok', enter: 20, exit: 21, box: { left: 20, top: 500, right: 120, bottom: 544 } })
        ]
      })
    );
    assert.deepEqual(res.errors.map(e => [e.ruleId, e.target]), [
      ['rendered-safe-area', 'top-text'],
      ['rendered-safe-area', 'bottom-btn'],
      ['rendered-touch-target', 'tiny-a'],
      ['rendered-touch-target', 'tiny-b'],
      ['rendered-touch-target', 'micro-1'],
      ['rendered-touch-target', 'micro-2'],
      ['rendered-touch-target', 'short-h'],
      ['rendered-touch-target', 'narrow-tall']
    ]);
    assert.match(res.errors[0].message, /top=59px, bottom=34px.*Fix:/);
    assert.match(res.errors[1].message, /Interactive target bottom-btn.*Fix:/);
    assert.match(res.errors[2].message, /16x16px.*Fix:/);
    const erg = res.advisories.filter(a => a.rule === 'mobile-touch-target-ergonomic');
    assert.deepEqual(
      erg.map(a => a.target),
      ['tiny-a', 'tiny-b', 'isolated-small', 'micro-1', 'micro-2', 'micro-far', 'exact-24', 'short-h', 'tall-narrow', 'min24-w', 'min24-h', 'min24-sq', 'narrow-tall']
    );
    assert.match(erg[0].message, /16x16px.*44x44px/);

    // Safe-area checks top-only and bottom-only independently (including scrolled partially past 0 / height edges)
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          targetKind: 'screen',
          presetType: 'mobile',
          viewport: { width: 393, height: 852 },
          safeArea: { top: 0, right: 0, bottom: 34, left: 0 },
          textRuns: [makeTextRun({ id: 'scrolled-top', box: { left: 10, top: -5, right: 100, bottom: 10 } })]
        })
      ).errors.length,
      0
    );
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          targetKind: 'screen',
          presetType: 'mobile',
          viewport: { width: 393, height: 852 },
          safeArea: { top: 59, right: 0, bottom: 0, left: 0 },
          textRuns: [makeTextRun({ id: 'scrolled-bot', box: { left: 10, top: 848, right: 100, bottom: 860 } })]
        })
      ).errors.length,
      0
    );

    // Skips safe-area on component targets or when both safeTop and safeBottom are 0
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          targetKind: 'component',
          presetType: 'mobile',
          safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
          textRuns: [makeTextRun({ id: 'comp-text', box: { left: 10, top: 10, right: 100, bottom: 30 } })]
        })
      ).errors.length,
      0
    );
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          targetKind: 'screen',
          presetType: 'mobile',
          safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
          textRuns: [makeTextRun({ id: 'no-sa', box: { left: 10, top: 0, right: 100, bottom: 20 } })]
        })
      ).errors.length,
      0
    );
  });
});

describe('fonts, brand marks, prose measure, gestalt, scale, and accent coverage', () => {
  it('flags font load, asset font fallback, and untyped Times resolution', () => {
    const res = evaluateRenderedAudit(
      baseSnapshot({
        fontFaces: [
          { family: 'BrokenFont', status: 'error' },
          { family: 'OkFont', status: 'loaded' }
        ],
        failedFontAssets: [{ family: 'BadAsset', assetRef: 'prototype/assets/bad.woff2', reason: 'decode failed' }],
        brandFonts: [
          { family: 'Inter Tight', source: 'asset', assets: ['a.woff2'] },
          { family: '-apple-system', source: 'system', assets: [] }
        ],
        hasDeclaredSerifBrandFont: false,
        textRuns: [
          makeTextRun({
            id: 'fallback-run',
            fontFamilies: ['Unknown', 'inter tight', 'sans-serif'],
            platformFonts: [{ familyName: 'Arial', isCustomFont: false, glyphCount: 5 }]
          }),
          makeTextRun({
            id: 'custom-ok',
            enter: 2,
            exit: 2,
            box: { left: 10, top: 95, right: 200, bottom: 115 },
            lineRects: [{ left: 10, top: 95, right: 200, bottom: 115 }],
            fontFamilies: ['Inter Tight'],
            platformFonts: [
              { familyName: 'Arial', isCustomFont: false, glyphCount: 2 },
              { familyName: 'Inter Tight', isCustomFont: true, glyphCount: 5 }
            ]
          }),
          makeTextRun({
            id: 'custom-zero-glyphs',
            enter: 2,
            exit: 2,
            box: { left: 10, top: 115, right: 200, bottom: 135 },
            lineRects: [{ left: 10, top: 115, right: 200, bottom: 135 }],
            fontFamilies: ['Inter Tight'],
            platformFonts: [{ familyName: 'Inter Tight', isCustomFont: true, glyphCount: 0 }]
          }),
          makeTextRun({
            id: 'system-ok',
            enter: 3,
            exit: 4,
            box: { left: 10, top: 140, right: 200, bottom: 160 },
            lineRects: [{ left: 10, top: 140, right: 200, bottom: 160 }],
            fontFamilies: ['-apple-system', 'Inter Tight'],
            platformFonts: [{ familyName: '.AppleSystemUIFont', isCustomFont: false, glyphCount: 5 }]
          }),
          makeTextRun({
            id: 'untyped-times',
            enter: 5,
            exit: 6,
            box: { left: 10, top: 165, right: 200, bottom: 185 },
            lineRects: [{ left: 10, top: 165, right: 200, bottom: 185 }],
            fontFamilies: ['Times'],
            platformFonts: [
              { familyName: 'Arial', isCustomFont: false, glyphCount: 2 },
              { familyName: ' Times   New  Roman ', isCustomFont: false, glyphCount: 4 }
            ]
          }),
          makeTextRun({
            id: 'untyped-short-times',
            enter: 10,
            exit: 11,
            box: { left: 10, top: 250, right: 200, bottom: 265 },
            lineRects: [{ left: 10, top: 250, right: 200, bottom: 265 }],
            fontFamilies: ['Times'],
            platformFonts: [{ familyName: 'Times', isCustomFont: false, glyphCount: 3 }]
          }),
          makeTextRun({
            id: 'fake-times-name',
            enter: 6,
            exit: 6,
            box: { left: 10, top: 186, right: 200, bottom: 200 },
            lineRects: [{ left: 10, top: 186, right: 200, bottom: 200 }],
            fontFamilies: ['My Times'],
            platformFonts: [
              { familyName: 'Not Times', isCustomFont: false, glyphCount: 4 },
              { familyName: 'Times Extra', isCustomFont: false, glyphCount: 4 }
            ]
          }),
          makeTextRun({
            id: 'times-zero-glyph',
            enter: 6,
            exit: 6,
            box: { left: 10, top: 202, right: 200, bottom: 215 },
            lineRects: [{ left: 10, top: 202, right: 200, bottom: 215 }],
            fontFamilies: ['Times'],
            platformFonts: [{ familyName: 'Times', isCustomFont: false, glyphCount: 0 }]
          }),
          makeTextRun({
            id: 'hidden-times',
            ariaHidden: true,
            enter: 7,
            exit: 7,
            fontFamilies: ['Times'],
            platformFonts: [{ familyName: 'Times', isCustomFont: false, glyphCount: 3 }]
          }),
          makeTextRun({
            id: 'symbols-only',
            enter: 8,
            exit: 9,
            box: { left: 10, top: 220, right: 200, bottom: 240 },
            lineRects: [{ left: 10, top: 220, right: 200, bottom: 240 }],
            text: '··· — ★',
            fontFamilies: ['Inter Tight'],
            platformFonts: [{ familyName: 'Arial', isCustomFont: false, glyphCount: 3 }]
          })
        ]
      })
    );
    assert.deepEqual(res.errors.map(e => [e.ruleId, e.target]), [
      ['rendered-font-load', 'BrokenFont'],
      ['rendered-font-load', 'BadAsset (prototype/assets/bad.woff2)'],
      ['rendered-font-fallback', 'fallback-run'],
      ['rendered-font-fallback', 'custom-zero-glyphs'],
      ['rendered-untyped-text', 'untyped-times'],
      ['rendered-untyped-text', 'untyped-short-times']
    ]);
    assert.match(res.errors[0].message, /FontFace "BrokenFont".*Fix:/);
    assert.match(res.errors[1].message, /Brand font "BadAsset".*decode failed.*Fix:/);
    assert.match(res.errors[2].message, /Inter Tight.*Fix:/);
    assert.match(res.errors[4].message, /browser-default Times.*Fix:/);

    const serifDeclared = evaluateRenderedAudit(
      baseSnapshot({
        hasDeclaredSerifBrandFont: true,
        textRuns: [
          makeTextRun({
            id: 'serif-ok',
            fontFamilies: ['Times'],
            platformFonts: [{ familyName: 'Times New Roman', isCustomFont: false, glyphCount: 4 }]
          })
        ]
      })
    );
    assert.equal(serifDeclared.errors.length, 0);
  });

  it('validates brand minimum size, aspect drift, bloom dedup, and lockup clear space', () => {
    const wordmark: RenderedBrandMark = {
      markId: 'wordmark',
      elementId: 'svg.wordmark',
      enter: 10,
      exit: 11,
      fullBox: { left: 20, top: 20, right: 70, bottom: 40 },
      clippedBox: { left: 20, top: 20, right: 70, bottom: 40 },
      inkBox: { left: 20, top: 20, right: 70, bottom: 40 },
      viewBoxWidth: 100,
      viewBoxHeight: 40,
      occluded: false,
      decorativeCroppedBg: false,
      lockupGroupId: 'lockup:9',
      minimumSize: { px: 64, axis: 'width' },
      clearSpace: { ratio: 0.5, basis: 'height' }
    };
    const mark2: RenderedBrandMark = {
      markId: 'submark',
      elementId: 'svg.submark',
      enter: 12,
      exit: 13,
      fullBox: { left: 75, top: 22, right: 95, bottom: 38 },
      clippedBox: { left: 75, top: 22, right: 95, bottom: 38 },
      inkBox: { left: 75, top: 22, right: 95, bottom: 38 },
      viewBoxWidth: 0,
      viewBoxHeight: 0,
      occluded: false,
      decorativeCroppedBg: false,
      lockupGroupId: 'lockup:9',
      minimumSize: { px: 16.6, axis: 'height' },
      clearSpace: { ratio: 0.2, basis: 'width' }
    };
    const res = evaluateRenderedAudit(
      baseSnapshot({
        brandMarks: [
          wordmark,
          mark2,
          // Stacked bloom duplicate (IoU > 0.7) -> deduplicated; same box with different markId -> kept
          { ...wordmark, enter: 14, exit: 15 },
          { ...wordmark, markId: 'other-mark', elementId: 'svg.other', enter: 14, exit: 15, minimumSize: undefined, clearSpace: undefined },
          // Boundary IoU == 0.7 -> NOT deduplicated: 0..17 x 0..10 vs 3..20 x 0..10 => inter 140 / union 200 = 0.7
          {
            ...wordmark,
            markId: 'iou-edge',
            elementId: 'svg.iou-edge-1',
            enter: 16,
            exit: 17,
            lockupGroupId: undefined,
            fullBox: { left: 0, top: 100, right: 17, bottom: 110 },
            clippedBox: { left: 0, top: 100, right: 17, bottom: 110 },
            inkBox: { left: 0, top: 100, right: 17, bottom: 110 },
            viewBoxWidth: 17,
            viewBoxHeight: 10,
            minimumSize: { px: 17.6, axis: 'width' },
            clearSpace: { ratio: 0.5, basis: 'width' }
          },
          {
            ...wordmark,
            markId: 'iou-edge',
            elementId: 'svg.iou-edge-2',
            enter: 18,
            exit: 19,
            lockupGroupId: undefined,
            fullBox: { left: 3, top: 100, right: 20, bottom: 110 },
            clippedBox: { left: 3, top: 100, right: 20, bottom: 110 },
            inkBox: { left: 3, top: 100, right: 20, bottom: 110 },
            viewBoxWidth: 17,
            viewBoxHeight: 10,
            minimumSize: { px: 17.6, axis: 'width' },
            clearSpace: { ratio: 0, basis: 'height' }
          },
          // Height boundary (16 - 0.5 = 15.5 passes, 15.49 fails) & aspect drift boundary (<= 5% passes, 5.1% fails) & missing viewBox dims
          {
            ...wordmark,
            markId: 'globe',
            elementId: 'svg.globe-ok',
            enter: 20,
            exit: 21,
            lockupGroupId: undefined,
            fullBox: { left: 200, top: 20, right: 220.99, bottom: 40 },
            clippedBox: { left: 200, top: 20, right: 220.99, bottom: 35.5 },
            inkBox: { left: 200, top: 20, right: 220.99, bottom: 35.5 },
            viewBoxWidth: 40,
            viewBoxHeight: 40,
            minimumSize: { px: 16, axis: 'height' },
            clearSpace: undefined
          },
          {
            ...wordmark,
            markId: 'ratio-ok',
            elementId: 'svg.ratio-ok',
            enter: 20,
            exit: 21,
            lockupGroupId: undefined,
            fullBox: { left: 0, top: 200, right: 240, bottom: 300 },
            clippedBox: { left: 0, top: 200, right: 240, bottom: 300 },
            inkBox: { left: 0, top: 200, right: 240, bottom: 300 },
            viewBoxWidth: 250,
            viewBoxHeight: 100,
            minimumSize: undefined,
            clearSpace: undefined
          },
          {
            ...wordmark,
            markId: 'drift-5',
            elementId: 'svg.drift-5',
            enter: 20,
            exit: 21,
            lockupGroupId: undefined,
            fullBox: { left: 0, top: 320, right: 105, bottom: 330 },
            clippedBox: { left: 0, top: 320, right: 105, bottom: 330 },
            inkBox: { left: 0, top: 320, right: 105, bottom: 330 },
            viewBoxWidth: 100,
            viewBoxHeight: 10,
            minimumSize: undefined,
            clearSpace: undefined
          },
          {
            ...wordmark,
            markId: 'no-vb-w',
            elementId: 'svg.no-vb-w',
            enter: 20,
            exit: 21,
            lockupGroupId: undefined,
            fullBox: { left: 0, top: 350, right: 100, bottom: 360 },
            clippedBox: { left: 0, top: 350, right: 100, bottom: 360 },
            inkBox: { left: 0, top: 350, right: 100, bottom: 360 },
            viewBoxWidth: 0,
            viewBoxHeight: 40,
            minimumSize: undefined,
            clearSpace: undefined
          },
          {
            ...wordmark,
            markId: 'no-vb-h',
            elementId: 'svg.no-vb-h',
            enter: 20,
            exit: 21,
            lockupGroupId: undefined,
            fullBox: { left: 0, top: 370, right: 100, bottom: 380 },
            clippedBox: { left: 0, top: 370, right: 100, bottom: 380 },
            inkBox: { left: 0, top: 370, right: 100, bottom: 380 },
            viewBoxWidth: 40,
            viewBoxHeight: 0,
            minimumSize: undefined,
            clearSpace: undefined
          },
          {
            ...wordmark,
            markId: 'globe',
            elementId: 'svg.globe-vert',
            enter: 21,
            exit: 21,
            lockupGroupId: undefined,
            fullBox: { left: 200, top: 500, right: 220, bottom: 520 },
            clippedBox: { left: 200, top: 500, right: 220, bottom: 520 },
            inkBox: { left: 200, top: 500, right: 220, bottom: 520 },
            viewBoxWidth: 20,
            viewBoxHeight: 20,
            minimumSize: undefined,
            clearSpace: undefined
          },
          {
            ...wordmark,
            markId: 'globe',
            elementId: 'svg.globe-bad',
            enter: 22,
            exit: 23,
            lockupGroupId: undefined,
            fullBox: { left: 300, top: 20, right: 344, bottom: 40 },
            clippedBox: { left: 300, top: 20, right: 344, bottom: 35.4 },
            inkBox: { left: 300, top: 20, right: 344, bottom: 35.4 },
            viewBoxWidth: 40,
            viewBoxHeight: 40,
            minimumSize: { px: 16, axis: 'height' },
            clearSpace: undefined
          },
          // Width-based clearSpace & clean mark with empty paintedBox (verifies width basis + top/bottom clear space)
          {
            ...wordmark,
            markId: 'width-basis',
            elementId: 'svg.width-basis',
            enter: 24,
            exit: 25,
            lockupGroupId: 'lockup:24',
            fullBox: { left: 400, top: 200, right: 450, bottom: 210 },
            clippedBox: { left: 400, top: 200, right: 450, bottom: 210 },
            inkBox: { left: 400, top: 200, right: 450, bottom: 210 },
            viewBoxWidth: 50,
            viewBoxHeight: 10,
            minimumSize: undefined,
            clearSpace: { ratio: 0.2, basis: 'width' }
          },
          {
            ...wordmark,
            markId: 'clean-solo',
            elementId: 'svg.clean-solo',
            enter: 26,
            exit: 27,
            lockupGroupId: undefined,
            fullBox: { left: 600, top: 200, right: 640, bottom: 220 },
            clippedBox: { left: 600, top: 200, right: 640, bottom: 220 },
            inkBox: { left: 600, top: 200, right: 640, bottom: 220 },
            viewBoxWidth: 40,
            viewBoxHeight: 20,
            minimumSize: undefined,
            clearSpace: { ratio: 0.5, basis: 'height' }
          },
          { ...wordmark, markId: 'bg', enter: 30, exit: 31, decorativeCroppedBg: true, minimumSize: { px: 500, axis: 'width' } },
          { ...wordmark, markId: 'occ', enter: 40, exit: 41, occluded: true, minimumSize: { px: 500, axis: 'width' } }
        ],
        paintedBoxes: [
          { id: 'empty-box', enter: 45, exit: 46, box: { left: 605, top: 205, right: 605, bottom: 215 } },
          { id: 'header', enter: 1, exit: 15, box: { left: 0, top: 0, right: 300, bottom: 80 } },
          { id: 'companion-2', enter: 12, exit: 13, box: { left: 76, top: 20, right: 94, bottom: 40 } },
          // Outside exclusionZone on top/left/bottom (unionInk [20..95, 20..40], clearPx 10 => [10..105, 10..50])
          { id: 'far-top', enter: 48, exit: 48, box: { left: 20, top: 0, right: 50, bottom: 10.5 } },
          { id: 'far-left', enter: 49, exit: 49, box: { left: 0, top: 20, right: 10.5, bottom: 40 } },
          { id: 'far-bot', enter: 50, exit: 50, box: { left: 20, top: 49.5, right: 50, bottom: 60 } },
          { id: 'nav.link', enter: 51, exit: 52, box: { left: 103, top: 22, right: 140, bottom: 38 } },
          // Intrudes width-basis only at bottom (top=218.5 < 210+10=220, height basis would be 2 => bottom=212, so missed!)
          { id: 'width-bot-hit', enter: 52, exit: 52, box: { left: 410, top: 218.5, right: 440, bottom: 230 } },
          // Intrudes clean-solo top edge only (clean-solo top=200 - 10 = 190 => hit [610..630, 180..192]) - also test non-intrusion before bottom
          { id: 'solo-hit', enter: 53, exit: 54, box: { left: -5, top: 100, right: 5, bottom: 110 } }
        ]
      })
    );
    assert.deepEqual(res.errors.map(e => [e.ruleId, e.target]), [
      ['rendered-brand-min-size', 'svg.wordmark'],
      ['rendered-brand-min-size', 'svg.submark'],
      ['rendered-brand-min-size', 'svg.iou-edge-1'],
      ['rendered-brand-min-size', 'svg.iou-edge-2'],
      ['rendered-brand-min-size', 'svg.globe-bad'],
      ['rendered-brand-min-size', 'svg.globe-bad']
    ]);
    assert.match(res.errors[0].message, /50\.0px along width, below minimum 64px.*Fix:/);
    assert.match(res.errors[5].message, /drifted by 120\.0% \(> 5%\).*Fix:/);
    assert.deepEqual(
      res.advisories.map(a => [a.rule, a.target]),
      [
        ['brand-clear-space', 'wordmark+submark+other-mark'],
        ['brand-clear-space', 'iou-edge'],
        ['brand-clear-space', 'width-basis']
      ]
    );
    assert.match(res.advisories[0].message, /clear space \(10\.0px\) is intruded upon by nav\.link/);

    // Lockup top/bottom clear-space intrusion when unionInk combines two marks of different top/bottom
    const topBotRes = evaluateRenderedAudit(
      baseSnapshot({
        brandMarks: [
          { ...wordmark, clearSpace: { ratio: 0.5, basis: 'height' }, fullBox: { left: 20, top: 30, right: 60, bottom: 50 }, clippedBox: { left: 20, top: 30, right: 60, bottom: 50 }, inkBox: { left: 20, top: 30, right: 60, bottom: 50 } },
          { ...mark2, clearSpace: { ratio: 0.2, basis: 'width' }, fullBox: { left: 70, top: 10, right: 90, bottom: 26 }, clippedBox: { left: 70, top: 10, right: 90, bottom: 26 }, inkBox: { left: 70, top: 10, right: 90, bottom: 26 } }
        ],
        paintedBoxes: [{ id: 'top-intruder', enter: 50, exit: 51, box: { left: 30, top: 0, right: 50, bottom: 2 } }]
      })
    );
    assert.equal(topBotRes.advisories[0].target, 'wordmark+submark');
    const botRes = evaluateRenderedAudit(
      baseSnapshot({
        brandMarks: [
          { ...wordmark, clearSpace: { ratio: 0.5, basis: 'height' }, fullBox: { left: 20, top: 30, right: 60, bottom: 50 }, clippedBox: { left: 20, top: 30, right: 60, bottom: 50 }, inkBox: { left: 20, top: 30, right: 60, bottom: 50 } },
          { ...mark2, clearSpace: { ratio: 0.2, basis: 'width' }, fullBox: { left: 70, top: 10, right: 90, bottom: 26 }, clippedBox: { left: 70, top: 10, right: 90, bottom: 26 }, inkBox: { left: 70, top: 10, right: 90, bottom: 26 } }
        ],
        paintedBoxes: [{ id: 'bot-intruder', enter: 50, exit: 51, box: { left: 30, top: 58, right: 50, bottom: 70 } }]
      })
    );
    assert.equal(botRes.advisories[0].target, 'wordmark+submark');

    // Vertical-only partial IoU <= 0.7 keeps both marks (kills Math.min/max bottom/top swaps in boxIoU)
    const verticalIouRes = evaluateRenderedAudit(
      baseSnapshot({
        brandMarks: [
          {
            ...wordmark,
            markId: 'v-iou',
            elementId: 'svg.v-iou-1',
            enter: 10,
            exit: 11,
            lockupGroupId: undefined,
            fullBox: { left: 0, top: 0, right: 20, bottom: 20 },
            clippedBox: { left: 0, top: 0, right: 20, bottom: 20 },
            inkBox: { left: 0, top: 0, right: 20, bottom: 20 },
            viewBoxWidth: 20,
            viewBoxHeight: 20,
            minimumSize: { px: 25, axis: 'width' },
            clearSpace: undefined
          },
          {
            ...wordmark,
            markId: 'v-iou',
            elementId: 'svg.v-iou-2',
            enter: 12,
            exit: 13,
            lockupGroupId: undefined,
            fullBox: { left: 0, top: 10, right: 20, bottom: 30 },
            clippedBox: { left: 0, top: 10, right: 20, bottom: 30 },
            inkBox: { left: 0, top: 10, right: 20, bottom: 30 },
            viewBoxWidth: 20,
            viewBoxHeight: 20,
            minimumSize: { px: 25, axis: 'width' },
            clearSpace: undefined
          }
        ]
      })
    );
    assert.equal(verticalIouRes.errors.length, 2);
  });

  it('emits prose-measure, gestalt-proximity, visual-scale-contrast, and brand-accent-coverage advisories', () => {
    const longProse = `   ${'word '.repeat(24)}   `; // trimmed length === 120, plus 191 chars/2 lines => 95.5
    const long191 = 'a'.repeat(191);
    const shortLineProse = 'b'.repeat(120); // 120 / 6 lines = 20 (< 22)
    const ok22 = 'c'.repeat(132); // 132 / 6 = 22 (exact boundary)
    const ok95 = 'd'.repeat(190); // 190 / 2 = 95 (exact boundary)

    const passA = makePng(100, 100, [255, 255, 255, 255]);
    paintRect(passA, { left: 0, top: 0, right: 30, bottom: 100 }, [37, 99, 235]); // 30% chromatic (outside mask)
    paintRect(passA, { left: 40, top: 0, right: 70, bottom: 100 }, [239, 68, 68]); // masked out [40, 70)

    const runs = [
      makeTextRun({
        id: 'p.wide',
        enter: 1,
        exit: 2,
        text: long191,
        fontSize: 13,
        lineRects: [
          { left: 10, top: 12.5, right: 600, bottom: 30 },
          { left: 0, top: 1, right: 0, bottom: 15 },
          { left: 10, top: 0, right: 600, bottom: 14 },
          { left: 605, top: 1, right: 700, bottom: 14.5 }
        ]
      }),
      makeTextRun({
        id: 'p.single-line',
        enter: 1,
        exit: 2,
        text: long191,
        fontSize: 13,
        lineRects: [
          { left: 10, top: 0, right: 600, bottom: 14 },
          { left: 10, top: 1, right: 600, bottom: 18 },
          { left: 10, top: 15, right: 600, bottom: 30 }
        ]
      }),
      makeTextRun({
        id: 'p.disabled-long',
        disabled: true,
        enter: 1,
        exit: 2,
        text: long191,
        fontSize: 16,
        lineRects: [
          { left: 10, top: 0, right: 600, bottom: 14 },
          { left: 10, top: 16, right: 600, bottom: 30 }
        ]
      }),
      makeTextRun({
        id: 'p.excluded-long',
        proseExcluded: true,
        enter: 1,
        exit: 2,
        text: long191,
        fontSize: 16,
        lineRects: [
          { left: 10, top: 0, right: 600, bottom: 14 },
          { left: 10, top: 16, right: 600, bottom: 30 }
        ]
      }),
      makeTextRun({
        id: 'p.narrow',
        enter: 3,
        exit: 4,
        text: shortLineProse,
        fontSize: 13,
        lineRects: Array.from({ length: 6 }, (_, k) => ({ left: 10, top: k * 18, right: 90, bottom: k * 18 + 14 }))
      }),
      makeTextRun({
        id: 'p.ok-bounds',
        enter: 5,
        exit: 6,
        text: `${ok95}`,
        fontSize: 13,
        lineRects: [
          { left: 10, top: 0, right: 200, bottom: 14 },
          { left: 10, top: 16, right: 200, bottom: 30 }
        ]
      }),
      makeTextRun({
        id: 'p.ok-22',
        enter: 7,
        exit: 8,
        text: ok22,
        fontSize: 13,
        lineRects: Array.from({ length: 6 }, (_, k) => ({ left: 10, top: k * 18, right: 90, bottom: k * 18 + 14 }))
      }),
      makeTextRun({
        id: 'p.small-font',
        enter: 9,
        exit: 10,
        text: long191,
        fontSize: 12.9,
        lineRects: [
          { left: 10, top: 0, right: 600, bottom: 14 },
          { left: 10, top: 16, right: 600, bottom: 30 }
        ]
      }),
      makeTextRun({
        id: 'p.under-120',
        enter: 11,
        exit: 12,
        text: `  ${'e'.repeat(119)}  `,
        fontSize: 16,
        lineRects: Array.from({ length: 6 }, (_, k) => ({ left: 10, top: k * 18, right: 90, bottom: k * 18 + 14 }))
      }),
      ...Array.from({ length: 4 }, (_, k) =>
        makeTextRun({
          id: `p.extra-${k}`,
          enter: 20 + k * 2,
          exit: 21 + k * 2,
          text: k === 0 ? longProse : 'Regular sentence run.',
          fontSize: 16,
          fontWeight: k === 0 ? 500 : 400
        })
      ),
      makeTextRun({ id: 'p.ws', enter: 30, exit: 31, text: '   ', fontSize: 48, fontWeight: 900 }),
      makeTextRun({ id: 'p.disabled-big', enter: 31, exit: 31, disabled: true, text: 'Big disabled', fontSize: 96, fontWeight: 900 }),
      makeTextRun({ id: 'p.aria', enter: 32, exit: 33, ariaHidden: true, text: 'Watermark', fontSize: 96, fontWeight: 900 })
    ];

    const res = evaluateRenderedAudit(
      baseSnapshot({
        visibleSectionCount: 2,
        textRuns: runs,
        orphanedHeadings: [
          { id: 'h2.sec', gapAbove: 4, gapBelow: 24 },
          { id: 'h2.ok', gapAbove: 10, gapBelow: 12 }
        ],
        borderlessStacks: [
          { id: 'div.group', innerGap: 20, outerGap: 8 },
          { id: 'div.ok', innerGap: 12, outerGap: 10 }
        ],
        accentMaskBoxes: [
          { left: 40, top: 0, right: 70, bottom: 100 },
          { left: 80, top: 0, right: 90, bottom: 100 }
        ],
        accentColorTokens: ['#888888', '#2563eb']
      }),
      { passA }
    );
    assert.deepEqual(
      res.advisories.map(a => [a.rule, a.target]),
      [
        ['prose-measure', 'p.wide'],
        ['prose-measure', 'p.narrow'],
        ['gestalt-proximity', 'h2.sec'],
        ['gestalt-proximity', 'div.group'],
        ['visual-scale-contrast', 'demo/screen/home'],
        ['brand-accent-coverage', 'demo/screen/home']
      ]
    );
    assert.match(res.advisories[0].message, /95\.5 chars\/line across 2 lines/);
    assert.match(res.advisories[2].message, /gap below \(24\.0px\) than above \(4\.0px\)/);
    assert.match(res.advisories[3].message, /inner gap \(20\.0px\) than outer gap \(8\.0px\)/);
    assert.match(res.advisories[4].message, /flat \(max 16px\/500 vs modal 13px\/400\)/);
    assert.match(res.advisories[5].message, /50\.0% \(> 28%\)/);

    // Boundary checks: component kind, <2 sections, <10 runs, exactly 120 vs 119 trimmed chars, modal char tie, >=1.25 scale, >=200 weight, <=28% accent
    const exact120TrimRuns = Array.from({ length: 10 }, (_, idx) =>
      makeTextRun({
        id: `t120-${idx}`,
        enter: idx * 2 + 1,
        exit: idx * 2 + 2,
        text: '  123456789012  ',
        fontSize: 16,
        fontWeight: 400
      })
    );
    assert.deepEqual(
      evaluateRenderedAudit(baseSnapshot({ visibleSectionCount: 2, textRuns: exact120TrimRuns })).advisories.map(a => a.rule),
      ['visual-scale-contrast']
    );
    const trimmed119Runs = exact120TrimRuns.map((r, idx) => (idx === 9 ? { ...r, text: '  12345678901  ' } : r));
    assert.equal(evaluateRenderedAudit(baseSnapshot({ visibleSectionCount: 2, textRuns: trimmed119Runs })).advisories.length, 0);

    // Tied char-count buckets keep first (20px) as modal rather than overwriting with 16px
    const tiedScaleRuns = Array.from({ length: 12 }, (_, idx) =>
      makeTextRun({
        id: `tie-${idx}`,
        enter: idx * 2 + 1,
        exit: idx * 2 + 2,
        text: '1234567890',
        fontSize: idx < 6 ? 20 : 16,
        fontWeight: 400
      })
    );
    assert.deepEqual(
      evaluateRenderedAudit(baseSnapshot({ visibleSectionCount: 2, textRuns: tiedScaleRuns })).advisories.map(a => a.rule),
      ['visual-scale-contrast']
    );

    const exactPassPng = makePng(100, 100, [255, 255, 255, 255]);
    paintRect(exactPassPng, { left: 0, top: 0, right: 28, bottom: 100 }, [37, 99, 235]);
    const scaleOkRuns = Array.from({ length: 10 }, (_, idx) =>
      makeTextRun({
        id: `s-${idx}`,
        enter: idx * 2 + 1,
        exit: idx * 2 + 2,
        text: '123456789012',
        fontSize: idx === 0 ? 20 : 16,
        fontWeight: 400
      })
    );
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          visibleSectionCount: 2,
          textRuns: scaleOkRuns,
          accentColorTokens: ['#2563eb']
        }),
        { passA: exactPassPng }
      ).advisories.length,
      0
    );

    const weightOkRuns = scaleOkRuns.map((r, idx) => (idx === 0 ? { ...r, fontSize: 16, fontWeight: 600 } : r));
    assert.equal(evaluateRenderedAudit(baseSnapshot({ visibleSectionCount: 2, textRuns: weightOkRuns })).advisories.length, 0);
    assert.equal(evaluateRenderedAudit(baseSnapshot({ visibleSectionCount: 1, textRuns: runs })).advisories.length, 2);
    assert.equal(evaluateRenderedAudit(baseSnapshot({ targetKind: 'component', visibleSectionCount: 2, textRuns: runs })).advisories.length, 2);
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          visibleSectionCount: 2,
          textRuns: [...scaleOkRuns.slice(0, 9).map(r => ({ ...r, text: '12345678901234', fontSize: 16 })), makeTextRun({ id: 'ws-only', text: '   ', fontSize: 16 })]
        })
      ).advisories.length,
      0
    );

    // Invalid accent color token + undefined passA + undefined tokens
    assert.equal(evaluateRenderedAudit(baseSnapshot({ accentColorTokens: ['not-a-color', '#2563eb'] }), { passA: exactPassPng }).advisories.length, 0);

    // Vertical mask edges (y >= m.top and y < m.bottom) + missing passA / undefined tokens
    const vMaskPng = makePng(20, 10, [255, 255, 255, 255]);
    paintRect(vMaskPng, { left: 0, top: 4, right: 20, bottom: 8 }, [37, 99, 235]);
    paintRect(vMaskPng, { left: 0, top: 8, right: 18, bottom: 9 }, [37, 99, 235]);
    assert.deepEqual(
      evaluateRenderedAudit(
        baseSnapshot({
          accentMaskBoxes: [{ left: 0, top: 4, right: 20, bottom: 8 }],
          accentColorTokens: ['oklch(0.6 0.08 240)']
        }),
        { passA: vMaskPng }
      ).advisories.map(a => a.rule),
      ['brand-accent-coverage']
    );
    const vMaskBelowPass = makePng(20, 10, [255, 255, 255, 255]);
    paintRect(vMaskBelowPass, { left: 0, top: 8, right: 8, bottom: 9 }, [37, 99, 235]);
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          accentMaskBoxes: [{ left: 0, top: 4, right: 20, bottom: 8 }],
          accentColorTokens: ['oklch(0.6 0.08 240)']
        }),
        { passA: vMaskBelowPass }
      ).advisories.length,
      0
    );
    assert.equal(evaluateRenderedAudit(baseSnapshot({ accentColorTokens: ['#2563eb'] })).advisories.length, 0);
    assert.equal(evaluateRenderedAudit(baseSnapshot({}), { passA }).advisories.length, 0);

    // Monochrome or empty mask yields 0 accent advisories
    assert.equal(
      evaluateRenderedAudit(
        baseSnapshot({
          accentMaskBoxes: [{ left: 0, top: 0, right: 100, bottom: 100 }],
          accentColorTokens: ['#2563eb']
        }),
        { passA }
      ).advisories.length,
      0
    );
    const mono = evaluateRenderedAudit(
      baseSnapshot({
        accentColorTokens: ['#fafafa', '#18181b']
      }),
      { passA }
    );
    assert.equal(mono.advisories.length, 0);

    // Modal char count ignores leading/trailing whitespace so trimmed body wins over padded 20px run
    const trimModalRuns = [
      makeTextRun({ id: 'padded-20', enter: 1, exit: 2, text: `   ${'a'.repeat(60)}   `, fontSize: 20, fontWeight: 400 }),
      ...Array.from({ length: 9 }, (_, idx) =>
        makeTextRun({ id: `body-16-${idx}`, enter: idx * 2 + 3, exit: idx * 2 + 4, text: '1234567', fontSize: 16, fontWeight: 400 })
      )
    ];
    assert.equal(evaluateRenderedAudit(baseSnapshot({ visibleSectionCount: 2, textRuns: trimModalRuns })).advisories.length, 0);
  });
});
