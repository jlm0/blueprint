import {
  LIGHT_SURFACE_THRESHOLD,
  oklabDistance,
  resolveColor,
  type ResolvedColor
} from './color';
import { parseCssLengthPx, readFontMetrics } from './css';
import type { BlueprintProjectBundle, DesignToken, PrototypeAsset } from './types';

export type FoundationRuleId = 'scale-monotonicity' | 'typography-line-height' | 'surface-progression';

export const TYPOGRAPHY_TIERS = [
  'display',
  'title',
  'heading',
  'subheading',
  'body',
  'caption',
  'micro'
] as const;

export type TypographyTier = (typeof TYPOGRAPHY_TIERS)[number];

export const TYPOGRAPHY_LINE_HEIGHT_RANGES: Record<TypographyTier, { min: number; max: number }> = {
  display: { min: 0.9, max: 1.45 },
  title: { min: 1.0, max: 1.55 },
  heading: { min: 1.05, max: 1.6 },
  subheading: { min: 1.15, max: 1.7 },
  body: { min: 1.3, max: 2.0 },
  caption: { min: 1.2, max: 1.8 },
  micro: { min: 1.1, max: 1.75 }
};

export interface FoundationCraftIssue {
  ruleId: FoundationRuleId;
  groupId: string;
  pathSuffix: string;
  message: string;
  fix: string;
}

interface TokenEntry {
  groupId: string;
  token: DesignToken;
  media: Map<string, string>;
}

const TSHIRT_ORDER: ReadonlyMap<string, number> = new Map([
  ['2xs', 0],
  ['xxs', 0],
  ['xs', 1],
  ['sm', 2],
  ['md', 3],
  ['lg', 4],
  ['xl', 5],
  ['2xl', 6],
  ['xxl', 6],
  ['3xl', 7],
  ['xxxl', 7]
]);

const SCALE_TOKEN_TYPES: ReadonlySet<DesignToken['type']> = new Set([
  'space',
  'radius',
  'stroke',
  'size',
  'typography'
]);

const TIER_ALIASES: ReadonlyMap<string, TypographyTier> = new Map([
  ['display', 'display'],
  ['hero', 'display'],
  ['kpi', 'display'],
  ['metric', 'display'],
  ['stat', 'display'],
  ['title', 'title'],
  ['headline', 'title'],
  ['heading', 'heading'],
  ['h1', 'heading'],
  ['h2', 'heading'],
  ['h3', 'heading'],
  ['h4', 'heading'],
  ['section', 'heading'],
  ['subheading', 'subheading'],
  ['subtitle', 'subheading'],
  ['lead', 'subheading'],
  ['h5', 'subheading'],
  ['h6', 'subheading'],
  ['body', 'body'],
  ['paragraph', 'body'],
  ['prose', 'body'],
  ['copy', 'body'],
  ['text', 'body'],
  ['caption', 'caption'],
  ['label', 'caption'],
  ['helper', 'caption'],
  ['hint', 'caption'],
  ['meta', 'caption'],
  ['micro', 'micro'],
  ['overline', 'micro'],
  ['eyebrow', 'micro'],
  ['badge', 'micro'],
  ['tag', 'micro']
]);

const MIN_OKLAB_SURFACE_DISTANCE = 0.005;
const NUMERIC_SCALE_ID = /^(?:(.*)-)?(\d+)$/;
const TSHIRT_SCALE_ID = /^(?:(.*)-)?(3xl|xxxl|2xl|xxl|xl|lg|md|sm|xs|2xs|xxs)$/i;
const SURFACE_LEVEL_STYLE_REF = /^--app-color-surface(?:-([2-6]))?$/;

/** Collects mathematical craft guardrail issues without enforcing rigid power-law scale ratios. */
export function lintFoundationCraft(bundle: BlueprintProjectBundle<PrototypeAsset>): FoundationCraftIssue[] {
  return [
    ...lintScaleMonotonicity(bundle),
    ...lintTypographyLineHeights(bundle),
    ...lintSurfaceProgression(bundle)
  ];
}

/** Formats a foundation craft diagnostic with its specific Fix instruction for validation and readiness callers. */
export function foundationCraftMessage(issue: FoundationCraftIssue): string {
  const prefix = issue.message.includes('Fix:') ? issue.message.slice(0, issue.message.indexOf(' Fix:')) : issue.message;
  return `${prefix} Fix: ${issue.fix}`;
}

