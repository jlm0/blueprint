import { compositeRgb, parseColorWithAlpha, parseOpaqueColor, parseOpacityPercent, relativeLuminance } from './color';
import type { BlueprintProjectBundle, PrototypeAsset } from './types';

export interface ContrastIssue {
  groupId: string;
  foreground: { styleRef: string; value: string };
  background: { styleRef: string; value: string };
  ratio: number;
  minimum: number;
  query?: string;
}

interface TokenEntry {
  groupId: string;
  value: string;
  media: ReadonlyMap<string, string>;
}

export const colorRolePairs: ReadonlyArray<{ foreground: string; background: string; minimum: number }> = [
  { foreground: '--app-color-foreground', background: '--app-color-background', minimum: 4.5 },
  { foreground: '--app-color-foreground', background: '--app-color-surface', minimum: 4.5 },
  { foreground: '--app-color-muted', background: '--app-color-surface', minimum: 4.5 },
  { foreground: '--app-color-on-primary', background: '--app-color-primary', minimum: 4.5 },
  { foreground: '--app-color-on-secondary', background: '--app-color-secondary', minimum: 4.5 },
  { foreground: '--app-color-on-destructive', background: '--app-color-destructive', minimum: 4.5 },
  { foreground: '--app-color-focus-ring', background: '--app-color-background', minimum: 3 }
];

function mediaValue(entry: TokenEntry, query: string | undefined): string {
  return query === undefined ? entry.value : entry.media.get(query) ?? entry.value;
}

/**
 * Resolves the effective sRGB channels of a background role token, compositing translucent
 * `--app-color-surface` values (or `--app-surface-opacity` < 100%) over `--app-color-background`.
 */
export function resolveBackgroundContrastRgb(
  styleRef: string,
  backgroundValue: string,
  surfaceOpacityValue: string | undefined,
  canvasBackgroundValue: string | undefined,
  lookup?: (name: string) => string | undefined
): { rgb: [number, number, number]; displayValue: string } | undefined {
  if (styleRef !== '--app-color-surface') {
    const rgb = parseOpaqueColor(backgroundValue, lookup);
    return rgb ? { rgb, displayValue: backgroundValue } : undefined;
  }
  const parsed = parseColorWithAlpha(backgroundValue, lookup);
  if (!parsed) return undefined;
  const opacityFactor = surfaceOpacityValue === undefined ? 1 : (parseOpacityPercent(surfaceOpacityValue) ?? 1);
  const effectiveAlpha = parsed.alpha * opacityFactor;
  if (effectiveAlpha >= 1) {
    return { rgb: parsed.rgb, displayValue: backgroundValue };
  }
  const canvasRgb = canvasBackgroundValue ? parseOpaqueColor(canvasBackgroundValue, lookup) : undefined;
  if (!canvasRgb) return undefined;
  const opacityLabel = surfaceOpacityValue !== undefined && opacityFactor < 1 ? ` @ ${surfaceOpacityValue.trim()}` : '';
  return {
    rgb: compositeRgb(parsed.rgb, effectiveAlpha, canvasRgb),
    displayValue: `${backgroundValue}${opacityLabel} over ${canvasBackgroundValue}`
  };
}

/**
 * Checks the declared text-on-fill color role pairs against WCAG 2 contrast minimums, with the base values and under each
 * media query that either token of a pair lists. Under a query, a token without a value for it keeps its base value.
 * Translucent `--app-color-surface` values composite over `--app-color-background`; other translucent or non-literal colors are skipped.
 */
export function lintColorContrast(bundle: BlueprintProjectBundle<PrototypeAsset>): ContrastIssue[] {
  const colors = new Map<string, TokenEntry>();
  const allTokens = new Map<string, TokenEntry>();
  let surfaceOpacity: TokenEntry | undefined;
  for (const group of bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      const entries = (Array.isArray(token.media) ? token.media : []).filter(entry => typeof entry?.query === 'string' && typeof entry.value === 'string');
      const media = new Map(entries.map(entry => [entry.query.trim(), entry.value]));
      const tokenEntry = { groupId: group.id, value: token.value, media };
      allTokens.set(token.styleRef, tokenEntry);
      if (token.type === 'color') {
        colors.set(token.styleRef, tokenEntry);
      } else if (token.styleRef === '--app-surface-opacity') {
        surfaceOpacity = tokenEntry;
      }
    }
  }
  const lookupFor = (query: string | undefined) => (name: string): string | undefined => {
    const entry = allTokens.get(name);
    return entry ? mediaValue(entry, query) : undefined;
  };
  const canvasEntry = colors.get('--app-color-background');
  const issues: ContrastIssue[] = [];
  for (const pair of colorRolePairs) {
    const foreground = colors.get(pair.foreground);
    const background = colors.get(pair.background);
    if (!foreground || !background) continue;
    const queries = new Set([
      ...foreground.media.keys(),
      ...background.media.keys(),
      ...(pair.background === '--app-color-surface' && surfaceOpacity ? surfaceOpacity.media.keys() : []),
      ...(pair.background === '--app-color-surface' && canvasEntry ? canvasEntry.media.keys() : [])
    ]);
    for (const query of [undefined, ...queries]) {
      const lookup = lookupFor(query);
      const foregroundValue = mediaValue(foreground, query);
      const backgroundValue = mediaValue(background, query);
      const foregroundRgb = parseOpaqueColor(foregroundValue, lookup);
      if (!foregroundRgb) continue;
      const surfaceOpacityValue = pair.background === '--app-color-surface' && surfaceOpacity ? mediaValue(surfaceOpacity, query) : undefined;
      const canvasValue = pair.background === '--app-color-surface' && canvasEntry ? mediaValue(canvasEntry, query) : undefined;
      const resolvedBg = resolveBackgroundContrastRgb(pair.background, backgroundValue, surfaceOpacityValue, canvasValue, lookup);
      if (!resolvedBg) continue;
      const ratio = contrastRatio(foregroundRgb, resolvedBg.rgb);
      if (ratio >= pair.minimum) continue;
      issues.push({
        groupId: foreground.groupId,
        foreground: { styleRef: pair.foreground, value: foregroundValue },
        background: { styleRef: pair.background, value: resolvedBg.displayValue },
        ratio: Math.floor(ratio * 100) / 100,
        minimum: pair.minimum,
        ...(query === undefined ? {} : { query })
      });
    }
  }
  return issues;
}

export function contrastMessage(issue: ContrastIssue): string {
  const use = issue.minimum === 3 ? 'a focus indicator' : 'text';
  const { foreground, background, query } = issue;
  const pair = `${foreground.styleRef} (${foreground.value}) on ${background.styleRef} (${background.value})`;
  if (query === undefined) {
    return `${pair} has contrast ${issue.ratio}:1; ${use} needs at least ${issue.minimum}:1. Fix: change the value of ${foreground.styleRef} or ${background.styleRef} in tokens.json until the pair reaches ${issue.minimum}:1.`;
  }
  return `${pair} under the media query "${query}" has contrast ${issue.ratio}:1; ${use} needs at least ${issue.minimum}:1. Fix: change the media value of ${foreground.styleRef} or ${background.styleRef} for "${query}" in tokens.json, or add one, until the pair reaches ${issue.minimum}:1.`;
}

export function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}
