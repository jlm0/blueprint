import { boundaryId } from './address';
import { listCssDeclarations, readCssVariables, readPaintValue } from './css';
import { collectDuplicationHygiene } from './duplication-hygiene';
import { listOpenTags, listSvgTags } from './markup';
import { isGovernedStyleDeclaration, type StyleBoundaryScope } from './style-lint';
import { SVG_PAINT_ATTRIBUTES } from './style-rules';
import type { BlueprintProjectBundle, PrototypeAsset } from './types';

export type FoundationHygieneRuleId = 'high-exception-density' | 'unused-token' | 'single-use-token' | 'repeated-screen-markup';
export type FoundationHygieneKind = 'primitive' | 'component' | 'screen' | 'token-group';

export interface FoundationHygieneAdvisory {
  boundaryId: string;
  kind: FoundationHygieneKind;
  localId: string;
  rule: FoundationHygieneRuleId;
  location: string;
  subject: string;
  count: number;
  total?: number;
  ratio?: number;
  message: string;
}

export const REUSABLE_EXCEPTION_COUNT_THRESHOLD = 2;
export const SCREEN_EXCEPTION_COUNT_THRESHOLD = 5;
export const SCREEN_DENSITY_MIN_COUNT = 3;
export const SCREEN_EXCEPTION_DENSITY_THRESHOLD = 0.25;

interface TokenCatalogEntry {
  groupId: string;
  id: string;
  styleRef: string;
  value: string;
  mediaValues: string[];
}

interface TokenCatalog {
  entries: TokenCatalogEntry[];
  byStyleRef: Map<string, TokenCatalogEntry>;
  byQualifiedId: Map<string, string>;
}

const DERIVED_SURFACE_REFS = [
  '--app-color-surface-2',
  '--app-color-surface-3',
  '--app-color-surface-4',
  '--app-color-surface-5',
  '--app-color-surface-6'
] as const;

/**
 * Non-blocking foundation hygiene advisories: flags boundaries accumulating local exceptions
 * alongside unused or single-use tokens in tokens.json.
 */
export function collectFoundationHygiene(bundle: BlueprintProjectBundle<PrototypeAsset>): FoundationHygieneAdvisory[] {
  const projectId = typeof bundle?.manifest?.project?.id === 'string' ? bundle.manifest.project.id : '';
  const sources = isRecordObject(bundle?.prototypeSourceContents) ? bundle.prototypeSourceContents : {};
  const advisories: FoundationHygieneAdvisory[] = [];

  collectExceptionDensityAdvisories(bundle, projectId, sources, advisories);
  collectTokenUsageAdvisories(bundle, projectId, sources, advisories);
  advisories.push(...collectDuplicationHygiene(bundle));

  return advisories;
}

function collectExceptionDensityAdvisories(
  bundle: BlueprintProjectBundle<PrototypeAsset>,
  projectId: string,
  sources: Readonly<Record<string, string>>,
  advisories: FoundationHygieneAdvisory[]
): void {
  const boundaryGroups: Array<{ scope: Exclude<StyleBoundaryScope, 'base'>; items: unknown }> = [
    { scope: 'primitive', items: bundle?.primitives?.primitives },
    { scope: 'component', items: bundle?.components?.components },
    { scope: 'screen', items: bundle?.screens?.screens }
  ];

  for (const { scope, items } of boundaryGroups) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!isRecordObject(item) || typeof item.id !== 'string' || !item.id) continue;
      const prototype = isRecordObject(item.prototype) ? item.prototype : undefined;
      const exceptionCount = Array.isArray(prototype?.localValueExceptions) ? prototype.localValueExceptions.length : 0;
      if (exceptionCount === 0) continue;

      const styles = Array.isArray(prototype?.styles)
        ? [...new Set(prototype.styles.filter((ref): ref is string => typeof ref === 'string' && ref.length > 0))]
        : [];
      let governedCount = 0;
      for (const styleRef of styles) {
        const css = sources[styleRef];
        if (typeof css !== 'string') continue;
        for (const declaration of listCssDeclarations(css)) {
          if (isGovernedStyleDeclaration(declaration, scope)) governedCount += 1;
        }
      }

      const rawRatio = governedCount > 0 ? exceptionCount / governedCount : 1;
      const ratio = Math.round(rawRatio * 100) / 100;
      const flagged = scope === 'screen'
        ? exceptionCount >= SCREEN_EXCEPTION_COUNT_THRESHOLD || (exceptionCount >= SCREEN_DENSITY_MIN_COUNT && rawRatio >= SCREEN_EXCEPTION_DENSITY_THRESHOLD)
        : exceptionCount >= REUSABLE_EXCEPTION_COUNT_THRESHOLD;
      if (!flagged) continue;

      const pct = Math.round(rawRatio * 100);
      const countWord = exceptionCount === 1 ? '1 localValueExceptions entry' : `${exceptionCount} localValueExceptions entries`;
      advisories.push({
        boundaryId: boundaryId(projectId, scope, item.id),
        kind: scope,
        localId: item.id,
        rule: 'high-exception-density',
        location: 'prototype.localValueExceptions',
        subject: `${scope}.${item.id}`,
        count: exceptionCount,
        total: governedCount,
        ratio,
        message:
          `${scope}.${item.id} declares ${countWord} across ${governedCount} governed declarations (${pct}%), indicating exception drift. ` +
          `Promote recurring values to shared tokens in tokens.json, express derivatives via calc()/color-mix(), or move overrides into reusable variants.`
      });
    }
  }
}

