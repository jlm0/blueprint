import { parseOpaqueColor, relativeLuminance } from './color';
import type { BlueprintProjectBundle, PrototypeAsset } from './types';

export interface ContrastIssue {
  groupId: string;
  foreground: { styleRef: string; value: string };
  background: { styleRef: string; value: string };
  ratio: number;
  minimum: number;
  query?: string;
}

interface ColorToken {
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

/**
 * Checks the declared text-on-fill color role pairs against WCAG 2 contrast minimums, with the base values and under each
 * media query that either token of a pair lists. Under a query, a token without a value for it keeps its base value.
 * Pairs with a missing, translucent, or non-literal color are skipped.
 */
export function lintColorContrast(bundle: BlueprintProjectBundle<PrototypeAsset>): ContrastIssue[] {
  const colors = new Map<string, ColorToken>();
  for (const group of bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      if (token.type !== 'color') continue;
      const entries = (Array.isArray(token.media) ? token.media : []).filter(entry => typeof entry?.query === 'string' && typeof entry.value === 'string');
      const media = new Map(entries.map(entry => [entry.query.trim(), entry.value]));
      colors.set(token.styleRef, { groupId: group.id, value: token.value, media });
    }
  }
  const issues: ContrastIssue[] = [];
  for (const pair of colorRolePairs) {
    const foreground = colors.get(pair.foreground);
    const background = colors.get(pair.background);
    if (!foreground || !background) continue;
    const queries = new Set([...foreground.media.keys(), ...background.media.keys()]);
    for (const query of [undefined, ...queries]) {
      const foregroundValue = query === undefined ? foreground.value : foreground.media.get(query) ?? foreground.value;
      const backgroundValue = query === undefined ? background.value : background.media.get(query) ?? background.value;
      const foregroundRgb = parseOpaqueColor(foregroundValue);
      const backgroundRgb = parseOpaqueColor(backgroundValue);
      if (!foregroundRgb || !backgroundRgb) continue;
      const ratio = contrastRatio(foregroundRgb, backgroundRgb);
      if (ratio >= pair.minimum) continue;
      issues.push({
        groupId: foreground.groupId,
        foreground: { styleRef: pair.foreground, value: foregroundValue },
        background: { styleRef: pair.background, value: backgroundValue },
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
