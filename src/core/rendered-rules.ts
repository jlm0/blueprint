import { converter } from 'culori';
import { compositeRgb, parseColorToOklch } from './color';
import { contrastRatio } from './contrast-lint';
import type { DecodedPng } from './png-decode';

const toOklch = converter('oklch');

export const RENDERED_ERROR_RULE_IDS = [
  'rendered-contrast',
  'rendered-overflow',
  'rendered-clipping',
  'rendered-overlap',
  'rendered-safe-area',
  'rendered-touch-target',
  'rendered-font-load',
  'rendered-font-fallback',
  'rendered-untyped-text',
  'rendered-brand-min-size'
] as const;

export type RenderedErrorRuleId = (typeof RENDERED_ERROR_RULE_IDS)[number];

export const RENDERED_ADVISORY_RULE_IDS = [
  'mobile-touch-target-ergonomic',
  'prose-measure',
  'gestalt-proximity',
  'visual-scale-contrast',
  'brand-clear-space',
  'brand-accent-coverage'
] as const;

export type RenderedAdvisoryRuleId = (typeof RENDERED_ADVISORY_RULE_IDS)[number];

export interface RenderedBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface RenderedPlatformFont {
  familyName: string;
  isCustomFont: boolean;
  glyphCount: number;
}

export interface RenderedTextRun {
  id: string;
  enter: number;
  exit: number;
  text: string;
  lineRects: RenderedBox[];
  box: RenderedBox;
  fontSize: number;
  fontWeight: number;
  fontFamilies: string[];
  color: [number, number, number];
  colorAlpha: number;
  effectiveOpacity: number;
  backgroundClipText: boolean;
  opaqueBgColor?: [number, number, number];
  disabled: boolean;
  loadingDimmed: boolean;
  srOnly: boolean;
  ariaHidden: boolean;
  isInputFakeText: boolean;
  inChromeOverlay: boolean;
  chromeBarGroup?: string;
  platformFonts?: RenderedPlatformFont[];
  proseExcluded: boolean;
}

export interface RenderedLeafRect {
  id: string;
  box: RenderedBox;
  decorative: boolean;
  exemptHorizontalScroll: boolean;
  exemptPeekingStrip: boolean;
}

export interface RenderedClipCandidate {
  id: string;
  clipBox: RenderedBox;
  lineRects: RenderedBox[];
  overflowHiddenX: boolean;
  overflowHiddenY: boolean;
  hasEllipsis: boolean;
  hasLineClamp: boolean;
  srOnly: boolean;
}

export interface RenderedInteractiveTarget {
  id: string;
  enter: number;
  exit: number;
  box: RenderedBox;
  disabled: boolean;
  inlineInProse: boolean;
  inChromeOverlay: boolean;
  chromeBarGroup?: string;
}

export interface RenderedFontFace {
  family: string;
  status: 'loaded' | 'loading' | 'unloaded' | 'error';
}

export interface RenderedFontAssetFailure {
  family: string;
  assetRef: string;
  reason: string;
}

export interface RenderedBrandFontDecl {
  family: string;
  source: 'asset' | 'system';
  assets: readonly string[];
}

export interface RenderedBrandMark {
  markId: string;
  elementId: string;
  enter: number;
  exit: number;
  fullBox: RenderedBox;
  clippedBox: RenderedBox;
  inkBox: RenderedBox;
  viewBoxWidth: number;
  viewBoxHeight: number;
  occluded: boolean;
  decorativeCroppedBg: boolean;
  lockupGroupId?: string;
  minimumSize?: { px: number; axis: 'width' | 'height' };
  clearSpace?: { ratio: number; basis: 'width' | 'height' };
}

export interface RenderedPaintedBox {
  id: string;
  enter: number;
  exit: number;
  box: RenderedBox;
}

export interface RenderedOrphanHeading {
  id: string;
  gapAbove: number;
  gapBelow: number;
}

export interface RenderedBorderlessStack {
  id: string;
  innerGap: number;
  outerGap: number;
}

export interface RenderedAuditSnapshot {
  targetKind: 'screen' | 'component' | 'primitive';
  boundaryId: string;
  presetType: 'mobile' | 'desktop';
  viewport: { width: number; height: number };
  safeArea: { top: number; right: number; bottom: number; left: number };
  textRuns: RenderedTextRun[];
  foregroundLeafRects: RenderedLeafRect[];
  clipCandidates: RenderedClipCandidate[];
  interactiveTargets: RenderedInteractiveTarget[];
  fontFaces: RenderedFontFace[];
  failedFontAssets?: RenderedFontAssetFailure[];
  brandFonts?: RenderedBrandFontDecl[];
  hasDeclaredSerifBrandFont?: boolean;
  brandMarks: RenderedBrandMark[];
  paintedBoxes: RenderedPaintedBox[];
  orphanedHeadings: RenderedOrphanHeading[];
  borderlessStacks: RenderedBorderlessStack[];
  visibleSectionCount: number;
  accentMaskBoxes: RenderedBox[];
  accentColorTokens?: string[];
}