function collectTokenUsageAdvisories(
  bundle: BlueprintProjectBundle<PrototypeAsset>,
  projectId: string,
  sources: Readonly<Record<string, string>>,
  advisories: FoundationHygieneAdvisory[]
): void {
  const catalog = buildTokenCatalog(bundle);
  if (catalog.entries.length === 0) return;

  const directUses = countDirectTokenUses(bundle, catalog, sources);
  const tokenDeps = buildTokenDependencies(catalog);
  const effectiveUses = propagateTokenUses(catalog.entries, directUses, tokenDeps);

  for (const entry of catalog.entries) {
    const count = effectiveUses.get(entry.styleRef) ?? 0;
    if (count === 0) {
      advisories.push({
        boundaryId: boundaryId(projectId, 'token-group', entry.groupId),
        kind: 'token-group',
        localId: entry.groupId,
        rule: 'unused-token',
        location: 'tokens.json',
        subject: entry.styleRef,
        count: 0,
        message:
          `Token ${entry.styleRef} has 0 references across canonical prototypes and derived tokens. ` +
          `Reference it where intended or remove dead tokens from tokens.json to keep foundations minimal.`
      });
    } else if (count === 1) {
      advisories.push({
        boundaryId: boundaryId(projectId, 'token-group', entry.groupId),
        kind: 'token-group',
        localId: entry.groupId,
        rule: 'single-use-token',
        location: 'tokens.json',
        subject: entry.styleRef,
        count: 1,
        message:
          `Token ${entry.styleRef} is used only 1 time across canonical prototypes. ` +
          `Reuse it across related surfaces or replace one-off tokens with an existing foundation token or token math expression.`
      });
    }
  }
}

function buildTokenCatalog(bundle: BlueprintProjectBundle<PrototypeAsset>): TokenCatalog {
  const entries: TokenCatalogEntry[] = [];
  const byStyleRef = new Map<string, TokenCatalogEntry>();
  const byQualifiedId = new Map<string, string>();

  const groups = bundle?.tokens?.tokenGroups;
  if (!Array.isArray(groups)) return { entries, byStyleRef, byQualifiedId };

  for (const group of groups) {
    if (!isRecordObject(group) || typeof group.id !== 'string' || !Array.isArray(group.tokens)) continue;
    for (const token of group.tokens) {
      if (!isRecordObject(token) || typeof token.id !== 'string' || typeof token.styleRef !== 'string' || !token.styleRef) continue;
      const value = typeof token.value === 'string' ? token.value : '';
      const mediaValues = Array.isArray(token.media)
        ? token.media.flatMap(entry => (isRecordObject(entry) && typeof entry.value === 'string' ? [entry.value] : []))
        : [];
      const catalogEntry: TokenCatalogEntry = {
        groupId: group.id,
        id: token.id,
        styleRef: token.styleRef,
        value,
        mediaValues
      };
      entries.push(catalogEntry);
      if (!byStyleRef.has(token.styleRef)) byStyleRef.set(token.styleRef, catalogEntry);
      const qualified = `${group.id}.${token.id}`;
      if (!byQualifiedId.has(qualified)) byQualifiedId.set(qualified, token.styleRef);
    }
  }

  return { entries, byStyleRef, byQualifiedId };
}

