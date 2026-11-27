import { createHash } from 'node:crypto';
import type { Page } from 'playwright';
import { parseBoundarySelector } from '../core/address';
import { parseColorToOklch } from '../core/color';
import { decodePng, type DecodedPng } from '../core/png-decode';
import { showBoundary } from '../core/query';
import {
  evaluateRenderedAudit,
  type RenderedAdvisory,
  type RenderedAuditSnapshot,
  type RenderedBorderlessStack,
  type RenderedBox,
  type RenderedBrandFontDecl,
  type RenderedBrandMark,
  type RenderedClipCandidate,
  type RenderedFontAssetFailure,
  type RenderedFontFace,
  type RenderedInteractiveTarget,
  type RenderedIssue,
  type RenderedLeafRect,
  type RenderedOrphanHeading,
  type RenderedPaintedBox,
  type RenderedPlatformFont,
  type RenderedTextRun
} from '../core/rendered-rules';
import type {
  BlueprintProjectBundle,
  BrandMark,
  FramePreset,
  LinkedProjectBundle,
  Platform,
  ReusableDefinition
} from '../core/types';
import { compilePrototypeDocument } from '../prototype/compiler';
import { createPrototypeAssetResponseHeaders, PROTOTYPE_ASSET_PATH_PREFIX } from '../prototype/host-policy';
import type { PrototypeServedResponse } from '../prototype/network-guard';
import { compilePrototypeReview, resolvePrototypeReviewSelection } from '../prototype/review';
import { waitForPrototypeCaptureReadiness } from './capture';
import { sharedBrowserPool, type PooledPageHandle, type SharedBrowserPool } from './browser-pool';
import { throwIfAborted, withAbort } from './operation-support';

export interface RenderedAuditTargetReport {
  targetKind: 'screen' | 'component' | 'primitive';
  boundaryId: string;
  localId: string;
  conditionId: string;
  viewport: { width: number; height: number };
  presetType: 'mobile' | 'desktop';
  state: string;
  variant?: string;
  size?: string;
  stressVariant?: 'extreme-copy-prose' | 'extreme-copy-token' | 'empty-slot';
  errors: RenderedIssue[];
  advisories: RenderedAdvisory[];
  stressFindings: RenderedIssue[];
}

export interface RenderedAuditReport {
  ok: boolean;
  projectId: string;
  targetsAudited: number;
  cacheHits: number;
  errors: RenderedIssue[];
  advisories: RenderedAdvisory[];
  stressFindings: RenderedIssue[];
  targets: RenderedAuditTargetReport[];
}

interface AuditTargetPlan {
  targetKind: 'screen' | 'component' | 'primitive';
  boundaryId: string;
  localId: string;
  conditionId: string;
  state: string;
  variant?: string;
  size?: string;
  viewport: { width: number; height: number };
  presetType: 'mobile' | 'desktop';
  safeArea: { top: number; right: number; bottom: number; left: number };
  html: string;
  stressVariant?: 'extreme-copy-prose' | 'extreme-copy-token' | 'empty-slot';
}

interface CachedTargetEvaluation {
  errors: RenderedIssue[];
  advisories: RenderedAdvisory[];
  stressFindings: RenderedIssue[];
}

const MAX_AUDIT_CACHE_ENTRIES = 512;
const auditResultCache = new Map<string, CachedTargetEvaluation>();
const fontProbeCache = new Map<string, string | undefined>();

const EXTREME_PROSE_COPY =
  'Design system verification copy that tests multi-line wrapping, line-height rhythm, and container stability when product copy grows much longer than short specimen defaults across viewports.';
const EXTREME_TOKEN_COPY =
  'unbreakable_identifier_token_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOP';

const REUSABLE_HEIGHT = 800;
const SPECIMEN_BODY_PADDING_TOTAL = 24;

interface ExtractedDomPayload {
  snapshot: Omit<
    RenderedAuditSnapshot,
    | 'targetKind'
    | 'boundaryId'
    | 'presetType'
    | 'viewport'
    | 'safeArea'
    | 'failedFontAssets'
    | 'brandFonts'
    | 'hasDeclaredSerifBrandFont'
    | 'accentColorTokens'
  >;
  fontProbeIds: Array<{ runIndex: number; probeId: string }>;
  needsPassA: boolean;
  needsPassB: boolean;
}

interface MarkMetadataArg {
  id: string;
  minimumSize?: { px: number; axis: 'width' | 'height' };
  clearSpace?: { ratio: number; basis: 'width' | 'height' };
}

interface LinkedAuditAssets {
  bundle: LinkedProjectBundle;
  assetsBySha: Map<string, PrototypeServedResponse>;
  refsByPath: Map<string, string>;
}

function linkAuditAssets(bundle: BlueprintProjectBundle): LinkedAuditAssets {
  const assetsBySha = new Map<string, PrototypeServedResponse>();
  const refsByPath = new Map<string, string>();
  const prototypeAssetContents = Object.fromEntries(
    Object.entries(bundle.prototypeAssetContents).map(([assetRef, asset]) => {
      const body = Buffer.from(asset.base64, 'base64');
      const sha256 = createHash('sha256').update(body).digest('hex');
      if (!assetsBySha.has(sha256)) {
        assetsBySha.set(sha256, {
          headers: createPrototypeAssetResponseHeaders(asset.mediaType),
          body
        });
      }
      refsByPath.set(`${PROTOTYPE_ASSET_PATH_PREFIX}${sha256}`, assetRef);
      return [assetRef, { mediaType: asset.mediaType, sha256 }];
    })
  );
  return {
    bundle: { ...bundle, prototypeAssetContents },
    assetsBySha,
    refsByPath
  };
}

function rewriteBearerAssetUrls(html: string, serverOrigin: string, bearerPrefix: string): string {
  const from = `${serverOrigin}${PROTOTYPE_ASSET_PATH_PREFIX}`;
  const to = `${serverOrigin}${bearerPrefix}${PROTOTYPE_ASSET_PATH_PREFIX}`;
  return html.replaceAll(from, to);
}

function reusableSpecimenWidths(
  platforms: readonly Platform[],
  kind: 'primitive' | 'component',
  defaultMobileWidth: number
): Array<{ id: string; width: number; presetType: 'mobile' | 'desktop' }> {
  const hasMobile = platforms.includes('mobile');
  const hasDesktopOrWeb = platforms.includes('web') || platforms.includes('desktop');
  if (hasMobile && !hasDesktopOrWeb) {
    return [
      { id: 'narrow', width: 280, presetType: 'mobile' },
      { id: 'default', width: defaultMobileWidth, presetType: 'mobile' },
      { id: 'wide', width: 430, presetType: 'mobile' }
    ];
  }
  if (!hasMobile) {
    return [
      { id: 'narrow', width: 360, presetType: 'desktop' },
      { id: 'default', width: 768, presetType: 'desktop' },
      { id: 'wide', width: 840, presetType: 'desktop' }
    ];
  }
  if (kind === 'primitive') {
    return [
      { id: 'narrow', width: 240, presetType: 'desktop' },
      { id: 'default', width: 480, presetType: 'desktop' },
      { id: 'wide', width: 640, presetType: 'desktop' }
    ];
  }
  return [
    { id: 'narrow', width: 320, presetType: 'desktop' },
    { id: 'default', width: 640, presetType: 'desktop' },
    { id: 'wide', width: 960, presetType: 'desktop' }
  ];
}

function buildStressSlotChildren(
  reusable: ReusableDefinition,
  mode: 'extreme-copy-prose' | 'extreme-copy-token' | 'empty-slot'
): string | undefined {
  if (reusable.slots.length === 0) return undefined;
  if (mode === 'empty-slot') {
    const named = reusable.slots.filter(slot => slot.id !== 'default');
    if (named.length === 0) return '';
    return named
      .map((slot, idx) => (idx % 2 === 0 ? `<template slot="${slot.id}"></template>` : `<span slot="${slot.id}"></span>`))
      .join('');
  }
  const textSlots = reusable.slots.filter(slot => slot.accepts.includes('text'));
  if (textSlots.length === 0) return undefined;
  const copy = mode === 'extreme-copy-prose' ? EXTREME_PROSE_COPY : EXTREME_TOKEN_COPY;
  return textSlots
    .map(slot => (slot.id === 'default' ? `<span>${copy}</span>` : `<span slot="${slot.id}">${copy}</span>`))
    .join('');
}