export interface EvaluateRenderedAuditOptions {
  passA?: DecodedPng;
  passB?: DecodedPng;
}

export interface RenderedIssue {
  ruleId: RenderedErrorRuleId;
  boundary: string;
  target: string;
  message: string;
}

export interface RenderedAdvisory {
  rule: RenderedAdvisoryRuleId;
  boundary: string;
  target: string;
  message: string;
}

export interface RenderedAuditEvaluation {
  errors: RenderedIssue[];
  advisories: RenderedAdvisory[];
}

const CONTRAST_NORMAL_MIN = 4.5;
const CONTRAST_LARGE_MIN = 3.0;
const OVERFLOW_TOLERANCE_PX = 2;
const CLIPPING_TOLERANCE_PX = 2;
const OVERLAP_TOLERANCE_PX = 2;
const SAFE_AREA_TOLERANCE_PX = 0.5;
const WCAG_MIN_TARGET_PX = 24;
const WCAG_TARGET_RADIUS_PX = 12;
const ERGONOMIC_TARGET_PX = 44;
const BRAND_MIN_SIZE_TOLERANCE_PX = 0.5;
const BRAND_ASPECT_DRIFT_MAX = 0.05;
const BLOOM_IOU_THRESHOLD = 0.7;
const MAX_CONTRAST_SAMPLES = 64;
const ACCENT_CHROMA_MIN = 0.08;
const ACCENT_COVERAGE_ADVISORY_MAX = 0.28;

function boxWidth(box: RenderedBox): number {
  return Math.max(0, box.right - box.left);
}

function boxHeight(box: RenderedBox): number {
  return Math.max(0, box.bottom - box.top);
}

function isNonEmptyBox(box: RenderedBox): boolean {
  return box.right > box.left && box.bottom > box.top;
}

function boxIoU(a: RenderedBox, b: RenderedBox): number {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const inter = ox * oy;
  return inter / (boxWidth(a) * boxHeight(a) + boxWidth(b) * boxHeight(b) - inter);
}

function isAncestorOrSame(aEnter: number, aExit: number, bEnter: number, bExit: number): boolean {
  return (aEnter <= bEnter && bExit <= aExit) || (bEnter <= aEnter && aExit <= bExit);
}

function isContrastExempt(run: RenderedTextRun): boolean {
  if (run.disabled || run.loadingDimmed || run.srOnly) return true;
  if (run.ariaHidden && !run.isInputFakeText) return true;
  if (run.effectiveOpacity <= 0) return true;
  if (!run.backgroundClipText && run.colorAlpha <= 0) return true;
  return false;
}

export function isLargeText(fontSize: number, fontWeight: number): boolean {
  return fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
}

export function sampleTextLinePoints(lineRects: readonly RenderedBox[], width: number, height: number): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  for (const rect of lineRects) {
    const x0 = Math.max(0, Math.ceil(rect.left));
    const x1 = Math.min(width - 1, Math.floor(rect.right - 0.01));
    const h = rect.bottom - rect.top;
    let y0: number;
    let y1: number;
    if (h > 2) {
      y0 = Math.max(0, Math.ceil(rect.top + 1));
      y1 = Math.min(height - 1, Math.floor(rect.bottom - 1));
    } else {
      const ym = Math.min(height - 1, Math.max(0, Math.round((rect.top + rect.bottom) / 2)));
      y0 = ym;
      y1 = ym;
    }
    for (let y = y0; y <= y1; y += 2) {
      for (let x = x0; x <= x1; x += 2) {
        points.push([x, y]);
      }
    }
  }
  const count = Math.min(points.length, MAX_CONTRAST_SAMPLES);
  const step = Math.max(1, points.length / MAX_CONTRAST_SAMPLES);
  return Array.from({ length: count }, (_, i) => points[Math.floor(i * step)]);
}

export function percentile10(sortedAscending: readonly number[]): number {
  if (sortedAscending.length === 0) return 0;
  return sortedAscending[Math.floor((sortedAscending.length - 1) * 0.1)];
}

function rgbAt(png: DecodedPng, x: number, y: number): [number, number, number] {
  const idx = (y * png.width + x) * 4;
  return [png.rgba[idx], png.rgba[idx + 1], png.rgba[idx + 2]];
}

type ContrastMeasurement =
  | { kind: 'negligible' }
  | { kind?: 'clip' | 'fast'; ratio: number };

