import { countPhrase } from './count-phrase';
import { insertIntoCss, listCssSelectorStarts, rewriteCssAttributeSelectors, type CssCompound } from './css';
import { prototypeFileCopies } from './exploration';
import { deriveBrandFonts } from './font-rules';
import { attributeWithValue, elementCloseIndex, listMarkupTokens, listOpenTags, type OpenTag } from './markup';
import { asArray, asObject, isObject, parseJsonFile, serializeJson, stringList, type RawObject } from './raw-json';
import { compoundStartsAt, type BoundaryRoot } from './style-rules';
import type { BrandFont, LocalValueException } from './types';

export interface BoundarySources {
  kind: BoundaryRoot['kind'];
  id: string;
  source: string;
  styles: string[];
  exceptions: LocalValueException[];
}

interface CandidateSources extends BoundarySources {
  replaces: Array<[target: string, written: string]>;
}

export function currentJson(files: ReadonlyMap<string, string>, writes: ReadonlyMap<string, string>, file: string): RawObject {
  return asObject(JSON.parse(writes.get(file) ?? files.get(file) ?? '{}'));
}

function stylesheetTexts(files: ReadonlyMap<string, string>, writes: ReadonlyMap<string, string>): Map<string, string> {
  const texts = new Map<string, string>();
  for (const file of [...new Set([...files.keys(), ...writes.keys()])].sort()) {
    if (file.startsWith('prototype/') && file.endsWith('.css')) texts.set(file, writes.get(file) ?? files.get(file) ?? '');
  }
  return texts;
}

function readBrandFont(entry: unknown): BrandFont | undefined {
  if (typeof entry === 'string' && entry.trim()) return { family: entry.trim(), source: 'system', assets: [] };
  if (!isObject(entry) || typeof entry.family !== 'string' || !entry.family.trim()) return undefined;
  return { family: entry.family, source: entry.source === 'asset' ? 'asset' : 'system', assets: stringList(entry.assets) };
}

function typographyValues(tokens: RawObject): string[] {
  return asArray(tokens.tokenGroups).flatMap(group => asArray(asObject(group).tokens)).map(asObject)
    .filter(token => token.type === 'typography')
    .flatMap(token => [token.value, ...asArray(token.media).map(entry => asObject(entry).value)])
    .filter((value): value is string => typeof value === 'string');
}

/** Fills `fonts` in brand.json from the font tokens and the @font-face rules, and keeps each entry that it already holds. */
export function normalizeBrandFonts(files: ReadonlyMap<string, string>, writes: Map<string, string>, changes: string[]): void {
  if (!files.has('brand.json') && !writes.has('brand.json')) return;
  const brand = currentJson(files, writes, 'brand.json');
  const existing = asArray(brand.fonts).map(readBrandFont).filter((font): font is BrandFont => font !== undefined);
  const fonts = deriveBrandFonts(existing, typographyValues(currentJson(files, writes, 'tokens.json')), stylesheetTexts(files, writes));
  if (JSON.stringify(fonts) === JSON.stringify(brand.fonts)) return;
  const ordered: RawObject = {};
  for (const [key, value] of Object.entries(brand)) {
    if (key === 'fonts') continue;
    ordered[key] = value;
    if (key === 'marks') ordered.fonts = fonts;
  }
  ordered.fonts ??= fonts;
  writes.set('brand.json', serializeJson(ordered));
  changes.push(`brand.json: fonts now lists ${fonts.length} famil${fonts.length === 1 ? 'y' : 'ies'} from the font tokens and the @font-face rules.`);
}

function isLocalValueException(value: unknown): value is LocalValueException {
  return isObject(value) && typeof value.property === 'string' && typeof value.value === 'string';
}

/** Each candidate of an active exploration reads as the screen that it targets, with the exceptions of that screen. A frozen baseline and a closed exploration stay as they were saved. */
export function listActiveCandidates(files: ReadonlyMap<string, string>): CandidateSources[] {
  const screens = listBoundaries(files).filter(boundary => boundary.kind === 'screen');
  return [...files.keys()].filter(name => /^explorations\/[^/]+\.json$/.test(name)).sort().flatMap(file => {
    const exploration = asObject(parseJsonFile(files, file).exploration);
    if (exploration.lifecycle !== 'active') return [];
    const id = String(asObject(exploration.target).screenId);
    const screen = screens.find(item => item.id === id);
    return asArray(exploration.candidates).flatMap((candidate): CandidateSources[] => {
      const prototype = asObject(asObject(candidate).prototype);
      if (typeof prototype.source !== 'string') return [];
      const copy = { source: prototype.source, styles: stringList(prototype.styles) };
      return [{ kind: 'screen', id, ...copy, exceptions: screen?.exceptions ?? [], replaces: screen ? prototypeFileCopies(screen, copy) : [] }];
    });
  });
}