/** Validates that ordered numeric or t-shirt scales step monotonically without inversions. */
export function lintScaleMonotonicity(bundle: BlueprintProjectBundle<PrototypeAsset>): FoundationCraftIssue[] {
  const { byStyleRef } = collectTokenEntries(bundle);
  const buckets = new Map<string, Array<{ groupId: string; order: number; entry: TokenEntry }>>();

  for (const group of bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      if (!SCALE_TOKEN_TYPES.has(token.type)) continue;
      const scaleKey = classifyScaleToken(token.id);
      if (!scaleKey) continue;
      const entry = byStyleRef.get(token.styleRef);
      if (!entry) continue;
      const bucketId = `${group.id}:${token.type}:${scaleKey.series}`;
      const list = buckets.get(bucketId) ?? [];
      list.push({ groupId: group.id, order: scaleKey.order, entry });
      buckets.set(bucketId, list);
    }
  }

  const issues: FoundationCraftIssue[] = [];
  for (const items of buckets.values()) {
    if (items.length < 2) continue;
    items.sort((a, b) => a.order - b.order);

    const queries = new Set<string>();
    for (const item of items) {
      for (const query of item.entry.media.keys()) queries.add(query);
    }

    for (const query of [undefined, ...queries]) {
      const lookup = lookupForQuery(byStyleRef, query);
      const resolvedSteps: Array<{ item: (typeof items)[number]; px: number; rawValue: string }> = [];
      for (const item of items) {
        if (query !== undefined && !item.entry.media.has(query)) {
          // Only compare consecutive media entries when adjacent steps both override for this query.
          if (resolvedSteps.length > 0) {
            checkAdjacentSteps(resolvedSteps, issues, query);
            resolvedSteps.length = 0;
          }
          continue;
        }
        const rawValue = query === undefined ? item.entry.token.value : (item.entry.media.get(query) as string);
        const px = readScaleLengthPx(item.entry.token.type, rawValue, lookup);
        if (px === undefined) {
          if (query !== undefined && resolvedSteps.length > 0) {
            checkAdjacentSteps(resolvedSteps, issues, query);
            resolvedSteps.length = 0;
          }
          continue;
        }
        resolvedSteps.push({ item, px, rawValue });
      }
      checkAdjacentSteps(resolvedSteps, issues, query);
    }
  }
  return issues;
}

/** Validates line heights against readable ranges per typographic tier. */
export function lintTypographyLineHeights(bundle: BlueprintProjectBundle<PrototypeAsset>): FoundationCraftIssue[] {
  const { byStyleRef, groupTokens } = collectTokenEntries(bundle);
  const issues: FoundationCraftIssue[] = [];

  for (const group of bundle.tokens.tokenGroups) {
    const tokensInGroup = groupTokens.get(group.id) ?? new Map<string, TokenEntry>();
    for (const token of group.tokens) {
      if (token.type !== 'typography') continue;
      if (/-(?:weight|tracking|case|size)$/i.test(token.id)) continue;
      const tier = classifyTypographyTier(token.id);
      if (!tier) continue;
      const entry = byStyleRef.get(token.styleRef);
      if (!entry) continue;
      const pairedSizeToken = resolvePairedSizeToken(token.id, tokensInGroup);
      const range = TYPOGRAPHY_LINE_HEIGHT_RANGES[tier];

      const queries = new Set<string>([
        ...entry.media.keys(),
        ...(pairedSizeToken ? pairedSizeToken.media.keys() : [])
      ]);

      for (const query of [undefined, ...queries]) {
        if (query !== undefined && !entry.media.has(query)) continue;
        const lookup = lookupForQuery(byStyleRef, query);
        const rawValue = query === undefined ? token.value : (entry.media.get(query) as string);
        const metrics = readFontMetrics(rawValue, lookup);
        let ratio = metrics.lineHeightRatio;
        if (ratio === undefined && pairedSizeToken && token.id.toLowerCase().endsWith('line-height')) {
          const sizeVal = query === undefined ? pairedSizeToken.token.value : (pairedSizeToken.media.get(query) ?? pairedSizeToken.token.value);
          const sizePx = readFontMetrics(sizeVal, lookup).fontSizePx;
          if (sizePx !== undefined && sizePx > 0) {
            const lhPx = parseCssLengthPx(rawValue, lookup);
            if (lhPx !== undefined) ratio = lhPx / sizePx;
          }
        }
        if (ratio === undefined) continue;
        if (ratio >= range.min && ratio <= range.max) continue;

        const rounded = Math.round(ratio * 100) / 100;
        const queryNote = query === undefined ? '' : ` under the media query "${query}"`;
        const fix = `set the line-height of ${token.styleRef} in tokens.json to a value between ${range.min} and ${range.max}.`;
        issues.push({
          ruleId: 'typography-line-height',
          groupId: group.id,
          pathSuffix: `typographyLineHeight.${token.styleRef}${query === undefined ? '' : `.media.${query}`}`,
          fix,
          message:
            `${token.styleRef} (${rawValue})${queryNote} has line-height ratio ${rounded} for the ${tier} tier; ` +
            `readable ${tier} text stays between ${range.min} and ${range.max}. ` +
            `Fix: ${fix}`
        });
      }
    }
  }
  return issues;
}