function measureRunContrast(
  run: RenderedTextRun,
  passA: DecodedPng | undefined,
  passB: DecodedPng | undefined
): ContrastMeasurement | undefined {
  if (run.backgroundClipText) {
    if (!passA || !passB) return undefined;
    const points = sampleTextLinePoints(run.lineRects, Math.min(passA.width, passB.width), Math.min(passA.height, passB.height));
    if (points.length === 0) return undefined;
    const deltas = points.map(([x, y]) => {
      const a = rgbAt(passA, x, y);
      const b = rgbAt(passB, x, y);
      const delta = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      return { a, b, delta };
    });
    const maxDelta = Math.max(...deltas.map(d => d.delta));
    if (maxDelta <= 8) return { kind: 'negligible' };
    const coreThreshold = Math.max(12, maxDelta * 0.5);
    const coreRatios = deltas
      .filter(d => d.delta >= coreThreshold)
      .map(d => contrastRatio(d.a, d.b))
      .sort((a, b) => a - b);
    return { kind: 'clip', ratio: percentile10(coreRatios) };
  }

  if (run.opaqueBgColor && !passB) {
    const effectiveFg = compositeRgb(run.color, run.colorAlpha * run.effectiveOpacity, run.opaqueBgColor);
    return { kind: 'fast', ratio: contrastRatio(effectiveFg, run.opaqueBgColor) };
  }

  if (!passB) return undefined;
  const points = sampleTextLinePoints(run.lineRects, passB.width, passB.height);
  if (points.length === 0) return undefined;
  const alpha = run.colorAlpha * run.effectiveOpacity;
  const ratios = points.map(([x, y]) => {
    const bg = rgbAt(passB, x, y);
    const fg = compositeRgb(run.color, alpha, bg);
    return contrastRatio(fg, bg);
  }).sort((a, b) => a - b);
  return { ratio: percentile10(ratios) };
}

function evaluateContrast(
  snapshot: RenderedAuditSnapshot,
  options: EvaluateRenderedAuditOptions
): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  const { passA, passB } = options;
  for (const run of snapshot.textRuns) {
    if (isContrastExempt(run)) continue;
    const large = isLargeText(run.fontSize, run.fontWeight);
    const minRatio = large ? CONTRAST_LARGE_MIN : CONTRAST_NORMAL_MIN;
    const measured = measureRunContrast(run, passA, passB);
    if (!measured) continue;

    if (measured.kind === 'negligible') {
      issues.push({
        ruleId: 'rendered-contrast',
        boundary: snapshot.boundaryId,
        target: run.id,
        message: `${run.id} uses background-clip: text with negligible contrast against its backdrop. Fix: increase the contrast between the clipped text gradient stops and the background behind ${run.id} to at least ${minRatio}:1.`
      });
      continue;
    }
    if (measured.ratio >= minRatio) continue;

    if (measured.kind === 'clip') {
      issues.push({
        ruleId: 'rendered-contrast',
        boundary: snapshot.boundaryId,
        target: run.id,
        message: `${run.id} background-clip text P10 contrast is ${measured.ratio.toFixed(2)}:1, below ${minRatio}:1. Fix: brighten or darken the gradient stops on ${run.id} or add a scrim behind it until contrast reaches ${minRatio}:1.`
      });
    } else if (measured.kind === 'fast') {
      issues.push({
        ruleId: 'rendered-contrast',
        boundary: snapshot.boundaryId,
        target: run.id,
        message: `${run.id} contrast is ${measured.ratio.toFixed(2)}:1, below WCAG AA ${minRatio}:1. Fix: adjust the text color or surface token of ${run.id} so contrast reaches at least ${minRatio}:1.`
      });
    } else {
      issues.push({
        ruleId: 'rendered-contrast',
        boundary: snapshot.boundaryId,
        target: run.id,
        message: `${run.id} sampled P10 contrast is ${measured.ratio.toFixed(2)}:1, below WCAG AA ${minRatio}:1. Fix: increase contrast between ${run.id} text and its underlying backdrop or scrim to at least ${minRatio}:1.`
      });
    }
  }
  return issues;
}

function evaluateOverflow(snapshot: RenderedAuditSnapshot): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  const viewportWidth = snapshot.viewport.width;
  for (const leaf of snapshot.foregroundLeafRects) {
    if (leaf.decorative || leaf.exemptHorizontalScroll || leaf.exemptPeekingStrip) continue;
    if (!isNonEmptyBox(leaf.box)) continue;
    if (leaf.box.left < -OVERFLOW_TOLERANCE_PX || leaf.box.right > viewportWidth + OVERFLOW_TOLERANCE_PX) {
      issues.push({
        ruleId: 'rendered-overflow',
        boundary: snapshot.boundaryId,
        target: leaf.id,
        message: `${leaf.id} overflows the ${viewportWidth}px viewport horizontally (${Math.round(leaf.box.left)}..${Math.round(leaf.box.right)}px). Fix: constrain ${leaf.id} with min-width: 0, flex-wrap, or responsive width tokens so it stays within [0, ${viewportWidth}px].`
      });
    }
  }
  return issues;
}