interface CandidateSheets {
  candidates: BoundarySources[];
  /** The owners of each copy of a shared sheet: the owners of the canonical sheet, with the candidate in place of its screen. */
  sharedCopies: Map<string, BoundarySources[]>;
}

/** Promotion writes a candidate file over its canonical file, so a copy of a sheet keeps each owner of the canonical sheet. */
function candidateSheets(candidates: readonly CandidateSources[], canonical: readonly BoundarySources[]): CandidateSheets {
  const owners = (file: string): BoundarySources[] => canonical.filter(boundary => boundary.source === file || boundary.styles.includes(file));
  const sheets: CandidateSheets = { candidates: [], sharedCopies: new Map() };
  for (const { replaces, ...candidate } of candidates) {
    const ownCopies = replaces.filter(([target]) => owners(target).length <= 1);
    if (ownCopies[0]?.[1] !== candidate.source) continue;
    const boundary = { ...candidate, styles: ownCopies.slice(1).map(([, written]) => written) };
    sheets.candidates.push(boundary);
    for (const [target, written] of replaces.slice(1)) {
      const shared = owners(target);
      if (shared.length > 1) sheets.sharedCopies.set(written, shared.map(owner => (owner.kind === 'screen' && owner.id === candidate.id ? boundary : owner)));
    }
  }
  return sheets;
}

export function listBoundaries(files: ReadonlyMap<string, string>): BoundarySources[] {
  const read = (file: string, key: string, kind: BoundaryRoot['kind']): BoundarySources[] => {
    if (!files.has(file)) return [];
    return asArray(parseJsonFile(files, file)[key]).map(asObject).flatMap(item => {
      const prototype = asObject(item.prototype);
      if (typeof prototype.source !== 'string') return [];
      return [{ kind, id: String(item.id), source: prototype.source, styles: stringList(prototype.styles), exceptions: asArray(prototype.localValueExceptions).filter(isLocalValueException) }];
    });
  };
  return [...read('primitives.json', 'primitives', 'primitive'), ...read('components.json', 'components', 'component'), ...read('screens.json', 'screens', 'screen')];
}

function classesOf(tag: OpenTag): string[] {
  return (attributeWithValue(tag, 'class')?.value ?? '').split(/\s+/).filter(Boolean);
}

/** The root tag when one element holds the whole source, so that each element of the source is the root or is inside it. */
function soleRoot(html: string, boundary: BoundarySources): OpenTag | undefined {
  const tokens = listMarkupTokens(html);
  const rootIndex = tokens.findIndex(token => token.kind === 'open');
  if (rootIndex < 0) return undefined;
  const root = tokens[rootIndex] as OpenTag;
  const close = elementCloseIndex(tokens, rootIndex);
  if (close < 0 || tokens.slice(close + 1).some(token => token.kind === 'open')) return undefined;
  return attributeWithValue(root, `data-blueprint-${boundary.kind}`)?.value === boundary.id ? root : undefined;
}

const SELECTOR_TYPE = /^(?:\*|[a-zA-Z][\w-]*)/;
const DOCUMENT_ELEMENTS = new Set(['html', 'body']);

function compoundClasses(compound: CssCompound): string[] {
  return [
    ...compound.classes,
    ...compound.alternatives.flatMap(branches => branches.flatMap(branch => branch.compounds.flatMap(compoundClasses)))
  ];
}

interface RootedOwner {
  boundary: BoundarySources;
  owner: BoundaryRoot;
  rootClasses: ReadonlySet<string>;
  innerClasses: ReadonlySet<string>;
}

function rootedOwner(boundary: BoundarySources, current: ReadonlyMap<string, string>, sourceOwners: ReadonlyMap<string, number>): RootedOwner | undefined {
  const html = current.get(boundary.source);
  if (html === undefined || sourceOwners.get(boundary.source) !== 1) return undefined;
  const root = soleRoot(html, boundary);
  if (!root) return undefined;
  return {
    boundary,
    owner: { kind: boundary.kind, id: boundary.id, isSurfaceRoot: boundary.kind === 'primitive' && root.attributes.some(item => item.name === 'data-blueprint-surface') },
    rootClasses: new Set(classesOf(root)),
    innerClasses: new Set(listOpenTags(html).filter(tag => tag.start !== root.start).flatMap(classesOf))
  };
}

/**
 * A class selector of a stylesheet can start at one `:where()` of the roots of its owners, so long as it still reaches each element it reached.
 * A document holds one screen, so in a sheet of screens each element is a root or inside it. A reusable sheet reaches further, so its class must be used only in the sources of its owners.
 * `:where()` adds no specificity, so the cascade of the sheet stays the same and the look does not change.
 */