/** Validates that explicit surface-1..6 tokens step monotonically in perceptual OKLCH lightness. */
export function lintSurfaceProgression(bundle: BlueprintProjectBundle<PrototypeAsset>): FoundationCraftIssue[] {
  const { byStyleRef } = collectTokenEntries(bundle);
  const surfaceLevels: Array<{ level: number; entry: TokenEntry }> = [];
  for (const entry of byStyleRef.values()) {
    const match = SURFACE_LEVEL_STYLE_REF.exec(entry.token.styleRef);
    if (!match || entry.token.type !== 'color') continue;
    const level = match[1] ? Number(match[1]) : 1;
    surfaceLevels.push({ level, entry });
  }
  if (surfaceLevels.length < 2) return [];
  surfaceLevels.sort((a, b) => a.level - b.level);
  const baseLevel = surfaceLevels.find(item => item.level === 1);
  if (!baseLevel) return [];

  const stepEntry = byStyleRef.get('--app-surface-depth-step');
  const queries = new Set<string>();
  for (const { entry } of surfaceLevels) {
    for (const query of entry.media.keys()) queries.add(query);
  }
  if (stepEntry) {
    for (const query of stepEntry.media.keys()) queries.add(query);
  }

  const issues: FoundationCraftIssue[] = [];
  for (const query of [undefined, ...queries]) {
    const lookup = lookupForQuery(byStyleRef, query);
    const resolvedLevels: Array<{ level: number; entry: TokenEntry; rawValue: string; resolved: ResolvedColor }> = [];
    for (const item of surfaceLevels) {
      const rawValue = query === undefined ? item.entry.token.value : (item.entry.media.get(query) ?? item.entry.token.value);
      const resolved = resolveColor(rawValue, lookup);
      if (!resolved) continue;
      resolvedLevels.push({ level: item.level, entry: item.entry, rawValue, resolved });
    }
    if (resolvedLevels.length < 2 || resolvedLevels[0].level !== 1) continue;

    const isLight = resolvedLevels[0].resolved.oklch.l >= LIGHT_SURFACE_THRESHOLD;
    for (let index = 1; index < resolvedLevels.length; index += 1) {
      const prev = resolvedLevels[index - 1];
      const next = resolvedLevels[index];
      const prevL = Math.round(prev.resolved.oklch.l * 1000) / 1000;
      const nextL = Math.round(next.resolved.oklch.l * 1000) / 1000;
      const distance = oklabDistance(prev.resolved.oklch, next.resolved.oklch);
      const directionOk = isLight ? next.resolved.oklch.l < prev.resolved.oklch.l : next.resolved.oklch.l > prev.resolved.oklch.l;
      if (directionOk && distance >= MIN_OKLAB_SURFACE_DISTANCE) continue;

      const directionWord = isLight ? 'darker' : 'lighter';
      const stepHint = stepEntry
        ? `adjust ${stepEntry.token.styleRef} (${isLight ? 'negative, such as -0.021' : 'positive, such as 0.036'}) or update`
        : 'update';
      const queryNote = query === undefined ? '' : ` under the media query "${query}"`;
      const fix = `${stepHint} ${next.entry.token.styleRef} in tokens.json so nested surfaces separate cleanly in OKLCH lightness.`;
      issues.push({
        ruleId: 'surface-progression',
        groupId: next.entry.groupId,
        pathSuffix: `surfaceProgression.${next.entry.token.styleRef}${query === undefined ? '' : `.media.${query}`}`,
        fix,
        message:
          `${next.entry.token.styleRef} (OKLCH L ${nextL}) does not progress monotonically ${directionWord} from ${prev.entry.token.styleRef} (OKLCH L ${prevL})${queryNote}. ` +
          `Fix: ${fix}`
      });
    }
  }
  return issues;
}