function evaluateClipping(snapshot: RenderedAuditSnapshot): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  for (const candidate of snapshot.clipCandidates) {
    if (candidate.srOnly || candidate.hasEllipsis || candidate.hasLineClamp) continue;
    if (!isNonEmptyBox(candidate.clipBox)) continue;

    let clipped = false;
    for (const line of candidate.lineRects) {
      if (!isNonEmptyBox(line)) continue;
      if (
        candidate.overflowHiddenX &&
        (line.right > candidate.clipBox.right + CLIPPING_TOLERANCE_PX ||
          line.left < candidate.clipBox.left - CLIPPING_TOLERANCE_PX)
      ) {
        clipped = true;
        break;
      }
      if (
        candidate.overflowHiddenY &&
        line.top < candidate.clipBox.bottom - CLIPPING_TOLERANCE_PX &&
        line.bottom > candidate.clipBox.bottom + CLIPPING_TOLERANCE_PX
      ) {
        clipped = true;
        break;
      }
    }

    if (clipped) {
      issues.push({
        ruleId: 'rendered-clipping',
        boundary: snapshot.boundaryId,
        target: candidate.id,
        message: `${candidate.id} clips visible text inside an overflow: hidden/clip box without ellipsis or line-clamp. Fix: allow ${candidate.id} to wrap or grow, or apply text-overflow: ellipsis on single-line labels.`
      });
    }
  }
  return issues;
}

function sameFlowCanCollide(
  a: { enter: number; exit: number; inChromeOverlay: boolean; chromeBarGroup?: string },
  b: { enter: number; exit: number; inChromeOverlay: boolean; chromeBarGroup?: string }
): boolean {
  if (isAncestorOrSame(a.enter, a.exit, b.enter, b.exit)) return false;
  if (a.inChromeOverlay || b.inChromeOverlay) {
    return Boolean(a.chromeBarGroup && a.chromeBarGroup === b.chromeBarGroup);
  }
  return true;
}

function boxesOverlapByMoreThan(a: RenderedBox, b: RenderedBox, minPx: number): boolean {
  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return ox > minPx && oy > minPx;
}

function textRunsOverlap(a: RenderedTextRun, b: RenderedTextRun): boolean {
  if (!boxesOverlapByMoreThan(a.box, b.box, OVERLAP_TOLERANCE_PX)) return false;
  const minOy = Math.max(OVERLAP_TOLERANCE_PX, 0.16 * Math.max(a.fontSize, b.fontSize));
  return a.lineRects.some(la =>
    b.lineRects.some(lb => {
      const ox = Math.min(la.right, lb.right) - Math.max(la.left, lb.left);
      const oy = Math.min(la.bottom, lb.bottom) - Math.max(la.top, lb.top);
      return ox > OVERLAP_TOLERANCE_PX && oy > minOy;
    })
  );
}

function evaluateOverlap(snapshot: RenderedAuditSnapshot): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  const visibleTextRuns = snapshot.textRuns.filter(run => !isContrastExempt(run));
  for (const [i, a] of visibleTextRuns.entries()) {
    for (const b of visibleTextRuns.slice(i + 1)) {
      if (!sameFlowCanCollide(a, b)) continue;
      if (textRunsOverlap(a, b)) {
        issues.push({
          ruleId: 'rendered-overlap',
          boundary: snapshot.boundaryId,
          target: `${a.id} <> ${b.id}`,
          message: `Text runs ${a.id} and ${b.id} overlap in the same flow. Fix: add spacing, wrapping, or grid/flex tracks between ${a.id} and ${b.id} so their text boxes do not collide.`
        });
      }
    }
  }

  const activeTargets = snapshot.interactiveTargets.filter(target => !target.disabled && isNonEmptyBox(target.box));
  for (const [i, a] of activeTargets.entries()) {
    for (const b of activeTargets.slice(i + 1)) {
      if (!sameFlowCanCollide(a, b)) continue;
      if (boxesOverlapByMoreThan(a.box, b.box, OVERLAP_TOLERANCE_PX)) {
        issues.push({
          ruleId: 'rendered-overlap',
          boundary: snapshot.boundaryId,
          target: `${a.id} <> ${b.id}`,
          message: `Interactive targets ${a.id} and ${b.id} overlap in the same flow. Fix: separate ${a.id} and ${b.id} with layout gap or margin so they do not overlap.`
        });
      }
    }
  }
  return issues;
}

function intrudesSafeArea(box: RenderedBox, viewportHeight: number, safeTop: number, safeBottom: number): boolean {
  if (!isNonEmptyBox(box)) return false;
  if (safeTop > 0 && box.bottom > 0 && box.top < safeTop - SAFE_AREA_TOLERANCE_PX) return true;
  if (safeBottom > 0 && box.top < viewportHeight && box.bottom > viewportHeight - safeBottom + SAFE_AREA_TOLERANCE_PX) return true;
  return false;
}