export function normalizeSelectorRoots(files: ReadonlyMap<string, string>, writes: Map<string, string>, changes: string[]): void {
  const current = new Map([...files, ...writes]);
  const canonical = listBoundaries(current);
  const { candidates, sharedCopies } = candidateSheets(listActiveCandidates(current), canonical);
  const styleOwners = new Map<string, BoundarySources[]>();
  const sourceOwners = new Map<string, number>();
  for (const boundary of [...canonical, ...candidates]) {
    sourceOwners.set(boundary.source, (sourceOwners.get(boundary.source) ?? 0) + 1);
    for (const style of new Set(boundary.styles)) styleOwners.set(style, [...(styleOwners.get(style) ?? []), boundary]);
  }
  for (const [copy, owners] of sharedCopies) styleOwners.set(copy, owners);
  const classSources = new Map<string, Set<string>>();
  for (const [file, text] of current) {
    if (!file.endsWith('.html')) continue;
    for (const tag of listOpenTags(text)) {
      for (const name of classesOf(tag)) classSources.set(name, (classSources.get(name) ?? new Set()).add(file));
    }
  }
  let selectors = 0;
  let sheets = 0;
  for (const [style, owners] of styleOwners) {
    const css = current.get(style);
    const roots = owners.map(boundary => rootedOwner(boundary, current, sourceOwners)).filter((item): item is RootedOwner => item !== undefined);
    if (css === undefined || roots.length !== owners.length) continue;
    const attributes = roots.map(({ boundary }) => `[data-blueprint-${boundary.kind}="${boundary.id}"]`);
    const sources = new Set(roots.map(({ boundary }) => boundary.source));
    const isScreen = roots.every(({ boundary }) => boundary.kind === 'screen');
    const inserts: Array<{ at: number; text: string }> = [];
    for (const { selector, start } of listCssSelectorStarts(css)) {
      const first = selector.compounds[0];
      if (!first || compoundStartsAt(first, roots.map(({ owner }) => owner))) continue;
      const lead = SELECTOR_TYPE.exec(css.slice(start))?.[0] ?? '';
      const names = compoundClasses(first);
      if (isScreen && (DOCUMENT_ELEMENTS.has(lead.toLowerCase()) || selector.text.startsWith(':'))) continue;
      if (!isScreen && (names.length === 0 || names.some(name => [...(classSources.get(name) ?? [])].some(file => !sources.has(file))))) continue;
      const onRoot = names.some(name => roots.some(({ rootClasses }) => rootClasses.has(name)));
      const insideRoot = names.length > 0 && !onRoot;
      if (insideRoot) {
        inserts.push({ at: start, text: `:where(${attributes.join(', ')}) ` });
      } else {
        const reachesInside = isScreen || names.some(name => roots.some(({ innerClasses }) => innerClasses.has(name)));
        const inside = attributes.map(attribute => `${attribute} *`);
        inserts.push({ at: start + lead.length, text: `:where(${[...attributes, ...(reachesInside ? inside : [])].join(', ')})` });
      }
    }
    if (inserts.length === 0) continue;
    writes.set(style, insertIntoCss(css, inserts));
    current.set(style, writes.get(style) as string);
    selectors += inserts.length;
    sheets += 1;
  }
  if (selectors > 0) {
    changes.push(`Started ${countPhrase(selectors, 'selector')} at the boundary root with :where(), in ${countPhrase(sheets, 'stylesheet')}. The look does not change.`);
  }
}

/** A placement can list several variants, so each sheet selects a variant by word. */
export function normalizeVariantSelectors(files: ReadonlyMap<string, string>, writes: Map<string, string>, changes: string[]): void {
  const current = new Map([...files, ...writes]);
  const sheets = new Set([...listBoundaries(current), ...listActiveCandidates(current)].flatMap(boundary => boundary.styles));
  let selectors = 0;
  let rewritten = 0;
  for (const style of [...sheets].sort()) {
    const css = current.get(style);
    if (css === undefined) continue;
    let count = 0;
    const next = rewriteCssAttributeSelectors(css, selector => {
      if (selector.name !== 'data-blueprint-variant' || selector.operator !== '=') return undefined;
      count += 1;
      return `[data-blueprint-variant~=${selector.quote}${selector.value}${selector.quote}]`;
    });
    if (count === 0) continue;
    writes.set(style, next);
    selectors += count;
    rewritten += 1;
  }
  if (selectors > 0) {
    changes.push(`Rewrote ${countPhrase(selectors, 'variant selector')} to the [data-blueprint-variant~="<id>"] form, in ${countPhrase(rewritten, 'stylesheet')}. A placement with one variant looks the same.`);
  }
}