function compileStressSpecimenHtml(
  linked: LinkedProjectBundle,
  kind: 'primitive' | 'component',
  reusable: ReusableDefinition,
  slotChildren: string,
  serverOrigin: string,
  bearerPrefix: string
): string {
  const syntheticScreenId = '__bp_audit_stress_host';
  const syntheticSourcePath = '__bp_audit/stress-host.html';
  const syntheticBundle: LinkedProjectBundle = {
    ...linked,
    screens: {
      ...linked.screens,
      screens: [
        ...linked.screens.screens,
        {
          id: syntheticScreenId,
          name: 'Stress host',
          description: 'Internal stress check host.',
          framePresetId: linked.manifest.framePresets[0]?.id ?? 'desktop-web',
          page: linked.screens.pages[0]?.id ?? 'web',
          styleRefs: [],
          styleEvidence: [],
          notes: [],
          prototypeOnly: true,
          implementationHints: [],
          implementationTargets: [],
          prototype: {
            source: syntheticSourcePath,
            styles: [],
            assetRefs: Object.keys(linked.prototypeAssetContents),
            states: ['default'],
            reviewConditions: [],
            renderedUses: [{ kind, id: reusable.id }]
          },
          sections: []
        }
      ]
    },
    prototypeSourceContents: {
      ...linked.prototypeSourceContents,
      [syntheticSourcePath]: `<div style="padding:12px;box-sizing:border-box;"><blueprint-use kind="${kind}" ref="${reusable.id}">${slotChildren}</blueprint-use></div>`
    }
  };
  const compiled = compilePrototypeDocument({
    bundle: syntheticBundle,
    assetOrigin: serverOrigin,
    target: { kind: 'screen', id: syntheticScreenId },
    state: 'default'
  });
  return rewriteBearerAssetUrls(compiled.html, serverOrigin, bearerPrefix);
}

function buildTargetPlans(
  bundle: BlueprintProjectBundle,
  linked: LinkedProjectBundle,
  serverOrigin: string,
  bearerPrefix: string,
  boundaryFilter?: { kind: string; id: string }
): AuditTargetPlan[] {
  const plans: AuditTargetPlan[] = [];
  const projectId = bundle.manifest.project.id;
  const presetsById = new Map<string, FramePreset>(bundle.manifest.framePresets.map(p => [p.id, p]));
  const defaultMobileWidth =
    bundle.manifest.framePresets.find(preset => preset.type === 'mobile')?.width ?? 393;

  const includeScreens = !boundaryFilter || boundaryFilter.kind === 'screen';
  const includeComponents = !boundaryFilter || boundaryFilter.kind === 'component';
  const includePrimitives = !boundaryFilter || boundaryFilter.kind === 'primitive';

  if (includeScreens) {
    for (const screen of bundle.screens.screens) {
      if (boundaryFilter && screen.id !== boundaryFilter.id) continue;
      if (!screen.prototype) continue;
      for (const condition of screen.prototype.reviewConditions) {
        const selection = resolvePrototypeReviewSelection(bundle, {
          screenId: screen.id,
          viewport: condition.id
        });
        const preset = presetsById.get(selection.framePresetId);
        const compiled = compilePrototypeReview(linked, selection, serverOrigin);
        plans.push({
          targetKind: 'screen',
          boundaryId: `${projectId}/screen/${screen.id}`,
          localId: screen.id,
          conditionId: condition.id,
          state: selection.state,
          viewport: { width: selection.width, height: selection.height },
          presetType: preset?.type ?? 'desktop',
          safeArea: preset?.safeArea ?? { top: 0, right: 0, bottom: 0, left: 0 },
          html: rewriteBearerAssetUrls(compiled.html, serverOrigin, bearerPrefix)
        });
      }
    }
  }

  const reusableGroups: Array<{ kind: 'component' | 'primitive'; items: ReusableDefinition[] }> = [];
  if (includeComponents) reusableGroups.push({ kind: 'component', items: bundle.components.components });
  if (includePrimitives) reusableGroups.push({ kind: 'primitive', items: bundle.primitives.primitives });

  for (const group of reusableGroups) {
    for (const reusable of group.items) {
      if (boundaryFilter && reusable.id !== boundaryFilter.id) continue;
      if (!reusable.prototype) continue;
      const compiled = compilePrototypeDocument({
        bundle: linked,
        assetOrigin: serverOrigin,
        target: { kind: group.kind, id: reusable.id },
        state: reusable.states.default,
        variant: reusable.variants.default,
        size: reusable.sizes.default
      });
      const specimenHtml = rewriteBearerAssetUrls(compiled.html, serverOrigin, bearerPrefix);
      const widths = reusableSpecimenWidths(reusable.platforms, group.kind, defaultMobileWidth);
      for (const w of widths) {
        plans.push({
          targetKind: group.kind,
          boundaryId: `${projectId}/${group.kind}/${reusable.id}`,
          localId: reusable.id,
          conditionId: `width-${w.id}`,
          state: compiled.state,
          variant: reusable.variants.default,
          size: reusable.sizes.default,
          viewport: { width: w.width + SPECIMEN_BODY_PADDING_TOTAL, height: REUSABLE_HEIGHT },
          presetType: w.presetType,
          safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
          html: specimenHtml
        });
      }

      const defaultWidth = widths.find(w => w.id === 'default') ?? widths[0];
      for (const mode of ['extreme-copy-prose', 'extreme-copy-token', 'empty-slot'] as const) {
        const slotChildren = buildStressSlotChildren(reusable, mode);
        if (slotChildren === undefined) continue;
        const stressHtml = compileStressSpecimenHtml(
          linked,
          group.kind,
          reusable,
          slotChildren,
          serverOrigin,
          bearerPrefix
        );
        plans.push({
          targetKind: group.kind,
          boundaryId: `${projectId}/${group.kind}/${reusable.id}`,
          localId: reusable.id,
          conditionId: `stress-${mode}`,
          state: compiled.state,
          variant: reusable.variants.default,
          size: reusable.sizes.default,
          viewport: { width: defaultWidth.width + SPECIMEN_BODY_PADDING_TOTAL, height: REUSABLE_HEIGHT },
          presetType: defaultWidth.presetType,
          safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
          html: stressHtml,
          stressVariant: mode
        });
      }
    }
  }

  return plans;
}

const SERIF_FONT_FAMILY_HINT = /serif|georgia|garamond|palatino|baskerville|caslon|cambria|times|didot|bodoni|charter|bookman/i;

function hasDeclaredSerifFont(bundle: BlueprintProjectBundle): boolean {
  for (const font of bundle.brand?.fonts ?? []) {
    if (SERIF_FONT_FAMILY_HINT.test(font.family)) return true;
  }
  return false;
}

function collectAccentColorTokens(bundle: BlueprintProjectBundle): string[] {
  const tokens: string[] = [];
  for (const group of bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      if (token.type !== 'color') continue;
      const oklch = parseColorToOklch(token.value);
      if (oklch && oklch.c >= 0.08) tokens.push(token.value);
    }
  }
  return tokens;
}

async function probeProjectFontAssets(
  bundle: BlueprintProjectBundle,
  pool: SharedBrowserPool,
  signal?: AbortSignal
): Promise<RenderedFontAssetFailure[]> {
  const assetFonts = (bundle.brand?.fonts ?? []).filter(font => font.source === 'asset');
  if (assetFonts.length === 0) return [];

  const toProbe: Array<{ family: string; assetRef: string; sha256: string; dataUri: string }> = [];
  const failures: RenderedFontAssetFailure[] = [];

  for (const font of assetFonts) {
    for (const assetRef of font.assets) {
      const content = bundle.prototypeAssetContents[assetRef];
      if (!content) continue;
      const sha256 = createHash('sha256').update(content.base64).digest('hex');
      if (fontProbeCache.has(sha256)) {
        const cachedErr = fontProbeCache.get(sha256);
        if (cachedErr) {
          failures.push({ family: font.family, assetRef, reason: cachedErr });
        }
        continue;
      }
      toProbe.push({
        family: font.family,
        assetRef,
        sha256,
        dataUri: `data:${content.mediaType};base64,${content.base64}`
      });
    }
  }

  if (toProbe.length === 0) return failures;

  await pool.withPage(
    { width: 320, height: 120 },
    async handle => {
      await withAbort(handle.page.setContent('<!doctype html><html><body></body></html>', { waitUntil: 'domcontentloaded' }), signal);
      const results = await withAbort(
        handle.page.evaluate(async entries => {
          const out: Array<{ sha256: string; error?: string }> = [];
          for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i];
            try {
              const face = new FontFace(`__bp_probe_${i}`, `url("${entry.dataUri}")`);
              await face.load();
              out.push({ sha256: entry.sha256 });
            } catch (err) {
              out.push({ sha256: entry.sha256, error: err instanceof Error ? err.message : String(err) });
            }
          }
          return out;
        }, toProbe),
        signal
      );

      for (let i = 0; i < results.length; i += 1) {
        const res = results[i];
        const entry = toProbe[i];
        fontProbeCache.set(res.sha256, res.error);
        if (res.error) {
          failures.push({ family: entry.family, assetRef: entry.assetRef, reason: res.error });
        }
      }
    },
    signal
  );

  return failures;
}