function evaluateSafeArea(snapshot: RenderedAuditSnapshot): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  if (snapshot.presetType !== 'mobile' || snapshot.targetKind !== 'screen') return issues;
  const { top: safeTop, bottom: safeBottom } = snapshot.safeArea;
  const height = snapshot.viewport.height;

  for (const run of snapshot.textRuns) {
    if (isContrastExempt(run)) continue;
    if (run.lineRects.some(line => intrudesSafeArea(line, height, safeTop, safeBottom))) {
      issues.push({
        ruleId: 'rendered-safe-area',
        boundary: snapshot.boundaryId,
        target: run.id,
        message: `${run.id} intrudes into the mobile safe area (top=${safeTop}px, bottom=${safeBottom}px). Fix: pad the containing bar or screen with var(--blueprint-safe-area-top) / var(--blueprint-safe-area-bottom) around ${run.id}.`
      });
    }
  }

  for (const target of snapshot.interactiveTargets) {
    if (target.disabled) continue;
    if (intrudesSafeArea(target.box, height, safeTop, safeBottom)) {
      issues.push({
        ruleId: 'rendered-safe-area',
        boundary: snapshot.boundaryId,
        target: target.id,
        message: `Interactive target ${target.id} intrudes into the mobile safe area (top=${safeTop}px, bottom=${safeBottom}px). Fix: keep ${target.id} inside the safe region using --blueprint-safe-area-top and --blueprint-safe-area-bottom.`
      });
    }
  }
  return issues;
}

function distancePointToBox(cx: number, cy: number, box: RenderedBox): number {
  const dx = Math.max(box.left - cx, 0, cx - box.right);
  const dy = Math.max(box.top - cy, 0, cy - box.bottom);
  return Math.hypot(dx, dy);
}

function eligibleMobileTargets(snapshot: RenderedAuditSnapshot): RenderedInteractiveTarget[] {
  if (snapshot.presetType !== 'mobile') return [];
  return snapshot.interactiveTargets.filter(
    target => !target.disabled && !target.inlineInProse && isNonEmptyBox(target.box)
  );
}

function evaluateTouchTargetBlockers(snapshot: RenderedAuditSnapshot): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  const eligible = eligibleMobileTargets(snapshot);
  for (const [i, target] of eligible.entries()) {
    const width = boxWidth(target.box);
    const height = boxHeight(target.box);
    if (width >= WCAG_MIN_TARGET_PX && height >= WCAG_MIN_TARGET_PX) continue;

    const cx = (target.box.left + target.box.right) / 2;
    const cy = (target.box.top + target.box.bottom) / 2;
    const intersectsNeighbor = eligible.some((other, j) => {
      if (i === j) return false;
      if (distancePointToBox(cx, cy, other.box) < WCAG_TARGET_RADIUS_PX) return true;
      const ox = (other.box.left + other.box.right) / 2;
      const oy = (other.box.top + other.box.bottom) / 2;
      return Math.hypot(cx - ox, cy - oy) < WCAG_MIN_TARGET_PX;
    });
    if (intersectsNeighbor) {
      issues.push({
        ruleId: 'rendered-touch-target',
        boundary: snapshot.boundaryId,
        target: target.id,
        message: `Mobile target ${target.id} is ${Math.round(width)}x${Math.round(height)}px (< 24x24px) and its 24px spacing circle intersects another target. Fix: enlarge ${target.id} to at least 24x24px or increase spacing around it.`
      });
    }
  }
  return issues;
}

function evaluateTouchTargetErgonomics(snapshot: RenderedAuditSnapshot): RenderedAdvisory[] {
  const advisories: RenderedAdvisory[] = [];
  for (const target of eligibleMobileTargets(snapshot)) {
    const width = boxWidth(target.box);
    const height = boxHeight(target.box);
    if (width < ERGONOMIC_TARGET_PX || height < ERGONOMIC_TARGET_PX) {
      advisories.push({
        rule: 'mobile-touch-target-ergonomic',
        boundary: snapshot.boundaryId,
        target: target.id,
        message: `Mobile target ${target.id} is ${Math.round(width)}x${Math.round(height)}px, below the ergonomic 44x44px recommendation.`
      });
    }
  }
  return advisories;
}

const ALPHANUMERIC_PATTERN = /[\p{L}\p{N}]/u;
const TIMES_FONT_PATTERN = /^times(?:\s+new\s+roman)?$/i;