function countDirectTokenUses(
  bundle: BlueprintProjectBundle<PrototypeAsset>,
  catalog: TokenCatalog,
  sources: Readonly<Record<string, string>>
): Map<string, number> {
  const counts = new Map<string, number>();
  const increment = (styleRef: string | undefined, amount = 1): void => {
    if (!styleRef || !catalog.byStyleRef.has(styleRef)) return;
    counts.set(styleRef, (counts.get(styleRef) ?? 0) + amount);
  };
  const incrementQualified = (qualifiedId: unknown): void => {
    if (typeof qualifiedId !== 'string') return;
    increment(catalog.byQualifiedId.get(qualifiedId.trim()));
  };

  const primitives = Array.isArray(bundle?.primitives?.primitives) ? bundle.primitives.primitives : [];
  const components = Array.isArray(bundle?.components?.components) ? bundle.components.components : [];
  const screens = Array.isArray(bundle?.screens?.screens) ? bundle.screens.screens : [];
  const allBoundaries = [...primitives, ...components, ...screens];

  const styleRefs = new Set<string>();
  const sourceRefs = new Set<string>();

  for (const item of allBoundaries) {
    if (!isRecordObject(item)) continue;
    const prototype = isRecordObject(item.prototype) ? item.prototype : undefined;
    if (typeof prototype?.source === 'string' && prototype.source) sourceRefs.add(prototype.source);
    if (Array.isArray(prototype?.styles)) {
      for (const ref of prototype.styles) {
        if (typeof ref === 'string' && ref) styleRefs.add(ref);
      }
    }
  }

  const baseSheet = bundle?.manifest?.baseSheet;
  const hasBaseSheet = typeof baseSheet === 'string' && baseSheet.trim().length > 0;
  if (hasBaseSheet) styleRefs.add(baseSheet);

  for (const styleRef of styleRefs) {
    const css = sources[styleRef];
    if (typeof css !== 'string') continue;
    for (const declaration of listCssDeclarations(css)) {
      if (declaration.inFontFace) continue;
      for (const variable of declaration.variables) increment(variable);
    }
  }

  for (const sourceRef of sourceRefs) {
    const html = sources[sourceRef];
    if (typeof html !== 'string') continue;
    for (const tag of listSvgTags(html)) {
      for (const attr of tag.attributes) {
        if (!attr.hasValue || !SVG_PAINT_ATTRIBUTES.has(attr.name)) continue;
        for (const variable of readPaintValue(attr.value).variables) increment(variable);
      }
    }
    for (const tag of listOpenTags(html)) {
      if (tag.name !== 'blueprint-use') continue;
      for (const attr of tag.attributes) {
        if (attr.hasValue && attr.name.startsWith('param-')) incrementQualified(attr.value);
      }
    }
  }

  if (Array.isArray(bundle?.brand?.marks)) {
    for (const mark of bundle.brand.marks) {
      if (!isRecordObject(mark) || !Array.isArray(mark.variants)) continue;
      for (const variant of mark.variants) {
        if (!isRecordObject(variant)) continue;
        incrementQualified(variant.background);
        incrementQualified(variant.foreground);
        incrementQualified(variant.accent);
      }
    }
  }

  for (const reusable of [...primitives, ...components]) {
    if (!isRecordObject(reusable) || !isRecordObject(reusable.variants) || !Array.isArray(reusable.variants.values)) continue;
    for (const variant of reusable.variants.values) {
      if (isRecordObject(variant) && typeof variant.canvas === 'string') incrementQualified(variant.canvas);
    }
  }

  // Implicit compiler usage when no baseSheet replaces default document styles.
  if (!hasBaseSheet) {
    increment('--app-color-background');
    increment('--app-color-foreground');
    if (catalog.byStyleRef.has('--app-font-body')) increment('--app-font-body');
    else increment('--app-font-sans');
  }

  // Compiler uses --app-surface-depth-step to derive omitted surface-2..6 tokens.
  if (catalog.byStyleRef.has('--app-color-surface') && catalog.byStyleRef.has('--app-surface-depth-step')) {
    const derivedLevels = DERIVED_SURFACE_REFS.filter(ref => !catalog.byStyleRef.has(ref)).length;
    if (derivedLevels > 0) increment('--app-surface-depth-step', derivedLevels);
  }

  return counts;
}

function buildTokenDependencies(catalog: TokenCatalog): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  for (const entry of catalog.entries) {
    const referenced = new Set<string>();
    for (const expr of [entry.value, ...entry.mediaValues]) {
      for (const variable of readCssVariables(expr)) {
        if (variable !== entry.styleRef && catalog.byStyleRef.has(variable)) {
          referenced.add(variable);
        }
      }
    }
    if (referenced.size > 0) deps.set(entry.styleRef, referenced);
  }
  return deps;
}

function propagateTokenUses(
  entries: readonly TokenCatalogEntry[],
  directUses: ReadonlyMap<string, number>,
  deps: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, number> {
  const effective = new Map<string, number>(directUses);
  for (const entry of entries) {
    const direct = directUses.get(entry.styleRef) ?? 0;
    if (direct === 0) continue;
    const visited = new Set<string>([entry.styleRef]);
    const queue: string[] = [...(deps.get(entry.styleRef) ?? [])];
    while (queue.length > 0) {
      const next = queue.pop()!;
      if (visited.has(next)) continue;
      visited.add(next);
      effective.set(next, (effective.get(next) ?? 0) + direct);
      const downstream = deps.get(next);
      if (downstream) {
        for (const dep of downstream) {
          if (!visited.has(dep)) queue.push(dep);
        }
      }
    }
  }
  return effective;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
