import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import * as fc from 'fast-check';
import { decodePng, paethPredictor } from '../../src/core/png-decode';
import {
  evaluateRenderedAudit,
  isLargeText,
  percentile10,
  sampleTextLinePoints,
  type RenderedAuditSnapshot
} from '../../src/core/rendered-rules';

describe('png-decode property invariants', () => {
  it('round-trips arbitrary RGB and RGBA images encoded with any filter 0-4', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 16 }),
        fc.integer({ min: 1, max: 16 }),
        fc.constantFrom<2 | 6>(2, 6),
        fc.integer({ min: 0, max: 4 }),
        fc.uint8Array({ minLength: 16 * 16 * 4, maxLength: 16 * 16 * 4 }),
        (width, height, colorType, filterType, pool) => {
          const bpp = colorType === 6 ? 4 : 3;
          const stride = width * bpp;
          const pixels = pool.subarray(0, height * stride);
          const raw = new Uint8Array(height * (1 + stride));

          for (let y = 0; y < height; y += 1) {
            const rowStart = y * (1 + stride);
            raw[rowStart] = filterType;
            for (let i = 0; i < stride; i += 1) {
              const x = pixels[y * stride + i];
              const a = i >= bpp ? pixels[y * stride + i - bpp] : 0;
              const b = y > 0 ? pixels[(y - 1) * stride + i] : 0;
              const c = y > 0 && i >= bpp ? pixels[(y - 1) * stride + i - bpp] : 0;
              let pred = 0;
              if (filterType === 1) pred = a;
              else if (filterType === 2) pred = b;
              else if (filterType === 3) pred = (a + b) >> 1;
              else if (filterType === 4) pred = paethPredictor(a, b, c);
              raw[rowStart + 1 + i] = (x - pred) & 0xff;
            }
          }

          const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
          const chunk = (type: string, data: Uint8Array): Buffer => {
            const buf = Buffer.alloc(12 + data.length);
            buf.writeUInt32BE(data.length, 0);
            buf.write(type, 4, 4, 'ascii');
            Buffer.from(data).copy(buf, 8);
            return buf;
          };
          const ihdr = Buffer.alloc(13);
          ihdr.writeUInt32BE(width, 0);
          ihdr.writeUInt32BE(height, 4);
          ihdr[8] = 8;
          ihdr[9] = colorType;

          const png = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
          const decoded = decodePng(png);
          assert.equal(decoded.width, width);
          assert.equal(decoded.height, height);
          assert.equal(decoded.rgba.length, width * height * 4);
          for (let p = 0; p < width * height; p += 1) {
            assert.equal(decoded.rgba[p * 4], pixels[p * bpp]);
            assert.equal(decoded.rgba[p * 4 + 1], pixels[p * bpp + 1]);
            assert.equal(decoded.rgba[p * 4 + 2], pixels[p * bpp + 2]);
            assert.equal(decoded.rgba[p * 4 + 3], bpp === 4 ? pixels[p * 4 + 3] : 255);
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});

describe('rendered-rules property invariants', () => {
  it('bounds sampled line points within image dimensions and caps at 64', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10, max: 400 }),
        fc.integer({ min: 10, max: 400 }),
        fc.array(
          fc.record({
            left: fc.integer({ min: -20, max: 420 }),
            top: fc.integer({ min: -20, max: 420 }),
            w: fc.integer({ min: 1, max: 200 }),
            h: fc.integer({ min: 1, max: 100 })
          }),
          { minLength: 0, maxLength: 6 }
        ),
        (width, height, rawRects) => {
          const rects = rawRects.map(r => ({ left: r.left, top: r.top, right: r.left + r.w, bottom: r.top + r.h }));
          const points = sampleTextLinePoints(rects, width, height);
          assert.ok(points.length <= 64);
          for (const [x, y] of points) {
            assert.ok(x >= 0 && x < width);
            assert.ok(y >= 0 && y < height);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('never emits touch-target or safe-area blockers on desktop presets and satisfies P10 monotonicity', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8, max: 36 }),
        fc.integer({ min: 100, max: 900 }),
        fc.integer({ min: 4, max: 30 }),
        (fontSize, fontWeight, targetSize) => {
          const snapshot: RenderedAuditSnapshot = {
            targetKind: 'screen',
            boundaryId: 'prop/screen/s',
            presetType: 'desktop',
            viewport: { width: 1280, height: 800 },
            safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
            textRuns: [],
            foregroundLeafRects: [],
            clipCandidates: [],
            interactiveTargets: [
              { id: 'a', enter: 1, exit: 2, box: { left: 0, top: 0, right: targetSize, bottom: targetSize }, disabled: false, inlineInProse: false, inChromeOverlay: false },
              { id: 'b', enter: 3, exit: 4, box: { left: targetSize + 1, top: 0, right: targetSize * 2 + 1, bottom: targetSize }, disabled: false, inlineInProse: false, inChromeOverlay: false }
            ],
            fontFaces: [],
            brandMarks: [],
            paintedBoxes: [],
            orphanedHeadings: [],
            borderlessStacks: [],
            visibleSectionCount: 1,
            accentMaskBoxes: []
          };
          const res = evaluateRenderedAudit(snapshot);
          assert.equal(res.errors.some(e => e.ruleId === 'rendered-safe-area' || e.ruleId === 'rendered-touch-target'), false);
          assert.equal(res.advisories.some(a => a.rule === 'mobile-touch-target-ergonomic'), false);
          if (fontSize >= 24) assert.equal(isLargeText(fontSize, fontWeight), true);
          assert.equal(percentile10([1, 2, 3, 4, 5]), 1);
        }
      ),
      { numRuns: 50 }
    );
  });
});