function evaluateFonts(snapshot: RenderedAuditSnapshot): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  for (const face of snapshot.fontFaces) {
    if (face.status === 'error') {
      issues.push({
        ruleId: 'rendered-font-load',
        boundary: snapshot.boundaryId,
        target: face.family,
        message: `FontFace "${face.family}" failed to load (status="error"). Fix: supply a valid font asset file in brand.fonts and prototype.assetRefs for "${face.family}".`
      });
    }
  }

  for (const failure of snapshot.failedFontAssets ?? []) {
    issues.push({
      ruleId: 'rendered-font-load',
      boundary: snapshot.boundaryId,
      target: `${failure.family} (${failure.assetRef})`,
      message: `Brand font "${failure.family}" asset "${failure.assetRef}" failed to decode (${failure.reason}). Fix: replace "${failure.assetRef}" with a valid woff2/woff/ttf font file.`
    });
  }

  const brandFontByFamily = new Map<string, RenderedBrandFontDecl>();
  for (const font of snapshot.brandFonts ?? []) {
    brandFontByFamily.set(font.family.toLowerCase(), font);
  }

  for (const run of snapshot.textRuns) {
    if (isContrastExempt(run)) continue;
    if (!ALPHANUMERIC_PATTERN.test(run.text)) continue;

    const firstDeclared = run.fontFamilies
      .map(family => brandFontByFamily.get(family.toLowerCase()))
      .find(decl => decl !== undefined);

    if (firstDeclared && firstDeclared.source === 'asset' && run.platformFonts) {
      const renderedCustom = run.platformFonts.some(font => font.isCustomFont && font.glyphCount > 0);
      if (!renderedCustom) {
        issues.push({
          ruleId: 'rendered-font-fallback',
          boundary: snapshot.boundaryId,
          target: run.id,
          message: `${run.id} declares asset font "${firstDeclared.family}" but fell back to system fonts. Fix: load "${firstDeclared.family}" via @font-face and declare its font files in prototype.assetRefs.`
        });
      }
    }

    if (!snapshot.hasDeclaredSerifBrandFont && run.platformFonts) {
      const resolvedTimes = run.platformFonts.some(
        font => !font.isCustomFont && font.glyphCount > 0 && TIMES_FONT_PATTERN.test(font.familyName.trim())
      );
      if (resolvedTimes) {
        issues.push({
          ruleId: 'rendered-untyped-text',
          boundary: snapshot.boundaryId,
          target: run.id,
          message: `${run.id} resolved to browser-default Times without a declared serif brand font. Fix: apply a typography token (such as var(--app-type-body)) or --app-font-body to ${run.id}.`
        });
      }
    }
  }
  return issues;
}

function activeBrandMarks(marks: readonly RenderedBrandMark[]): RenderedBrandMark[] {
  const visible = marks.filter(mark => !mark.occluded && !mark.decorativeCroppedBg && isNonEmptyBox(mark.clippedBox));
  return visible.filter(
    (mark, idx) =>
      !visible
        .slice(0, idx)
        .some(existing => existing.markId === mark.markId && boxIoU(existing.fullBox, mark.fullBox) > BLOOM_IOU_THRESHOLD)
  );
}

function evaluateBrandMinSize(snapshot: RenderedAuditSnapshot): RenderedIssue[] {
  const issues: RenderedIssue[] = [];
  for (const mark of activeBrandMarks(snapshot.brandMarks)) {
    if (mark.minimumSize) {
      const measuredPx = mark.minimumSize.axis === 'width' ? boxWidth(mark.clippedBox) : boxHeight(mark.clippedBox);
      if (measuredPx < mark.minimumSize.px - BRAND_MIN_SIZE_TOLERANCE_PX) {
        issues.push({
          ruleId: 'rendered-brand-min-size',
          boundary: snapshot.boundaryId,
          target: mark.elementId,
          message: `Brand mark "${mark.markId}" rendered ${measuredPx.toFixed(1)}px along ${mark.minimumSize.axis}, below minimum ${mark.minimumSize.px}px. Fix: increase the rendered ${mark.minimumSize.axis} of "${mark.markId}" to at least ${mark.minimumSize.px}px.`
        });
      }
    }
    if (mark.viewBoxWidth > 0 && mark.viewBoxHeight > 0 && isNonEmptyBox(mark.fullBox)) {
      const denom = boxHeight(mark.fullBox) * mark.viewBoxWidth;
      const scaledDiff = Math.abs(boxWidth(mark.fullBox) * mark.viewBoxHeight - denom);
      if (scaledDiff > BRAND_ASPECT_DRIFT_MAX * denom) {
        const drift = scaledDiff / denom;
        issues.push({
          ruleId: 'rendered-brand-min-size',
          boundary: snapshot.boundaryId,
          target: mark.elementId,
          message: `Brand mark "${mark.markId}" aspect ratio drifted by ${(drift * 100).toFixed(1)}% (> 5%). Fix: preserve the intrinsic viewBox aspect ratio of "${mark.markId}" with width: auto or matching aspect-ratio.`
        });
      }
    }
  }
  return issues;
}