/**
 * Playwright serializes this function as text into the browser page, so it avoids
 * named inner `function` declarations or external closures.
 */
function extractDomSnapshotInPage(arg: {
  markMeta: MarkMetadataArg[];
  viewportWidth: number;
  viewportHeight: number;
}): ExtractedDomPayload {
  const root = document.body;
  if (!root) {
    return {
      snapshot: {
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
        accentMaskBoxes: []
      },
      fontProbeIds: [],
      needsPassA: false,
      needsPassB: false
    };
  }

  const markMap = new Map<string, MarkMetadataArg>();
  for (const meta of arg.markMeta) markMap.set(meta.id, meta);

  // Euler tour numbering for O(1) ancestor/descendant checks.
  const intervals = new Map<Element, { enter: number; exit: number }>();
  let tourClock = 0;
  const stack: Array<{ el: Element; done: boolean }> = [{ el: root, done: false }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (!top.done) {
      top.done = true;
      tourClock += 1;
      intervals.set(top.el, { enter: tourClock, exit: tourClock });
      const children = top.el.children;
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ el: children[i], done: false });
      }
    } else {
      stack.pop();
      const rec = intervals.get(top.el);
      if (rec) rec.exit = tourClock;
    }
  }

  // Detect margin-top/bottom: auto rules from same-origin stylesheets.
  const autoMarginElements = new Set<Element>();
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      for (let i = 0; i < rules.length; i += 1) {
        const rule = rules[i];
        if (rule instanceof CSSStyleRule) {
          const style = rule.style;
          if (style.marginTop === 'auto' || style.marginBottom === 'auto' || /\bauto\b/.test(style.margin)) {
            for (const matched of Array.from(document.querySelectorAll(rule.selectorText))) {
              autoMarginElements.add(matched);
            }
          }
        }
      }
    } catch {
      // Ignore inaccessible stylesheets.
    }
  }

  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const OVERLAY_PRIMITIVES = new Set(['alert-dialog', 'bottom-sheet', 'context-menu', 'tooltip', 'toast']);
  const chromeCache = new Map<Element, { inChromeOverlay: boolean; chromeBarGroup?: string }>();

  const h = {
    parseRgb(cssColor: string): { rgb: [number, number, number]; alpha: number } {
      const trimmed = cssColor.trim();
      const srgb = /^color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i.exec(trimmed);
      if (srgb) {
        const rawAlpha = srgb[4];
        const alpha = rawAlpha === undefined ? 1 : rawAlpha.endsWith('%') ? Number(rawAlpha.slice(0, -1)) / 100 : Number(rawAlpha);
        return {
          rgb: [
            Math.round(Math.min(1, Math.max(0, Number(srgb[1]))) * 255),
            Math.round(Math.min(1, Math.max(0, Number(srgb[2]))) * 255),
            Math.round(Math.min(1, Math.max(0, Number(srgb[3]))) * 255)
          ],
          alpha
        };
      }
      const comma = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
      if (comma) {
        return {
          rgb: [Math.round(Number(comma[1])), Math.round(Number(comma[2])), Math.round(Number(comma[3]))],
          alpha: comma[4] === undefined ? 1 : Number(comma[4])
        };
      }
      const space = /^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i.exec(trimmed);
      if (space) {
        const rawAlpha = space[4];
        const alpha = rawAlpha === undefined ? 1 : rawAlpha.endsWith('%') ? Number(rawAlpha.slice(0, -1)) / 100 : Number(rawAlpha);
        return {
          rgb: [Math.round(Number(space[1])), Math.round(Number(space[2])), Math.round(Number(space[3]))],
          alpha
        };
      }
      return { rgb: [0, 0, 0], alpha: 0 };
    },
    toBox(r: DOMRect | { left: number; top: number; right: number; bottom: number }): RenderedBox {
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    },
    intersectBox(a: RenderedBox, b: RenderedBox): RenderedBox {
      return {
        left: Math.max(a.left, b.left),
        top: Math.max(a.top, b.top),
        right: Math.min(a.right, b.right),
        bottom: Math.min(a.bottom, b.bottom)
      };
    },
    describeEl(el: Element): string {
      const tag = el.tagName.toLowerCase();
      const bpPrim = el.getAttribute('data-blueprint-primitive');
      const bpComp = el.getAttribute('data-blueprint-component');
      if (bpPrim) return `[data-blueprint-primitive="${bpPrim}"]`;
      if (bpComp) return `[data-blueprint-component="${bpComp}"]`;
      const cls = typeof el.className === 'string'
        ? el.className.trim().split(/\s+/).filter(c => c && !c.startsWith('bp-')).slice(0, 2).join('.')
        : '';
      return cls ? `${tag}.${cls}` : tag;
    },
    getStyle(el: Element): CSSStyleDeclaration {
      let cached = styleCache.get(el);
      if (!cached) {
        cached = getComputedStyle(el);
        styleCache.set(el, cached);
      }
      return cached;
    },
    getChromeInfo(el: Element): { inChromeOverlay: boolean; chromeBarGroup?: string } {
      let curr: Element | null = el;
      while (curr && curr !== document.documentElement) {
        const cached = chromeCache.get(curr);
        if (cached) return cached;
        const prim = curr.getAttribute('data-blueprint-primitive');
        if (prim && OVERLAY_PRIMITIVES.has(prim)) {
          const info = { inChromeOverlay: true, chromeBarGroup: `overlay:${prim}:${intervals.get(curr)?.enter ?? 0}` };
          chromeCache.set(curr, info);
          return info;
        }
        const st = h.getStyle(curr);
        if (st.position === 'fixed' || st.position === 'sticky' || st.position === 'absolute') {
          const bg = h.parseRgb(st.backgroundColor);
          const hasScrim =
            bg.alpha > 0 ||
            st.backgroundImage !== 'none' ||
            st.backdropFilter !== 'none' ||
            st.getPropertyValue('-webkit-backdrop-filter') !== 'none';
          if (hasScrim && !curr.hasAttribute('data-blueprint-screen')) {
            const info = { inChromeOverlay: true, chromeBarGroup: `bar:${intervals.get(curr)?.enter ?? 0}` };
            chromeCache.set(curr, info);
            return info;
          }
        }
        curr = curr.parentElement;
      }
      return { inChromeOverlay: false };
    },
    getVisibilityInfo(el: Element) {
      let curr: Element | null = el;
      let opacity = 1;
      let ariaHidden = false;
      let disabled = false;
      let inLoadingState = false;
      let ancestorHasOverflowHiddenX = false;
      let ancestorHasOverflowHiddenY = false;
      let innerClipBox: RenderedBox | null = null;
      let anyClipBox: RenderedBox | null = null;
      let zNegative = false;
      let isInputFakeText = false;

      const selfCls = typeof el.className === 'string' ? el.className : '';
      if (
        (/\binput__placeholder\b/.test(selfCls) || /\binput__value\b/.test(selfCls)) &&
        el.closest('[data-blueprint-primitive="input"]') !== null
      ) {
        isInputFakeText = true;
      }

      while (curr && curr !== document.documentElement) {
        const st = h.getStyle(curr);
        if (st.display === 'none') {
          return { visible: false as const };
        }
        if (curr === el && st.visibility === 'hidden') {
          return { visible: false as const };
        }
        opacity *= Number(st.opacity || '1');
        if (curr.getAttribute('aria-hidden') === 'true') ariaHidden = true;
        const bpState = curr.getAttribute('data-blueprint-state');
        if (
          (curr as HTMLButtonElement).disabled === true ||
          curr.getAttribute('aria-disabled') === 'true' ||
          bpState === 'disabled' ||
          bpState === 'disabled-on'
        ) {
          disabled = true;
        }
        if (bpState === 'loading') inLoadingState = true;
        const z = Number(st.zIndex);
        if (Number.isFinite(z) && z < 0) zNegative = true;

        if (curr !== el) {
          const ox = st.overflowX;
          const oy = st.overflowY;
          if (ox === 'hidden' || ox === 'clip' || oy === 'hidden' || oy === 'clip') {
            const r = curr.getBoundingClientRect();
            const padBox: RenderedBox = {
              left: r.left + parseFloat(st.borderLeftWidth || '0'),
              top: r.top + parseFloat(st.borderTopWidth || '0'),
              right: r.right - parseFloat(st.borderRightWidth || '0'),
              bottom: r.bottom - parseFloat(st.borderBottomWidth || '0')
            };
            anyClipBox = anyClipBox ? h.intersectBox(anyClipBox, padBox) : padBox;
            const isScreenOrBody =
              curr === document.body || curr.hasAttribute('data-blueprint-screen');
            if (!isScreenOrBody) {
              innerClipBox = innerClipBox ? h.intersectBox(innerClipBox, padBox) : padBox;
            }
            if (ox === 'hidden' || ox === 'clip') ancestorHasOverflowHiddenX = true;
            if (oy === 'hidden' || oy === 'clip') ancestorHasOverflowHiddenY = true;
          }
        }
        curr = curr.parentElement;
      }

      const selfStyle = h.getStyle(el);
      if (selfStyle.visibility !== 'visible') return { visible: false as const };
      const rect = el.getBoundingClientRect();
      const srOnly = rect.width <= 1 && rect.height <= 1;
      const loadingDimmed = inLoadingState && opacity < 0.5;
      return {
        visible: true as const,
        opacity,
        ariaHidden,
        disabled,
        loadingDimmed,
        srOnly,
        isInputFakeText,
        innerClipBox,
        anyClipBox,
        ancestorHasOverflowHiddenX,
        ancestorHasOverflowHiddenY,
        zNegative,
        rect
      };
    },
    isProseExcluded(el: Element): boolean {
      if (/^H[1-6]$/.test(el.tagName)) return true;
      if (
        el.closest(
          'button, a, nav, aside, td, th, [role="navigation"], [role="button"], [role="tab"], [data-blueprint-primitive="button"], [data-blueprint-primitive="badge"], [data-blueprint-primitive="tabs"], [data-blueprint-primitive="nav-bar"]'
        ) !== null
      ) {
        return true;
      }
      const cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
      return /(?:^|\s|__|-)nav|rail|sidebar|tabbar/.test(cls);
    },
    resolveFastPathBg(el: Element, sampleRect: RenderedBox): [number, number, number] | undefined {
      const cx = Math.min(arg.viewportWidth - 1, Math.max(0, (sampleRect.left + sampleRect.right) / 2));
      const cy = Math.min(arg.viewportHeight - 1, Math.max(0, (sampleRect.top + sampleRect.bottom) / 2));
      const hitStack = document.elementsFromPoint(cx, cy);
      const elIdx = hitStack.indexOf(el);

      let curr: Element | null = el;
      let foundBg: [number, number, number] | undefined;
      while (curr) {
        const st = h.getStyle(curr);
        if (
          st.backgroundImage !== 'none' ||
          st.backdropFilter !== 'none' ||
          st.getPropertyValue('-webkit-backdrop-filter') !== 'none' ||
          st.mixBlendMode !== 'normal' ||
          Number(st.opacity || '1') < 1
        ) {
          return undefined;
        }
        const bg = h.parseRgb(st.backgroundColor);
        if (bg.alpha === 1) {
          foundBg = bg.rgb;
          if (elIdx !== -1) {
            const currIdx = hitStack.indexOf(curr);
            if (currIdx === -1) return undefined;
            for (let k = elIdx + 1; k < currIdx; k += 1) {
              const between = hitStack[k];
              if (!between.contains(el)) return undefined;
            }
          }
          break;
        }
        if (bg.alpha > 0) return undefined;
        if (st.position === 'fixed' || st.position === 'absolute' || st.position === 'sticky') {
          return undefined;
        }
        curr = curr.parentElement;
      }
      return foundBg;
    },
    isOccludedByChrome(el: Element, box: RenderedBox): boolean {
      const cx = (box.left + box.right) / 2;
      const cy = (box.top + box.bottom) / 2;
      if (cx < 0 || cx >= arg.viewportWidth || cy < 0 || cy >= arg.viewportHeight) {
        return false;
      }
      if (!h.getChromeInfo(el).inChromeOverlay) {
        for (const scrim of chromePseudoScrims) {
          if (scrim.bar === el || scrim.bar.contains(el) || el.contains(scrim.bar)) continue;
          if (cx >= scrim.box.left && cx <= scrim.box.right && cy >= scrim.box.top && cy <= scrim.box.bottom) {
            return true;
          }
        }
      }
      const hitStack = document.elementsFromPoint(cx, cy);
      for (const hit of hitStack) {
        if (hit === el || hit.contains(el) || el.contains(hit)) return false;
        const hitChrome = h.getChromeInfo(hit);
        if (hitChrome.inChromeOverlay) return true;
      }
      return false;
    },
    isBorderlessTransparent(el: Element): boolean {
      const st = h.getStyle(el);
      const hasBorder =
        parseFloat(st.borderTopWidth || '0') > 0 ||
        parseFloat(st.borderRightWidth || '0') > 0 ||
        parseFloat(st.borderBottomWidth || '0') > 0 ||
        parseFloat(st.borderLeftWidth || '0') > 0;
      if (hasBorder) return false;
      const bg = h.parseRgb(st.backgroundColor);
      return bg.alpha <= 0.02 && st.backgroundImage === 'none' && st.boxShadow === 'none';
    }
  };

  // Detect fixed/absolute chrome bar fade/scrim pseudo-elements (e.g., .tabbar::before).
  const chromePseudoScrims: Array<{ bar: Element; box: RenderedBox }> = [];
  for (const bar of Array.from(root.querySelectorAll('*'))) {
    if (bar.hasAttribute('data-blueprint-screen')) continue;
    const barStyle = h.getStyle(bar);
    if (barStyle.display === 'none' || barStyle.visibility === 'hidden') continue;
    if (barStyle.position !== 'fixed' && barStyle.position !== 'absolute' && barStyle.position !== 'sticky') continue;
    const z = Number(barStyle.zIndex);
    if (!Number.isFinite(z) || z <= 0) continue;
    const br = bar.getBoundingClientRect();
    if (br.width <= 0 || br.height <= 0) continue;
    for (const pseudo of ['::before', '::after'] as const) {
      const ps = getComputedStyle(bar, pseudo);
      if (!ps.content || ps.content === 'none') continue;
      if (ps.position !== 'absolute' && ps.position !== 'fixed') continue;
      const pBg = h.parseRgb(ps.backgroundColor);
      if (ps.backgroundImage === 'none' && pBg.alpha < 0.5) continue;
      const pw = parseFloat(ps.width);
      const ph = parseFloat(ps.height);
      const pt = parseFloat(ps.top);
      const pl = parseFloat(ps.left);
      if (!Number.isFinite(pw) || !Number.isFinite(ph) || pw <= 0 || ph <= 0) continue;
      const left = ps.position === 'fixed' ? (Number.isFinite(pl) ? pl : 0) : br.left + (Number.isFinite(pl) ? pl : 0);
      const rawTop = ps.position === 'fixed' ? (Number.isFinite(pt) ? pt : 0) : br.top + (Number.isFinite(pt) ? pt : 0);
      const rawBottom = rawTop + ph;
      // Only treat the bar-overlapping/opaque region (never the transparent lead-in gradient above a bottom bar).
      const isBottomDock = br.top > arg.viewportHeight * 0.5;
      const isTopDock = br.bottom < arg.viewportHeight * 0.5;
      const top = ps.backgroundImage !== 'none' && isBottomDock ? Math.max(rawTop, br.top) : rawTop;
      const bottom = ps.backgroundImage !== 'none' && isTopDock ? Math.min(rawBottom, br.bottom) : rawBottom;
      if (bottom > top) {
        chromePseudoScrims.push({ bar, box: { left, top, right: left + pw, bottom } });
      }
    }
  }

  // Detect horizontal scroll / peeking strip containers.
  const peekingStripContainers = new Set<Element>();
  const hScrollContainers = new Set<Element>();
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const st = h.getStyle(el);
    if (st.overflowX === 'auto' || st.overflowX === 'scroll') {
      hScrollContainers.add(el);
    }
    if (
      st.overflowX === 'hidden' ||
      st.overflowX === 'clip' ||
      st.overflowX === 'auto' ||
      st.overflowX === 'scroll'
    ) {
      const children = Array.from(el.children).filter(child => {
        const cs = h.getStyle(child);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = child.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const stripHost = children.length === 1 && children[0].children.length >= 3 ? children[0] : el;
      const items = Array.from(stripHost.children).filter(child => {
        if (child.getAttribute('aria-hidden') === 'true') return false;
        const cs = h.getStyle(child);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = child.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      if (items.length >= 3) {
        const rects = items.map(c => c.getBoundingClientRect());
        const firstTag = items[0].tagName;
        const firstPrim = items[0].getAttribute('data-blueprint-primitive') ?? '';
        const firstComp = items[0].getAttribute('data-blueprint-component') ?? '';
        const homogeneous = items.every(
          c =>
            c.tagName === firstTag &&
            (c.getAttribute('data-blueprint-primitive') ?? '') === firstPrim &&
            (c.getAttribute('data-blueprint-component') ?? '') === firstComp
        );
        const horizontalOrder = rects.every((r, idx) => idx === 0 || r.left >= rects[idx - 1].left - 2);
        const strictAdvance = rects.every((r, idx) => idx === 0 || r.left >= rects[idx - 1].right - 4);
        const sameRow =
          rects.every(r => Math.abs(r.top - rects[0].top) <= 24) ||
          (strictAdvance && rects.every(r => Math.abs(r.top - rects[0].top) <= 64));
        const fitting = rects.filter(r => r.left >= -2 && r.right <= arg.viewportWidth + 2).length;
        if (homogeneous && horizontalOrder && sameRow && fitting >= 2) {
          peekingStripContainers.add(el);
          peekingStripContainers.add(stripHost);
        }
      }
    }
  }

  // Collect visible text runs from Elements containing direct non-whitespace Text nodes.
  const textRuns: RenderedTextRun[] = [];
  const fontProbeIds: Array<{ runIndex: number; probeId: string }> = [];
  let needsPassA = false;
  let needsPassB = false;

  const textContainers = new Set<Element>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let textNode = walker.nextNode();
  while (textNode) {
    if (textNode.nodeValue && textNode.nodeValue.trim().length > 0 && textNode.parentElement) {
      const parent = textNode.parentElement;
      if (parent.tagName !== 'STYLE' && parent.tagName !== 'SCRIPT' && parent.closest('svg') === null) {
        textContainers.add(parent);
      }
    }
    textNode = walker.nextNode();
  }

  let fontProbeCounter = 0;
  for (const el of textContainers) {
    const vis = h.getVisibilityInfo(el);
    if (!vis.visible || vis.rect.width <= 0 || vis.rect.height <= 0) continue;

    const lineRects: RenderedBox[] = [];
    let combinedText = '';
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE && child.nodeValue && child.nodeValue.trim().length > 0) {
        combinedText += child.nodeValue;
        const range = document.createRange();
        range.selectNodeContents(child);
        for (const r of Array.from(range.getClientRects())) {
          if (r.width > 0 && r.height > 0) {
            lineRects.push(vis.anyClipBox ? h.intersectBox(h.toBox(r), vis.anyClipBox) : h.toBox(r));
          }
        }
      }
    }
    const nonEmptyLines = lineRects.filter(l => l.right > l.left && l.bottom > l.top);
    if (nonEmptyLines.length === 0) continue;

    const st = h.getStyle(el);
    const fillColorStr = st.getPropertyValue('-webkit-text-fill-color') || st.color;
    const parsedColor = h.parseRgb(fillColorStr);
    const clipValue = st.backgroundClip || st.getPropertyValue('-webkit-background-clip');
    const backgroundClipText = clipValue === 'text';
    if (backgroundClipText) {
      el.setAttribute('data-bp-bg-clip-text', '1');
    }

    const fontSize = parseFloat(st.fontSize || '16');
    const fontWeight = Number(st.fontWeight || '400') || 400;
    const fontFamilies = (st.fontFamily || '')
      .split(',')
      .map(f => f.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);

    const iv = intervals.get(el) ?? { enter: 0, exit: 0 };
    const chrome = h.getChromeInfo(el);
    if (h.isOccludedByChrome(el, nonEmptyLines[0])) continue;
    const exempt =
      vis.disabled ||
      vis.loadingDimmed ||
      vis.srOnly ||
      (vis.ariaHidden && !vis.isInputFakeText) ||
      vis.opacity <= 0 ||
      (!backgroundClipText && parsedColor.alpha <= 0);

    let opaqueBgColor: [number, number, number] | undefined;
    if (!exempt) {
      if (backgroundClipText) {
        needsPassA = true;
        needsPassB = true;
      } else {
        opaqueBgColor = h.resolveFastPathBg(el, nonEmptyLines[0]);
        if (!opaqueBgColor) needsPassB = true;
      }
    }

    const runIndex = textRuns.length;
    if (!exempt && /[\p{L}\p{N}]/u.test(combinedText)) {
      fontProbeCounter += 1;
      const probeId = String(fontProbeCounter);
      el.setAttribute('data-bp-font-id', probeId);
      fontProbeIds.push({ runIndex, probeId });
    }

    textRuns.push({
      id: h.describeEl(el),
      enter: iv.enter,
      exit: iv.exit,
      text: combinedText.trim(),
      lineRects: nonEmptyLines,
      box: h.toBox(vis.rect),
      fontSize,
      fontWeight,
      fontFamilies,
      color: parsedColor.rgb,
      colorAlpha: parsedColor.alpha,
      effectiveOpacity: vis.opacity,
      backgroundClipText,
      opaqueBgColor,
      disabled: vis.disabled,
      loadingDimmed: vis.loadingDimmed,
      srOnly: vis.srOnly,
      ariaHidden: vis.ariaHidden,
      isInputFakeText: vis.isInputFakeText,
      inChromeOverlay: chrome.inChromeOverlay,
      chromeBarGroup: chrome.chromeBarGroup,
      proseExcluded: h.isProseExcluded(el)
    });
  }

  // Foreground leaf rects for rendered-overflow.
  const foregroundLeafRects: RenderedLeafRect[] = [];
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.tagName === 'STYLE' || el.tagName === 'SCRIPT' || el.closest('svg') !== null) continue;
    const hasVisibleElementChildren = Array.from(el.children).some(c => h.getStyle(c).display !== 'none');
    const hasDirectText = Array.from(el.childNodes).some(
      n => n.nodeType === Node.TEXT_NODE && n.nodeValue && n.nodeValue.trim().length > 0
    );
    const isAtomicLeaf = !hasVisibleElementChildren || el.tagName === 'SVG' || el.tagName === 'IMG' || el.tagName === 'INPUT';
    if (!isAtomicLeaf && !hasDirectText) continue;

    const vis = h.getVisibilityInfo(el);
    if (!vis.visible || vis.opacity <= 0 || vis.srOnly) continue;
    if (vis.rect.width <= 0 || vis.rect.height <= 0) continue;

    const box = vis.innerClipBox ? h.intersectBox(h.toBox(vis.rect), vis.innerClipBox) : h.toBox(vis.rect);
    if (box.right <= box.left || box.bottom <= box.top) continue;

    const decorative = (vis.ariaHidden && !vis.isInputFakeText) || vis.zNegative;
    let exemptHorizontalScroll = false;
    let exemptPeekingStrip = false;
    let anc: Element | null = el.parentElement;
    while (anc && anc !== document.documentElement) {
      if (hScrollContainers.has(anc)) exemptHorizontalScroll = true;
      if (peekingStripContainers.has(anc)) exemptPeekingStrip = true;
      anc = anc.parentElement;
    }

    foregroundLeafRects.push({
      id: h.describeEl(el),
      box,
      decorative,
      exemptHorizontalScroll,
      exemptPeekingStrip
    });
  }

  // Clipping candidates (leaf text containers & atomic controls with overflow: hidden|clip).
  const clipCandidates: RenderedClipCandidate[] = [];
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.tagName === 'STYLE' || el.tagName === 'SCRIPT' || el.closest('svg') !== null) continue;
    const st = h.getStyle(el);
    const oxHidden = st.overflowX === 'hidden' || st.overflowX === 'clip';
    const oyHidden = st.overflowY === 'hidden' || st.overflowY === 'clip';
    if (!oxHidden && !oyHidden) continue;
    if (peekingStripContainers.has(el)) continue;

    const hasDirectText = Array.from(el.childNodes).some(
      n => n.nodeType === Node.TEXT_NODE && n.nodeValue && n.nodeValue.trim().length > 0
    );
    const isAtomicControl =
      el.matches('button, input, select, textarea, [data-blueprint-primitive="button"], [data-blueprint-primitive="badge"], [data-blueprint-primitive="tabs"] .tabs__tab, [data-blueprint-primitive="segmented-control"] .segmented-control__option');
    if (!hasDirectText && !isAtomicControl) continue;

    const vis = h.getVisibilityInfo(el);
    if (!vis.visible || vis.opacity <= 0 || (vis.ariaHidden && !vis.isInputFakeText)) continue;

    const lineRects: RenderedBox[] = [];
    const rangeWalker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let tn = rangeWalker.nextNode();
    while (tn) {
      if (tn.nodeValue && tn.nodeValue.trim().length > 0) {
        const range = document.createRange();
        range.selectNodeContents(tn);
        for (const r of Array.from(range.getClientRects())) {
          if (r.width > 0 && r.height > 0) lineRects.push(h.toBox(r));
        }
      }
      tn = rangeWalker.nextNode();
    }
    if (lineRects.length === 0) continue;

    const r = vis.rect;
    const clipBox: RenderedBox = {
      left: r.left + parseFloat(st.borderLeftWidth || '0'),
      top: r.top + parseFloat(st.borderTopWidth || '0'),
      right: r.right - parseFloat(st.borderRightWidth || '0'),
      bottom: r.bottom - parseFloat(st.borderBottomWidth || '0')
    };
    const lineClamp = st.getPropertyValue('-webkit-line-clamp');
    clipCandidates.push({
      id: h.describeEl(el),
      clipBox,
      lineRects,
      overflowHiddenX: oxHidden,
      overflowHiddenY: oyHidden,
      hasEllipsis: st.textOverflow === 'ellipsis',
      hasLineClamp: Boolean(lineClamp && lineClamp !== 'none' && lineClamp !== '0'),
      srOnly: vis.srOnly
    });
  }

  // Interactive targets.
  const INTERACTIVE_SELECTOR = [
    'a[data-blueprint-href]',
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="slider"]',
    '[role="combobox"]',
    '[data-blueprint-primitive="checkbox"]',
    '[data-blueprint-primitive="radio"]',
    '[data-blueprint-primitive="switch"]',
    '[data-blueprint-primitive="otp-input"]',
    '[data-blueprint-primitive="select"] .select__field'
  ].join(', ');

  const rawInteractive = Array.from(root.querySelectorAll(INTERACTIVE_SELECTOR));
  const rawSet = new Set<Element>(rawInteractive);
  const interactiveTargets: RenderedInteractiveTarget[] = [];

  for (const el of rawInteractive) {
    if (el.tagName === 'INPUT' && el.closest('label') !== null) {
      const label = el.closest('label')!;
      if (rawSet.has(label)) continue;
    }
    const parentInteractive = el.parentElement?.closest(INTERACTIVE_SELECTOR);
    if (parentInteractive && rawSet.has(parentInteractive)) continue;

    const vis = h.getVisibilityInfo(el);
    if (!vis.visible || vis.opacity <= 0 || vis.ariaHidden || vis.srOnly) continue;
    const rawBox = h.toBox(vis.rect);
    const box = vis.anyClipBox ? h.intersectBox(rawBox, vis.anyClipBox) : rawBox;
    if (box.right <= box.left || box.bottom <= box.top) continue;
    if (h.isOccludedByChrome(el, box)) continue;

    const st = h.getStyle(el);
    let inlineInProse = false;
    if (el.tagName === 'A' && st.display === 'inline') {
      const proseParent = el.closest('p, li, dd, dt, blockquote');
      if (proseParent) {
        const siblingText = Array.from(proseParent.childNodes)
          .filter(n => n !== el && n.nodeType === Node.TEXT_NODE)
          .map(n => n.nodeValue?.trim() ?? '')
          .join('');
        if (siblingText.length > 0) inlineInProse = true;
      }
    }

    const iv = intervals.get(el) ?? { enter: 0, exit: 0 };
    const chrome = h.getChromeInfo(el);
    interactiveTargets.push({
      id: h.describeEl(el),
      enter: iv.enter,
      exit: iv.exit,
      box,
      disabled: vis.disabled,
      inlineInProse,
      inChromeOverlay: chrome.inChromeOverlay,
      chromeBarGroup: chrome.chromeBarGroup
    });
  }

  // Font faces.
  const fontFaces: RenderedFontFace[] = Array.from(document.fonts).map(face => ({
    family: face.family.replace(/^["']|["']$/g, ''),
    status: face.status
  }));

  // Brand marks & lockups.
  const brandMarks: RenderedBrandMark[] = [];
  for (const svg of Array.from(root.querySelectorAll('svg[data-blueprint-brand-mark]'))) {
    const markId = svg.getAttribute('data-blueprint-brand-mark') ?? '';
    const vis = h.getVisibilityInfo(svg);
    if (!vis.visible || vis.opacity <= 0) continue;

    const fullBox = h.toBox(vis.rect);
    const clippedBox = vis.anyClipBox ? h.intersectBox(fullBox, vis.anyClipBox) : fullBox;
    const fullArea = Math.max(0, fullBox.right - fullBox.left) * Math.max(0, fullBox.bottom - fullBox.top);
    const clippedArea = Math.max(0, clippedBox.right - clippedBox.left) * Math.max(0, clippedBox.bottom - clippedBox.top);
    const isCropped = fullArea > 0 && clippedArea < fullArea * 0.85;
    const decorativeCroppedBg = vis.ariaHidden && (isCropped || vis.zNegative || vis.opacity < 0.35);

    let occluded = false;
    if (clippedBox.right > clippedBox.left && clippedBox.bottom > clippedBox.top) {
      const cx = (clippedBox.left + clippedBox.right) / 2;
      const cy = (clippedBox.top + clippedBox.bottom) / 2;
      const hit = document.elementsFromPoint(cx, cy);
      for (const hitEl of hit) {
        if (svg === hitEl || svg.contains(hitEl) || hitEl.contains(svg)) break;
        const hitStyle = h.getStyle(hitEl);
        const bg = h.parseRgb(hitStyle.backgroundColor);
        if (bg.alpha >= 0.85 || hitStyle.backgroundImage !== 'none') {
          occluded = true;
          break;
        }
      }
    }

    let inkBox = clippedBox;
    try {
      const svgEl = svg as SVGSVGElement;
      const bbox = svgEl.getBBox();
      const ctm = svgEl.getScreenCTM();
      if (ctm && bbox.width > 0 && bbox.height > 0) {
        const corners = [
          [bbox.x, bbox.y],
          [bbox.x + bbox.width, bbox.y],
          [bbox.x, bbox.y + bbox.height],
          [bbox.x + bbox.width, bbox.y + bbox.height]
        ].map(([x, y]) => ({
          x: ctm.a * x + ctm.c * y + ctm.e,
          y: ctm.b * x + ctm.d * y + ctm.f
        }));
        inkBox = {
          left: Math.min(...corners.map(c => c.x)),
          top: Math.min(...corners.map(c => c.y)),
          right: Math.max(...corners.map(c => c.x)),
          bottom: Math.max(...corners.map(c => c.y))
        };
      }
    } catch {
      // Fallback to clippedBox.
    }

    const vb = (svg as SVGSVGElement).viewBox?.baseVal;
    const viewBoxWidth = vb && vb.width > 0 ? vb.width : 0;
    const viewBoxHeight = vb && vb.height > 0 ? vb.height : 0;
    const lockupEl = svg.closest('[data-blueprint-brand-lockup], a');
    const lockupGroupId = lockupEl ? `lockup:${intervals.get(lockupEl)?.enter ?? 0}` : undefined;
    const iv = intervals.get(svg) ?? { enter: 0, exit: 0 };
    const meta = markMap.get(markId);

    brandMarks.push({
      markId,
      elementId: h.describeEl(svg),
      enter: iv.enter,
      exit: iv.exit,
      fullBox,
      clippedBox,
      inkBox,
      viewBoxWidth,
      viewBoxHeight,
      occluded,
      decorativeCroppedBg,
      lockupGroupId,
      minimumSize: meta?.minimumSize,
      clearSpace: meta?.clearSpace
    });
  }

  // Painted non-companion boxes for brand-clear-space.
  const paintedBoxes: RenderedPaintedBox[] = [];
  for (const run of textRuns) {
    if (!run.srOnly && !run.ariaHidden && run.effectiveOpacity > 0) {
      paintedBoxes.push({ id: run.id, enter: run.enter, exit: run.exit, box: run.box });
    }
  }
  for (const target of interactiveTargets) {
    paintedBoxes.push({ id: target.id, enter: target.enter, exit: target.exit, box: target.box });
  }
  for (const media of Array.from(root.querySelectorAll('img, picture, svg:not([data-blueprint-brand-mark])'))) {
    if (media.closest('svg[data-blueprint-brand-mark]') !== null) continue;
    const vis = h.getVisibilityInfo(media);
    if (!vis.visible || vis.opacity <= 0 || vis.srOnly || vis.zNegative) continue;
    if (vis.rect.width <= 0 || vis.rect.height <= 0) continue;
    const iv = intervals.get(media) ?? { enter: 0, exit: 0 };
    paintedBoxes.push({ id: h.describeEl(media), enter: iv.enter, exit: iv.exit, box: h.toBox(vis.rect) });
  }

  // Gestalt proximity checks (same-axis borderless vertical regions).
  const orphanedHeadings: RenderedOrphanHeading[] = [];
  const borderlessStacks: RenderedBorderlessStack[] = [];

  for (const container of Array.from(root.querySelectorAll('*'))) {
    const st = h.getStyle(container);
    if (st.display === 'none') continue;
    const isVerticalFlex = st.display === 'flex' && st.flexDirection === 'column';
    const isVerticalBlock = st.display === 'block' || st.display === 'grid';
    if (!isVerticalFlex && !isVerticalBlock) continue;
    if (
      st.justifyContent === 'space-between' ||
      st.justifyContent === 'space-around' ||
      st.justifyContent === 'space-evenly'
    ) {
      continue;
    }

    const flowChildren = Array.from(container.children).filter(c => {
      const cs = h.getStyle(c);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (cs.position === 'absolute' || cs.position === 'fixed') return false;
      if (autoMarginElements.has(c)) return false;
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (flowChildren.length < 2) continue;

    const childRects = flowChildren.map(c => c.getBoundingClientRect());
    const strictlyVertical = childRects.every((r, idx) => idx === 0 || r.top >= childRects[idx - 1].bottom - 1);
    if (!strictlyVertical) continue;

    for (let i = 1; i < flowChildren.length - 1; i += 1) {
      const child = flowChildren[i];
      const isHeadingOrLabel =
        /^H[1-6]$/.test(child.tagName) ||
        child.getAttribute('role') === 'heading' ||
        child.tagName === 'LABEL';
      if (!isHeadingOrLabel) continue;
      if (!h.isBorderlessTransparent(flowChildren[i - 1]) || !h.isBorderlessTransparent(child)) continue;
      const gapAbove = childRects[i].top - childRects[i - 1].bottom;
      const gapBelow = childRects[i + 1].top - childRects[i].bottom;
      if (gapAbove >= 0 && gapBelow >= 0 && gapBelow > gapAbove + 2) {
        orphanedHeadings.push({ id: h.describeEl(child), gapAbove, gapBelow });
      }
    }

    for (let i = 0; i < flowChildren.length; i += 1) {
      const stackEl = flowChildren[i];
      if (!h.isBorderlessTransparent(stackEl)) continue;
      const sst = h.getStyle(stackEl);
      if (
        sst.justifyContent === 'space-between' ||
        sst.justifyContent === 'space-around' ||
        sst.justifyContent === 'space-evenly'
      ) {
        continue;
      }
      const innerChildren = Array.from(stackEl.children).filter(c => {
        const cs = h.getStyle(c);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        if (cs.position === 'absolute' || cs.position === 'fixed') return false;
        if (autoMarginElements.has(c)) return false;
        const r = c.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      if (innerChildren.length < 2) continue;
      const innerRects = innerChildren.map(c => c.getBoundingClientRect());
      const innerVertical = innerRects.every((r, idx) => idx === 0 || r.top >= innerRects[idx - 1].bottom - 1);
      if (!innerVertical) continue;
      const innerGap = Math.max(...innerRects.slice(1).map((r, idx) => r.top - innerRects[idx].bottom));
      const outerGaps: number[] = [];
      if (i > 0) outerGaps.push(childRects[i].top - childRects[i - 1].bottom);
      if (i + 1 < flowChildren.length) outerGaps.push(childRects[i + 1].top - childRects[i].bottom);
      const minOuter = Math.min(...outerGaps);
      if (minOuter >= 0 && innerGap > minOuter + 2) {
        borderlessStacks.push({ id: h.describeEl(stackEl), innerGap, outerGap: minOuter });
      }
    }
  }

  // Visible section count for visual-scale-contrast.
  const sectionCandidates = Array.from(root.querySelectorAll('[data-blueprint-section]'));
  const sections = sectionCandidates.length > 0 ? sectionCandidates : Array.from(root.querySelectorAll('section, header, main, nav, footer'));
  const visibleSectionCount = sections.filter(sec => {
    const vis = h.getVisibilityInfo(sec);
    return vis.visible && vis.opacity > 0 && vis.rect.width > 0 && vis.rect.height > 0;
  }).length;

  // Mask boxes for brand-accent-coverage (<img>, <picture>, editorial <svg>).
  const accentMaskBoxes: RenderedBox[] = [];
  for (const img of Array.from(root.querySelectorAll('img, picture, svg'))) {
    if (img.tagName === 'svg' || img.tagName === 'SVG') {
      const r = img.getBoundingClientRect();
      const isSmallUiIcon = r.width <= 32 && r.height <= 32 && img.closest('[data-blueprint-primitive="icon"], button, [data-blueprint-primitive="badge"]') !== null;
      if (isSmallUiIcon) continue;
    }
    const vis = h.getVisibilityInfo(img);
    if (!vis.visible || vis.opacity <= 0 || vis.rect.width <= 0 || vis.rect.height <= 0) continue;
    accentMaskBoxes.push(h.toBox(vis.rect));
  }

  return {
    snapshot: {
      textRuns,
      foregroundLeafRects,
      clipCandidates,
      interactiveTargets,
      fontFaces,
      brandMarks,
      paintedBoxes,
      orphanedHeadings,
      borderlessStacks,
      visibleSectionCount,
      accentMaskBoxes
    },
    fontProbeIds,
    needsPassA,
    needsPassB
  };
}

async function queryPlatformFonts(
  handle: PooledPageHandle,
  probeIds: ReadonlyArray<{ runIndex: number; probeId: string }>,
  textRuns: RenderedTextRun[]
): Promise<void> {
  if (probeIds.length === 0) return;
  const doc = await handle.cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeIds } = await handle.cdp.send('DOM.querySelectorAll', {
    nodeId: doc.root.nodeId,
    selector: '[data-bp-font-id]'
  });
  const byProbeId = new Map<string, number>();
  for (const entry of probeIds) {
    byProbeId.set(entry.probeId, entry.runIndex);
  }

  await Promise.all(
    nodeIds.map(async nodeId => {
      const [{ attributes }, { fonts }] = await Promise.all([
        handle.cdp.send('DOM.getAttributes', { nodeId }),
        handle.cdp.send('CSS.getPlatformFontsForNode', { nodeId })
      ]);
      const idx = attributes.indexOf('data-bp-font-id');
      if (idx === -1) return;
      const probeId = attributes[idx + 1];
      const runIndex = byProbeId.get(probeId);
      if (runIndex === undefined) return;
      textRuns[runIndex].platformFonts = fonts.map((f): RenderedPlatformFont => ({
        familyName: f.familyName,
        isCustomFont: f.isCustomFont,
        glyphCount: f.glyphCount
      }));
    })
  );
}

async function capturePassPng(page: Page, signal?: AbortSignal): Promise<DecodedPng> {
  const bytes = await withAbort(
    page.screenshot({
      type: 'png',
      animations: 'disabled',
      caret: 'hide',
      scale: 'device'
    }),
    signal
  );
  return decodePng(bytes);
}

function makeCacheKey(
  plan: AuditTargetPlan,
  markMeta: readonly MarkMetadataArg[],
  brandFonts: readonly RenderedBrandFontDecl[],
  hasSerifBrand: boolean,
  accentTokens: readonly string[],
  failedFontAssets: readonly RenderedFontAssetFailure[]
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        targetKind: plan.targetKind,
        boundaryId: plan.boundaryId,
        viewport: plan.viewport,
        presetType: plan.presetType,
        safeArea: plan.safeArea,
        html: plan.html,
        markMeta,
        brandFonts,
        hasSerifBrand,
        accentTokens,
        failedFontAssets
      })
    )
    .digest('hex');
}

function setCachedResult(key: string, value: CachedTargetEvaluation): void {
  if (auditResultCache.size >= MAX_AUDIT_CACHE_ENTRIES) {
    const oldest = auditResultCache.keys().next().value;
    if (oldest !== undefined) auditResultCache.delete(oldest);
  }
  auditResultCache.set(key, value);
}

/**
 * Runs deterministic Chromium rendered layout, contrast, touch-target, font, and brand audits
 * across declared screen review conditions and multi-width + stress reusable specimens.
 */
export async function runRenderedAudit(
  bundle: BlueprintProjectBundle,
  options: { boundary?: string; signal?: AbortSignal; pool?: SharedBrowserPool } = {}
): Promise<RenderedAuditReport> {
  const { boundary, signal, pool = sharedBrowserPool } = options;
  throwIfAborted(signal);

  let boundaryFilter: { kind: string; id: string } | undefined;
  if (boundary !== undefined) {
    const selector = parseBoundarySelector(boundary);
    showBoundary(bundle, selector);
    boundaryFilter = selector;
  }

  const linked = linkAuditAssets(bundle);
  const failedFontAssets = await probeProjectFontAssets(bundle, pool, signal);
  const brandFonts: RenderedBrandFontDecl[] = (bundle.brand?.fonts ?? []).map(font => ({
    family: font.family,
    source: font.source,
    assets: font.assets
  }));
  const hasSerifBrand = hasDeclaredSerifFont(bundle);
  const accentColorTokens = collectAccentColorTokens(bundle);
  const markMeta: MarkMetadataArg[] = (bundle.brand?.marks ?? []).map((mark: BrandMark) => ({
    id: mark.id,
    minimumSize: mark.minimumSize ? { px: mark.minimumSize.px, axis: mark.minimumSize.axis } : undefined,
    clearSpace: mark.clearSpace ? { ratio: mark.clearSpace.ratio, basis: mark.clearSpace.basis } : undefined
  }));

  // Obtain serverOrigin + bearerPrefix via a lightweight pool acquisition and register assets once.
  let serverOrigin = '';
  let bearerPrefix = '';
  await pool.withPage(
    { width: 320, height: 120 },
    async handle => {
      serverOrigin = handle.serverOrigin;
      bearerPrefix = handle.bearerPrefix;
      handle.registerAssets(linked.assetsBySha);
    },
    signal
  );

  const plans = buildTargetPlans(bundle, linked.bundle, serverOrigin, bearerPrefix, boundaryFilter);
  const targetReports = Array.from<RenderedAuditTargetReport | undefined>({ length: plans.length });
  let cacheHits = 0;

  const pendingIndices: Array<{ index: number; cacheKey: string }> = [];
  for (let i = 0; i < plans.length; i += 1) {
    const plan = plans[i];
    const cacheKey = makeCacheKey(plan, markMeta, brandFonts, hasSerifBrand, accentColorTokens, failedFontAssets);
    const cached = auditResultCache.get(cacheKey);
    if (cached) {
      cacheHits += 1;
      targetReports[i] = {
        targetKind: plan.targetKind,
        boundaryId: plan.boundaryId,
        localId: plan.localId,
        conditionId: plan.conditionId,
        viewport: plan.viewport,
        presetType: plan.presetType,
        state: plan.state,
        ...(plan.variant ? { variant: plan.variant } : {}),
        ...(plan.size ? { size: plan.size } : {}),
        ...(plan.stressVariant ? { stressVariant: plan.stressVariant } : {}),
        errors: cached.errors,
        advisories: cached.advisories,
        stressFindings: cached.stressFindings
      };
    } else {
      pendingIndices.push({ index: i, cacheKey });
    }
  }

  const concurrency = Math.min(4, Math.max(1, pendingIndices.length));
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    while (cursor < pendingIndices.length) {
      throwIfAborted(signal);
      const job = pendingIndices[cursor];
      cursor += 1;
      const plan = plans[job.index];

      const evaluated = await pool.withPage(
        plan.viewport,
        async handle => {
          const doc = handle.registerDocument(plan.html);
          try {
            handle.resetNetworkViolations();
            await withAbort(handle.page.goto(doc.url, { waitUntil: 'load' }), signal);
            handle.assertCleanNetwork(doc.url);
            await withAbort(waitForPrototypeCaptureReadiness(handle.page, { assetRefs: linked.refsByPath }), signal);
            handle.assertCleanNetwork(doc.url);

            const extracted = await withAbort(
              handle.page.evaluate(extractDomSnapshotInPage, {
                markMeta,
                viewportWidth: plan.viewport.width,
                viewportHeight: plan.viewport.height
              }),
              signal
            );

            await withAbort(
              queryPlatformFonts(handle, extracted.fontProbeIds, extracted.snapshot.textRuns),
              signal
            );

            // Clean up audit marker attribute before Pass-A/Pass-B screenshots.
            await withAbort(
              handle.page.evaluate(() => {
                for (const el of Array.from(document.querySelectorAll('[data-bp-font-id]'))) {
                  el.removeAttribute('data-bp-font-id');
                }
              }),
              signal
            );

            let passA: DecodedPng | undefined;
            if (extracted.needsPassA || (accentColorTokens.length > 0 && !plan.stressVariant)) {
              passA = await capturePassPng(handle.page, signal);
            }

            let passB: DecodedPng | undefined;
            if (extracted.needsPassB) {
              await withAbort(
                handle.page.evaluate(() => {
                  const style = document.createElement('style');
                  style.id = '__bp_audit_pass_b';
                  style.textContent =
                    '*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;}[data-bp-bg-clip-text]{background:none!important;}';
                  document.head.append(style);
                }),
                signal
              );
              try {
                passB = await capturePassPng(handle.page, signal);
              } finally {
                await handle.page
                  .evaluate(() => {
                    document.getElementById('__bp_audit_pass_b')?.remove();
                  })
                  .catch(() => undefined);
              }
            }

            const fullSnapshot: RenderedAuditSnapshot = {
              ...extracted.snapshot,
              targetKind: plan.targetKind,
              boundaryId: plan.boundaryId,
              presetType: plan.presetType,
              viewport: plan.viewport,
              safeArea: plan.safeArea,
              failedFontAssets,
              brandFonts,
              hasDeclaredSerifBrandFont: hasSerifBrand,
              accentColorTokens
            };
            return evaluateRenderedAudit(fullSnapshot, { passA, passB });
          } finally {
            doc.release();
          }
        },
        signal
      );

      const result: CachedTargetEvaluation = plan.stressVariant
        ? { errors: [], advisories: evaluated.advisories, stressFindings: evaluated.errors }
        : { errors: evaluated.errors, advisories: evaluated.advisories, stressFindings: [] };

      setCachedResult(job.cacheKey, result);
      targetReports[job.index] = {
        targetKind: plan.targetKind,
        boundaryId: plan.boundaryId,
        localId: plan.localId,
        conditionId: plan.conditionId,
        viewport: plan.viewport,
        presetType: plan.presetType,
        state: plan.state,
        ...(plan.variant ? { variant: plan.variant } : {}),
        ...(plan.size ? { size: plan.size } : {}),
        ...(plan.stressVariant ? { stressVariant: plan.stressVariant } : {}),
        ...result
      };
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

  const targets = targetReports.filter((item): item is RenderedAuditTargetReport => item !== undefined);
  const errors = targets.flatMap(t => t.errors);
  const advisories = targets.flatMap(t => t.advisories);
  const stressFindings = targets.flatMap(t => t.stressFindings);

  return {
    ok: errors.length === 0,
    projectId: bundle.manifest.project.id,
    targetsAudited: targets.length,
    cacheHits,
    errors,
    advisories,
    stressFindings,
    targets
  };
}