function collectTokenEntries(bundle: BlueprintProjectBundle<PrototypeAsset>): {
  byStyleRef: Map<string, TokenEntry>;
  groupTokens: Map<string, Map<string, TokenEntry>>;
} {
  const byStyleRef = new Map<string, TokenEntry>();
  const groupTokens = new Map<string, Map<string, TokenEntry>>();
  for (const group of bundle.tokens.tokenGroups) {
    let inGroup = groupTokens.get(group.id);
    if (!inGroup) {
      inGroup = new Map();
      groupTokens.set(group.id, inGroup);
    }
    for (const token of group.tokens) {
      const entries = (Array.isArray(token.media) ? token.media : []).filter(
        entry => typeof entry?.query === 'string' && typeof entry.value === 'string'
      );
      const media = new Map(entries.map(entry => [entry.query.trim(), entry.value]));
      const tokenEntry: TokenEntry = { groupId: group.id, token, media };
      byStyleRef.set(token.styleRef, tokenEntry);
      inGroup.set(token.id, tokenEntry);
    }
  }
  return { byStyleRef, groupTokens };
}

function lookupForQuery(byStyleRef: ReadonlyMap<string, TokenEntry>, query: string | undefined): (name: string) => string | undefined {
  return (name: string): string | undefined => {
    const entry = byStyleRef.get(name);
    if (!entry) return undefined;
    return query === undefined ? entry.token.value : (entry.media.get(query) ?? entry.token.value);
  };
}

function classifyScaleToken(id: string): { series: string; order: number } | undefined {
  const numeric = NUMERIC_SCALE_ID.exec(id);
  if (numeric) {
    return { series: `num:${numeric[1] ?? ''}`, order: Number(numeric[2]) };
  }
  const tshirt = TSHIRT_SCALE_ID.exec(id);
  if (tshirt) {
    const rank = TSHIRT_ORDER.get(tshirt[2].toLowerCase());
    if (rank !== undefined) return { series: `tshirt:${tshirt[1] ?? ''}`, order: rank };
  }
  return undefined;
}

function readScaleLengthPx(
  type: DesignToken['type'],
  rawValue: string,
  lookup: (name: string) => string | undefined
): number | undefined {
  if (type === 'typography') {
    return readFontMetrics(rawValue, lookup).fontSizePx;
  }
  return parseCssLengthPx(rawValue, lookup);
}

function checkAdjacentSteps(
  resolvedSteps: ReadonlyArray<{ item: { groupId: string; entry: TokenEntry }; px: number; rawValue: string }>,
  issues: FoundationCraftIssue[],
  query: string | undefined
): void {
  for (let index = 1; index < resolvedSteps.length; index += 1) {
    const prev = resolvedSteps[index - 1];
    const next = resolvedSteps[index];
    if (next.px >= prev.px) continue;

    const prevPx = Math.round(prev.px * 100) / 100;
    const nextPx = Math.round(next.px * 100) / 100;
    const queryNote = query === undefined ? '' : ` under the media query "${query}"`;
    const fix = `increase ${next.item.entry.token.styleRef} or decrease ${prev.item.entry.token.styleRef} in tokens.json so the ordered scale stays monotonic.`;
    issues.push({
      ruleId: 'scale-monotonicity',
      groupId: next.item.groupId,
      pathSuffix: `scaleMonotonicity.${next.item.entry.token.styleRef}${query === undefined ? '' : `.media.${query}`}`,
      fix,
      message:
        `${next.item.entry.token.styleRef} (${next.rawValue}, ${nextPx}px) steps below ${prev.item.entry.token.styleRef} (${prev.rawValue}, ${prevPx}px)${queryNote}. ` +
        `Fix: ${fix}`
    });
  }
}

function classifyTypographyTier(id: string): TypographyTier | undefined {
  const cleaned = id.toLowerCase().replace(/-(?:size|line-height)$/, '');
  const segments = cleaned.split('-');
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const tier = TIER_ALIASES.get(segments[index]);
    if (tier) return tier;
  }
  return undefined;
}

function resolvePairedSizeToken(id: string, groupTokens: ReadonlyMap<string, TokenEntry>): TokenEntry | undefined {
  if (!id.toLowerCase().endsWith('-line-height')) return undefined;
  const stem = id.slice(0, -'-line-height'.length);
  return groupTokens.get(`${stem}-size`) ?? groupTokens.get(stem);
}