function evaluateBrandClearSpace(snapshot: RenderedAuditSnapshot): RenderedAdvisory[] {
  const advisories: RenderedAdvisory[] = [];
  const marks = activeBrandMarks(snapshot.brandMarks);
  const lockupGroups = new Map<string, RenderedBrandMark[]>();
  marks.forEach((mark, index) => {
    const key = mark.lockupGroupId ?? `__solo_${index}`;
    const group = lockupGroups.get(key) ?? [];
    group.push(mark);
    lockupGroups.set(key, group);
  });

  for (const group of lockupGroups.values()) {
    const withClearSpace = group.filter(m => m.clearSpace && isNonEmptyBox(m.inkBox));
    const clearPx = Math.max(
      0,
      ...withClearSpace.map(m => {
        const spec = m.clearSpace!;
        const basisPx = spec.basis === 'width' ? boxWidth(m.inkBox) : boxHeight(m.inkBox);
        return spec.ratio * basisPx;
      })
    );
    if (clearPx <= 0) continue;
    const unionInk: RenderedBox = {
      left: Math.min(...withClearSpace.map(m => m.inkBox.left)),
      top: Math.min(...withClearSpace.map(m => m.inkBox.top)),
      right: Math.max(...withClearSpace.map(m => m.inkBox.right)),
      bottom: Math.max(...withClearSpace.map(m => m.inkBox.bottom))
    };
    const exclusionZone: RenderedBox = {
      left: unionInk.left - clearPx,
      top: unionInk.top - clearPx,
      right: unionInk.right + clearPx,
      bottom: unionInk.bottom + clearPx
    };

    const intruding = snapshot.paintedBoxes.find(painted => {
      const companion = group.some(m => isAncestorOrSame(painted.enter, painted.exit, m.enter, m.exit));
      if (companion) return false;
      return boxesOverlapByMoreThan(exclusionZone, painted.box, 1);
    });

    if (intruding) {
      const label = group.map(m => m.markId).join('+');
      advisories.push({
        rule: 'brand-clear-space',
        boundary: snapshot.boundaryId,
        target: label,
        message: `Brand mark "${label}" clear space (${clearPx.toFixed(1)}px) is intruded upon by ${intruding.id}.`
      });
    }
  }
  return advisories;
}

function visualLineCount(lineRects: readonly RenderedBox[]): number {
  const sorted = [...lineRects].filter(isNonEmptyBox).sort((a, b) => a.top - b.top);
  let lines = 0;
  let lastBottom = -Infinity;
  for (const rect of sorted) {
    if (rect.top >= lastBottom - 2) {
      lines += 1;
      lastBottom = rect.bottom;
    } else {
      lastBottom = Math.max(lastBottom, rect.bottom);
    }
  }
  return lines;
}

function evaluateProseMeasure(snapshot: RenderedAuditSnapshot): RenderedAdvisory[] {
  const advisories: RenderedAdvisory[] = [];
  for (const run of snapshot.textRuns) {
    if (isContrastExempt(run) || run.proseExcluded) continue;
    if (run.fontSize < 13) continue;
    const charCount = run.text.trim().length;
    if (charCount < 120) continue;
    const lines = visualLineCount(run.lineRects);
    if (lines < 2) continue;
    const charsPerLine = charCount / lines;
    if (charsPerLine > 95 || charsPerLine < 22) {
      advisories.push({
        rule: 'prose-measure',
        boundary: snapshot.boundaryId,
        target: run.id,
        message: `Prose block ${run.id} averages ${charsPerLine.toFixed(1)} chars/line across ${lines} lines (target 22-95).`
      });
    }
  }
  return advisories;
}

function evaluateGestaltProximity(snapshot: RenderedAuditSnapshot): RenderedAdvisory[] {
  const advisories: RenderedAdvisory[] = [];
  for (const orphan of snapshot.orphanedHeadings) {
    if (orphan.gapBelow > orphan.gapAbove + 2) {
      advisories.push({
        rule: 'gestalt-proximity',
        boundary: snapshot.boundaryId,
        target: orphan.id,
        message: `Heading/label ${orphan.id} has larger gap below (${orphan.gapBelow.toFixed(1)}px) than above (${orphan.gapAbove.toFixed(1)}px).`
      });
    }
  }
  for (const stack of snapshot.borderlessStacks) {
    if (stack.innerGap > stack.outerGap + 2) {
      advisories.push({
        rule: 'gestalt-proximity',
        boundary: snapshot.boundaryId,
        target: stack.id,
        message: `Borderless vertical stack ${stack.id} has larger inner gap (${stack.innerGap.toFixed(1)}px) than outer gap (${stack.outerGap.toFixed(1)}px).`
      });
    }
  }
  return advisories;
}

function evaluateVisualScaleContrast(snapshot: RenderedAuditSnapshot): RenderedAdvisory[] {
  const advisories: RenderedAdvisory[] = [];
  if (snapshot.targetKind !== 'screen') return advisories;
  if (snapshot.visibleSectionCount < 2) return advisories;
  const visibleRuns = snapshot.textRuns.filter(run => !isContrastExempt(run) && !run.ariaHidden && run.text.trim().length > 0);
  if (visibleRuns.length < 10) return advisories;
  const totalChars = visibleRuns.reduce((sum, run) => sum + run.text.trim().length, 0);
  if (totalChars < 120) return advisories;

  let maxSize = 0;
  let maxWeight = 0;
  const pairCounts = new Map<string, { size: number; weight: number; chars: number }>();

  for (const run of visibleRuns) {
    maxSize = Math.max(maxSize, run.fontSize);
    maxWeight = Math.max(maxWeight, run.fontWeight);
    const key = `${run.fontSize}:${run.fontWeight}`;
    const entry = pairCounts.get(key) ?? { size: run.fontSize, weight: run.fontWeight, chars: 0 };
    entry.chars += run.text.trim().length;
    pairCounts.set(key, entry);
  }

  let modal = { size: 0, weight: 0, chars: 0 };
  for (const entry of pairCounts.values()) {
    if (entry.chars > modal.chars) modal = entry;
  }

  if (maxSize / modal.size < 1.25 && maxWeight - modal.weight < 200) {
    advisories.push({
      rule: 'visual-scale-contrast',
      boundary: snapshot.boundaryId,
      target: snapshot.boundaryId,
      message: `Screen typographic scale contrast is flat (max ${maxSize}px/${maxWeight} vs modal ${modal.size}px/${modal.weight}).`
    });
  }
  return advisories;
}

function srgbByteToOklchChroma(r: number, g: number, b: number): number {
  return toOklch({ mode: 'rgb', r: r / 255, g: g / 255, b: b / 255 }).c;
}

function hasChromaticAccentTokens(tokens: readonly string[] | undefined): boolean {
  if (!tokens) return false;
  return tokens.some(value => {
    const oklch = parseColorToOklch(value);
    return oklch !== undefined && oklch.c >= ACCENT_CHROMA_MIN;
  });
}

function evaluateAccentCoverage(
  snapshot: RenderedAuditSnapshot,
  passA: DecodedPng | undefined
): RenderedAdvisory[] {
  const advisories: RenderedAdvisory[] = [];
  if (!passA) return advisories;
  if (!hasChromaticAccentTokens(snapshot.accentColorTokens)) return advisories;

  let sampled = 0;
  let accent = 0;
  const masks = snapshot.accentMaskBoxes;

  for (let y = 0; y < passA.height; y += 2) {
    for (let x = 0; x < passA.width; x += 2) {
      if (masks.some(m => x >= m.left && x < m.right && y >= m.top && y < m.bottom)) {
        continue;
      }
      sampled += 1;
      const idx = (y * passA.width + x) * 4;
      if (srgbByteToOklchChroma(passA.rgba[idx], passA.rgba[idx + 1], passA.rgba[idx + 2]) >= ACCENT_CHROMA_MIN) {
        accent += 1;
      }
    }
  }

  if (accent / sampled > ACCENT_COVERAGE_ADVISORY_MAX) {
    const pct = ((accent / sampled) * 100).toFixed(1);
    advisories.push({
      rule: 'brand-accent-coverage',
      boundary: snapshot.boundaryId,
      target: snapshot.boundaryId,
      message: `Chromatic accent coverage is ${pct}% (> 28%) across non-image pixels.`
    });
  }
  return advisories;
}

/**
 * Pure deterministic evaluator over extracted rendered DOM/geometry/font/brand snapshots
 * and optional decoded sRGB PNG buffers.
 */
export function evaluateRenderedAudit(
  snapshot: RenderedAuditSnapshot,
  options: EvaluateRenderedAuditOptions = {}
): RenderedAuditEvaluation {
  const errors: RenderedIssue[] = [
    ...evaluateContrast(snapshot, options),
    ...evaluateOverflow(snapshot),
    ...evaluateClipping(snapshot),
    ...evaluateOverlap(snapshot),
    ...evaluateSafeArea(snapshot),
    ...evaluateTouchTargetBlockers(snapshot),
    ...evaluateFonts(snapshot),
    ...evaluateBrandMinSize(snapshot)
  ];
  const advisories: RenderedAdvisory[] = [
    ...evaluateTouchTargetErgonomics(snapshot),
    ...evaluateBrandClearSpace(snapshot),
    ...evaluateProseMeasure(snapshot),
    ...evaluateGestaltProximity(snapshot),
    ...evaluateVisualScaleContrast(snapshot),
    ...evaluateAccentCoverage(snapshot, options.passA)
  ];

  return { errors, advisories };
}
