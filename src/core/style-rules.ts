import { listCssAtRules, listCssDeclarations, listCssFontFaces, listCssRules, readPaintValue, readSelector, type CssCompound, type CssDeclaration, type CssRule, type CssSelector } from './css';
import { elementCloseIndex, firstOpenTag, listMarkupTokens, listOpenTags, listSvgsOutsideSlots, listSvgTags, quotedAttribute } from './markup';
import type { ContractRule } from './contract-rules';
import { BASE_SHEET_LABEL } from './style-lint';
import type { BlueprintProjectBundle, LocalValueException, PrototypeAsset } from './types';

export interface StyleRuleIssue {
  rule: ContractRule;
  /** The boundary to edit, such as `screen.home`, or the file when no boundary owns the issue. */
  boundary: string;
  location: string;
  message: string;
}

/** What a selector must name to start at a boundary. */
export interface BoundaryRoot {
  kind: 'primitive' | 'component' | 'screen';
  id: string;
  /** A primitive root with `data-blueprint-surface` takes part in the surface ladder, so that attribute is a root of it too. */
  isSurfaceRoot: boolean;
}

export interface Boundary extends BoundaryRoot {
  label: string;
  source: string;
  styles: string[];
  exceptions: LocalValueException[];
  /** Each class that a `<blueprint-use>` in this source forwards onto the root of the reusable. */
  forwardedClasses: ReadonlySet<string>;
  placesReusable: boolean;
  params: ReadonlySet<string>;
}

/** One element of a source that has a class, and whether it holds a `<blueprint-use>`. */
interface ClassedElement {
  classes: readonly string[];
  holdsReusable: boolean;
}

export interface StyleContext {
  bundle: BlueprintProjectBundle<PrototypeAsset>;
  boundaries: Boundary[];
  /** The boundaries whose source a check reads. */
  sources: Boundary[];
  owners: Map<string, Boundary[]>;
  classedElements: Map<string, readonly ClassedElement[]>;
  baseSheet?: string;
}

type StyleCheck = (context: StyleContext) => StyleRuleIssue[];

const ROOT_ATTRIBUTE_KINDS: ReadonlyArray<Boundary['kind']> = ['primitive', 'component', 'screen'];
/** Custom properties that the compiler sets on each document, so no token declares them. */
const COMPILER_VARIABLES: ReadonlySet<string> = new Set([
  '--blueprint-safe-area-top',
  '--blueprint-safe-area-right',
  '--blueprint-safe-area-bottom',
  '--blueprint-safe-area-left',
  '--blueprint-container-radius',
  '--blueprint-container-padding',
  '--blueprint-default-radius',
  '--blueprint-radius-outer',
  '--blueprint-radius-inner',
  '--brand-accent'
]);

/** Compiler coupling inputs that reusable and screen stylesheets write so nested containers derive concentric radii. */
const WRITABLE_COMPILER_PROPERTIES: ReadonlySet<string> = new Set([
  '--blueprint-container-radius',
  '--blueprint-container-padding',
  '--blueprint-default-radius'
]);
/** The properties that place an element in its parent. They set nothing that the element draws. */
const LAYOUT_PROPERTIES: ReadonlySet<string> = new Set([
  'align-self',
  'block-size',
  'bottom',
  'container',
  'container-name',
  'container-type',
  'flex',
  'flex-basis',
  'flex-grow',
  'flex-shrink',
  'grid-area',
  'grid-column',
  'grid-column-end',
  'grid-column-start',
  'grid-row',
  'grid-row-end',
  'grid-row-start',
  'height',
  'inline-size',
  'inset',
  'inset-block',
  'inset-block-end',
  'inset-block-start',
  'inset-inline',
  'inset-inline-end',
  'inset-inline-start',
  'justify-self',
  'left',
  'margin',
  'margin-block',
  'margin-block-end',
  'margin-block-start',
  'margin-bottom',
  'margin-inline',
  'margin-inline-end',
  'margin-inline-start',
  'margin-left',
  'margin-right',
  'margin-top',
  'max-block-size',
  'max-height',
  'max-inline-size',
  'max-width',
  'min-block-size',
  'min-height',
  'min-inline-size',
  'min-width',
  'order',
  'place-self',
  'position',
  'right',
  'top',
  'translate',
  'width',
  'z-index'
]);
export const SVG_PAINT_ATTRIBUTES: ReadonlySet<string> = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color']);
const COLOR_ATTRIBUTES: ReadonlySet<string> = new Set(['bgcolor', 'bordercolor']);
const PLACEHOLDER_MARKERS = /\bTODO\b|\bTBD\b/;
const PLACEHOLDER_PHRASES = /lorem ipsum|<why>|<reason>|<stylesheet path>/i;
const WHOLE_VALUE_PLACEHOLDER = /^\s*<[^<>]+>\s*$/;

function hasSurfaceRoot(source: string | undefined): boolean {
  if (source === undefined) return false;
  const root = firstOpenTag(source);
  return root !== undefined && root.attributes.some(attribute => attribute.name === 'data-blueprint-surface');
}

function readPlacements(source: string | undefined): Pick<Boundary, 'forwardedClasses' | 'placesReusable'> {
  const uses = source === undefined ? [] : listOpenTags(source).filter(tag => tag.name === 'blueprint-use');
  const forwarded = uses.flatMap(tag => (tag.attributes.find(attribute => attribute.name === 'class')?.value ?? '').split(/\s+/).filter(Boolean));
  return { forwardedClasses: new Set(forwarded), placesReusable: uses.length > 0 };
}

function boundariesOf(bundle: BlueprintProjectBundle<PrototypeAsset>): Boundary[] {
  const describe = (kind: Boundary['kind'], item: { id: string; params?: Array<{ id: string }>; prototype: { source: string; styles?: string[]; localValueExceptions?: LocalValueException[] } }): Boundary => ({
    label: `${kind}.${item.id}`,
    kind,
    id: item.id,
    source: item.prototype.source,
    styles: item.prototype.styles ?? [],
    exceptions: item.prototype.localValueExceptions ?? [],
    isSurfaceRoot: kind === 'primitive' && hasSurfaceRoot(bundle.prototypeSourceContents[item.prototype.source]),
    params: new Set(Array.isArray(item.params) ? item.params.map(param => param.id) : []),
    ...readPlacements(bundle.prototypeSourceContents[item.prototype.source])
  });
  return [
    ...bundle.primitives.primitives.map(item => describe('primitive', item)),
    ...bundle.components.components.map(item => describe('component', item)),
    ...bundle.screens.screens.map(item => describe('screen', item))
  ];
}

export function createStyleContext(bundle: BlueprintProjectBundle<PrototypeAsset>): StyleContext {
  const boundaries = boundariesOf(bundle);
  const owners = new Map<string, Boundary[]>();
  for (const boundary of boundaries) {
    for (const styleRef of new Set(boundary.styles)) owners.set(styleRef, [...(owners.get(styleRef) ?? []), boundary]);
  }
  const { baseSheet } = bundle.manifest;
  return { bundle, boundaries, sources: boundaries, owners, classedElements: new Map(), ...(typeof baseSheet === 'string' && baseSheet ? { baseSheet } : {}) };
}

function lineOf(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length;
}

/** A stylesheet can have many owners, and its rules are the same for each, so each stylesheet reports once. */
function forEachStylesheet(context: StyleContext, visit: (styleRef: string, css: string, owners: Boundary[]) => void): void {
  for (const [styleRef, owners] of context.owners) {
    const css = context.bundle.prototypeSourceContents[styleRef];
    if (css !== undefined) visit(styleRef, css, owners);
  }
}

/** The base sheet has no boundary, so only the checks that read each sheet alike visit it. */
function forEachSheet(context: StyleContext, visit: (styleRef: string, css: string, label: string, owners: readonly Boundary[]) => void): void {
  forEachStylesheet(context, (styleRef, css, owners) => visit(styleRef, css, owners[0].label, owners));
  const css = context.baseSheet === undefined ? undefined : context.bundle.prototypeSourceContents[context.baseSheet];
  if (context.baseSheet !== undefined && css !== undefined) visit(context.baseSheet, css, BASE_SHEET_LABEL, []);
}

function forEachSource(context: StyleContext, visit: (boundary: Boundary, source: string) => void): void {
  const seen = new Set<string>();
  for (const boundary of context.sources) {
    const source = context.bundle.prototypeSourceContents[boundary.source];
    if (source === undefined || seen.has(boundary.source)) continue;
    seen.add(boundary.source);
    visit(boundary, source);
  }
}

/** The sheet with the name of the source, or else the last sheet that holds a rule, because a font sheet that loads first holds none. */
function sheetOfBoundary(boundary: Boundary, context: StyleContext): string {
  const named = boundary.source.replace(/\.html$/, '.css');
  if (boundary.styles.includes(named)) return named;
  return [...boundary.styles].reverse().find(styleRef => (listCssRules(context.bundle.prototypeSourceContents[styleRef] ?? '') ?? []).length > 0)
    ?? `a stylesheet that you add to prototype.styles of ${boundary.kind} "${boundary.id}"`;
}

function checkInlineStyles(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachSource(context, (boundary, source) => {
    for (const tag of listOpenTags(source)) {
      if (!tag.attributes.some(attribute => attribute.name === 'style')) continue;
      const location = `${boundary.source}:${lineOf(source, tag.start)}`;
      issues.push({
        rule: 'inline-style',
        boundary: boundary.label,
        location,
        message: `has a style attribute on <${tag.name}>. Fix: delete this style attribute, and set its declarations in a rule of ${sheetOfBoundary(boundary, context)}.`
      });
    }
  });
  return issues;
}

function checkStyleElements(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachSource(context, (boundary, source) => {
    for (const tag of listOpenTags(source)) {
      if (tag.name !== 'style') continue;
      issues.push({
        rule: 'style-element',
        boundary: boundary.label,
        location: `${boundary.source}:${lineOf(source, tag.start)}`,
        message: `has a <style> element. Fix: delete this <style> element, and move its rules to ${sheetOfBoundary(boundary, context)}.`
      });
    }
  });
  return issues;
}

function checkInlineSvgs(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachSource(context, (boundary, source) => {
    if (boundary.kind === 'primitive') return;
    for (const tag of listSvgsOutsideSlots(source)) {
      const label = quotedAttribute(tag, 'aria-label')?.value.trim();
      const placement = label
        ? `<blueprint-use kind="primitive" ref="icon" role="img" aria-label="${label}">`
        : '<blueprint-use kind="primitive" ref="icon">, and add role="img" aria-label="<name>" to it when the drawing has a meaning';
      issues.push({
        rule: 'inline-svg',
        boundary: boundary.label,
        location: `${boundary.source}:${lineOf(source, tag.start)}`,
        message: `has an inline <svg> outside a reusable and outside a slot. Fix: put this <svg> in ${placement}, or replace it with a <blueprint-use kind="brand-mark"> of a mark in brand.json when it is a logo.`
      });
    }
  });
  return issues;
}

function declaredVariables(context: StyleContext): ReadonlySet<string> {
  return new Set(context.bundle.tokens.tokenGroups.flatMap(group => group.tokens.map(token => token.styleRef)));
}

function isDeclaredVariable(variable: string, tokens: ReadonlySet<string>): boolean {
  return tokens.has(variable) || COMPILER_VARIABLES.has(variable);
}

function checkSvgPaintAttributes(context: StyleContext): StyleRuleIssue[] {
  const tokens = declaredVariables(context);
  const issues: StyleRuleIssue[] = [];
  forEachSource(context, (boundary, source) => {
    for (const tag of listSvgTags(source)) {
      for (const attribute of tag.attributes) {
        if (!SVG_PAINT_ATTRIBUTES.has(attribute.name) || !attribute.hasValue) continue;
        const paint = readPaintValue(attribute.value);
        if (!paint.hasColorLiteral && paint.namedColors.length === 0 && paint.variables.every(variable => isDeclaredVariable(variable, tokens))) continue;
        issues.push({
          rule: 'svg-paint-attribute',
          boundary: boundary.label,
          location: `${boundary.source}:${lineOf(source, tag.start)}`,
          message: `has ${attribute.name}="${attribute.value}" on <${tag.name}>. Fix: set ${attribute.name} to "none", "currentColor", or var() of a token in tokens.json.`
        });
      }
    }
  });
  return issues;
}

/** The browser still applies these old forms, and no stylesheet rule can read a value that markup holds. */
function checkPresentationalMarkup(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachSource(context, (boundary, source) => {
    const stylesheet = sheetOfBoundary(boundary, context);
    for (const tag of listOpenTags(source)) {
      const location = `${boundary.source}:${lineOf(source, tag.start)}`;
      if (tag.name === 'font') {
        issues.push({
          rule: 'presentational-markup',
          boundary: boundary.label,
          location,
          message: `has a <font> element. Fix: replace this <font> with a <span>, and set its type with a token in ${stylesheet}.`
        });
      }
      for (const attribute of tag.attributes) {
        if (!attribute.hasValue || !(COLOR_ATTRIBUTES.has(attribute.name) || (attribute.name === 'color' && tag.name === 'hr'))) continue;
        issues.push({
          rule: 'presentational-markup',
          boundary: boundary.label,
          location,
          message: `has ${attribute.name}="${attribute.value}" on <${tag.name}>. Fix: delete ${attribute.name} from this tag, and set this color with a token in ${stylesheet}.`
        });
      }
    }
  });
  return issues;
}

function checkUndeclaredVariables(context: StyleContext): StyleRuleIssue[] {
  const tokens = declaredVariables(context);
  const issues: StyleRuleIssue[] = [];
  forEachSheet(context, (styleRef, css, label, owners) => {
    const reported = new Set<string>();
    for (const declaration of listCssDeclarations(css)) {
      for (const variable of declaration.variables) {
        if (isDeclaredVariable(variable, tokens) || reported.has(variable)) continue;
        reported.add(variable);
        if (variable.startsWith(PARAM_VARIABLE_PREFIX)) {
          const reader = undeclaredParamReader(variable, label, owners);
          if (reader) {
            issues.push({
              rule: 'undeclared-variable',
              boundary: reader.label,
              location: styleRef,
              message: `${declaration.property}: "${declaration.value}" reads ${variable}, which no param of ${reader.label} declares. Fix: ${reader.fix}`
            });
          }
          continue;
        }
        issues.push({
          rule: 'undeclared-variable',
          boundary: label,
          location: styleRef,
          message: `${declaration.property}: "${declaration.value}" reads ${variable}, which no token declares. Fix: replace var(${variable}) with var() of a token in ${styleRef}. When no token fits, add a token with styleRef "--app-<group>-<token>" to tokens.json, and read that name in the var().`
        });
      }
    }
  });
  return issues;
}

const PARAM_VARIABLE_PREFIX = '--param-';

/** A param variable is declared only when each owner of the sheet is a reusable that declares the param. */
function undeclaredParamReader(variable: string, label: string, owners: readonly Boundary[]): { label: string; fix: string } | undefined {
  const id = variable.slice(PARAM_VARIABLE_PREFIX.length);
  const owner = owners.find(candidate => !candidate.params.has(id));
  if (owners.length > 0 && !owner) return undefined;
  if (owner && owner.kind !== 'screen') {
    return { label: owner.label, fix: `add { "id": "${id}", "name", "description", "type" } to params of ${owner.label}, or replace var(${variable}) with var() of a token.` };
  }
  return { label: owner?.label ?? label, fix: `read ${variable} only in a sheet of a reusable that declares the param, or replace var(${variable}) with var() of a token.` };
}

function checkLocalCustomProperties(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachSheet(context, (styleRef, css, label) => {
    const reported = new Set<string>();
    for (const declaration of listCssDeclarations(css)) {
      if (!declaration.property.startsWith('--') || WRITABLE_COMPILER_PROPERTIES.has(declaration.property) || reported.has(declaration.property)) continue;
      reported.add(declaration.property);
      issues.push({
        rule: 'local-custom-property',
        boundary: label,
        location: styleRef,
        message: `declares the custom property ${declaration.property}. Fix: delete this declaration from ${styleRef}, and use var() of a token in tokens.json where the stylesheet reads ${declaration.property}.`
      });
    }
  });
  return issues;
}

function checkUnmatchedExceptions(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  for (const boundary of context.boundaries) {
    if (boundary.exceptions.length === 0) continue;
    const declared = new Set(boundary.styles.flatMap(styleRef => {
      const css = context.bundle.prototypeSourceContents[styleRef];
      return css === undefined ? [] : listCssDeclarations(css).map(declaration => `${declaration.property}\n${declaration.value.toLowerCase()}`);
    }));
    for (const exception of boundary.exceptions) {
      const value = String(exception.value).trim().replace(/\s+/g, ' ').toLowerCase();
      if (declared.has(`${String(exception.property).toLowerCase()}\n${value}`)) continue;
      issues.push({
        rule: 'unmatched-exception',
        boundary: boundary.label,
        location: 'prototype.localValueExceptions',
        message: `entry { "property": "${exception.property}", "value": "${exception.value}" } matches no whole declaration in the stylesheets of this boundary. Fix: set value to the whole declaration value as a stylesheet writes it, or delete this entry.`
      });
    }
  }
  return issues;
}

function checkUnparsedStylesheets(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachSheet(context, (styleRef, css, label) => {
    if (listCssRules(css) !== null) return;
    issues.push({
      rule: 'unparsed-stylesheet',
      boundary: label,
      location: styleRef,
      message: `cannot be parsed, so Blueprint cannot check its rules. Fix: close each block and each string in ${styleRef}.`
    });
  });
  return issues;
}

function isRootAttribute(match: { name: string; value?: string }, owner: BoundaryRoot): boolean {
  if (match.name === `data-blueprint-${owner.kind}` && match.value === owner.id) return true;
  return owner.isSurfaceRoot && match.name === 'data-blueprint-surface';
}

function isOwnClass(name: string, owner: BoundaryRoot): boolean {
  return name === owner.id || name.startsWith(`${owner.id}__`) || name.startsWith(`${owner.id}--`);
}

/**
 * The compiler joins each stylesheet into one document without a scope. A class in the namespace of the boundary is as narrow as its root attribute.
 * A branch of `:is()` or `:where()` can start at another owner than the branch beside it, because each owner loads the sheet.
 */
export function compoundStartsAt(compound: CssCompound | undefined, owners: readonly BoundaryRoot[]): boolean {
  if (!compound) return false;
  return compound.attributes.some(match => owners.some(owner => isRootAttribute(match, owner)))
    || compound.classes.some(name => owners.some(owner => isOwnClass(name, owner)))
    || compound.alternatives.some(branches => branches.length > 0 && branches.every(branch => selectorStartsAt(branch, owners)));
}

const SIBLING_COMBINATORS: ReadonlySet<string> = new Set(['+', '~']);

/**
 * True when the compound can only be the root of an owner, directly or in each branch of one `:is()` or `:where()`.
 * A class with `:where(&, & *)` names an element that the boundary places, so its sibling stays inside the boundary.
 */
function isOwnerRoot(compound: CssCompound | undefined, owners: readonly BoundaryRoot[]): boolean {
  if (!compound) return false;
  return compound.attributes.some(match => owners.some(owner => isRootAttribute(match, owner)))
    || compound.alternatives.some(branches => branches.length > 0 && branches.every(branch => isOwnerRoot(branch.compounds.at(-1), owners)));
}

/** The sibling of a root is outside the boundary, unless it is a root of an owner too, as in a separator between two rows. */
function leavesRootAsSibling(selector: CssSelector, owners: readonly BoundaryRoot[]): boolean {
  if (!SIBLING_COMBINATORS.has(selector.combinators[0]) || !isOwnerRoot(selector.compounds[0], owners)) return false;
  return !selectorStartsAt({ text: selector.text, compounds: selector.compounds.slice(1), combinators: selector.combinators.slice(1) }, owners);
}

function selectorStartsAt(selector: CssSelector, owners: readonly BoundaryRoot[]): boolean {
  return compoundStartsAt(selector.compounds[0], owners) && !leavesRootAsSibling(selector, owners);
}

function forEachRule(context: StyleContext, visit: (rule: CssRule, styleRef: string, owners: Boundary[]) => void): void {
  forEachStylesheet(context, (styleRef, css, owners) => {
    for (const rule of listCssRules(css) ?? []) visit(rule, styleRef, owners);
  });
}

/** A nested selector has one copy for each parent selector, so a check reports only the first copy of it that fails. */
function forEachSelector(rule: CssRule, report: (selector: CssSelector) => boolean): void {
  const reported = new Set<number>();
  for (const selector of rule.selectors) {
    if (selector.nested && reported.has(selector.nested.index)) continue;
    if (report(selector) && selector.nested) reported.add(selector.nested.index);
  }
}

function quoted(selector: CssSelector): string {
  return selector.nested ? `selector "${selector.text}" nested in "${selector.nested.parent.text}"` : `selector "${selector.text}"`;
}

const SELECTOR_ROOTS_LISTED = 3;

const rootOf = ({ kind, id }: Boundary): string => `[data-blueprint-${kind}="${id}"]`;

/** The start that the selector-root Fix asks for, and the text that names each owner that it leaves out. */
function ownerRootsPrefix(owners: Boundary[]): { prefix: string; more: string } {
  if (owners.length === 1) return { prefix: rootOf(owners[0]), more: '' };
  const unlisted = owners.length - SELECTOR_ROOTS_LISTED;
  return {
    prefix: `:where(${owners.slice(0, SELECTOR_ROOTS_LISTED).map(rootOf).join(', ')})`,
    more: unlisted > 0 ? `, with the roots of ${unlisted} more ${unlisted === 1 ? 'boundary' : 'boundaries'} that ${unlisted === 1 ? 'lists' : 'list'} this stylesheet` : ''
  };
}

function selectorRootMessage(selector: CssSelector, owners: Boundary[], styleRef: string): string {
  const moveRule = 'move this rule to the stylesheet of the boundary that it styles.';
  const [owner] = owners;
  const ownerText = owners.length === 1 ? `${owner.kind} "${owner.id}"` : `any of the ${owners.length} boundaries that use ${styleRef}`;
  if (leavesRootAsSibling(selector, owners)) {
    return `${quoted(selector)} leaves the root of ${ownerText} through a sibling combinator. Fix: put a descendant or a child combinator after ${selector.nested ? '&' : 'the root'} in ${styleRef}, or ${moveRule}`;
  }
  if (selector.nested) {
    return `${quoted(selector)} does not start at the root of ${ownerText}. Fix: start this nested selector with & in ${styleRef}, so that it starts at its parent rule. Or ${moveRule}`;
  }
  if (owners.length === 1) {
    return `${quoted(selector)} does not start at the root of ${ownerText}. Fix: start this selector with ${rootOf(owner)} in ${styleRef}, or ${moveRule}`;
  }
  const { prefix, more } = ownerRootsPrefix(owners);
  return `${quoted(selector)} does not start at the root of ${ownerText}. Fix: start this selector with one :where() that lists the root of each boundary that it styles, as in "${prefix} ${selector.text}", in ${styleRef}${more}. Or nest this rule in a rule whose selector is that :where(). Or ${moveRule}`;
}

/** A nested copy of a parent that does not start at the root fails with its parent, so only the parent reports it. */
function checkSelectorRoots(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => forEachSelector(rule, selector => {
    if (selectorStartsAt(selector, owners) || (selector.nested && !selectorStartsAt(selector.nested.parent, owners))) return false;
    issues.push({ rule: 'selector-root', boundary: owners[0].label, location: styleRef, message: selectorRootMessage(selector, owners, styleRef) });
    return true;
  }));
  return issues;
}

/** A compound names an owner when it starts at that owner, or when one branch of its `:is()` or `:where()` does. */
function namesOwner(compound: CssCompound | undefined, owner: BoundaryRoot): boolean {
  return compoundStartsAt(compound, [owner])
    || (compound?.alternatives.some(branches => branches.some(branch => namesOwner(branch.compounds[0], owner))) ?? false);
}

/**
 * An owner that no selector names gets nothing from the sheet, so a new owner of a shared sheet is reported. A font face serves each document that loads it.
 * A sheet that names no owner already fails selector-root on each selector. Two owners with one source render one root, so a selector of one names both.
 */
function checkUnnamedOwners(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachStylesheet(context, (styleRef, css, owners) => {
    if (owners.length < 2 || listCssFontFaces(css).length > 0) return;
    const firsts = (listCssRules(css) ?? []).filter(rule => !rule.nested).flatMap(rule => rule.selectors.map(selector => selector.compounds[0]));
    const named = owners.filter(owner => firsts.some(compound => namesOwner(compound, owner)));
    const unnamed = owners.filter(owner => !named.some(other => other.source === owner.source));
    if (unnamed.length === owners.length) return;
    for (const owner of unnamed) {
      const root = `[data-blueprint-${owner.kind}="${owner.id}"]`;
      issues.push({
        rule: 'unnamed-owner',
        boundary: owner.label,
        location: 'prototype.styles',
        message: `lists ${styleRef}, but no selector in ${styleRef} starts at the root ${root}, so that sheet styles nothing of this ${owner.kind}. Fix: start each selector that must style this ${owner.kind} with ${root}, or with a :where() that lists it, in ${styleRef}. Or delete ${styleRef} from prototype.styles of ${owner.kind} "${owner.id}".`
      });
    }
  });
  return issues;
}

/**
 * The branches of each `:is()` and `:where()`, and each selector that two `:not()` negate, because each of them can be the element itself.
 * In `:not(.a:not(.b))` the element can be `.b`.
 */
function positiveBranches(compound: CssCompound): CssSelector[] {
  const negated = (holder: CssCompound): CssSelector[] => holder.conditions.filter(condition => condition.pseudo === ':not').flatMap(condition => condition.selectors);
  return [...compound.alternatives.flat(), ...negated(compound).flatMap(selector => {
    const subject = selector.compounds.at(-1);
    return subject ? negated(subject) : [];
  })];
}

/** Each other boundary root that a compound selects, directly or in the subject of a positive branch. */
function foreignRoots(compound: CssCompound, owners: Boundary[]): string[] {
  const roots: string[] = [];
  for (const match of compound.attributes) {
    const kind = ROOT_ATTRIBUTE_KINDS.find(candidate => match.name === `data-blueprint-${candidate}`);
    if (kind && !owners.some(owner => isRootAttribute(match, owner))) {
      roots.push(match.value === undefined ? `each ${kind}` : `${kind} "${match.value}"`);
    }
  }
  for (const branch of positiveBranches(compound)) {
    const subject = branch.compounds.at(-1);
    if (subject) roots.push(...foreignRoots(subject, owners));
  }
  return roots;
}

function compoundsWithin(compound: CssCompound): CssCompound[] {
  return [compound, ...compound.alternatives.flat().flatMap(branch => branch.compounds.flatMap(compoundsWithin))];
}

/** Each compound before the subject, with its branches, and each compound before the subject of a branch of the subject. */
function contextCompounds(selector: CssSelector): CssCompound[] {
  const subject = selector.compounds.at(-1);
  return [
    ...selector.compounds.slice(0, -1).flatMap(compoundsWithin),
    ...(subject?.alternatives.flat().flatMap(contextCompounds) ?? [])
  ];
}

/** Each forwarded class that a compound selects, directly or in the subject of a positive branch. */
function forwardedClassesIn(compound: CssCompound, owners: Boundary[]): string[] {
  return [
    ...compound.classes.filter(name => owners.some(owner => owner.forwardedClasses.has(name))),
    ...positiveBranches(compound).flatMap(branch => {
      const subject = branch.compounds.at(-1);
      return subject ? forwardedClassesIn(subject, owners) : [];
    })
  ];
}

interface ForeignPart {
  name: string;
  owner: Boundary;
  /** True when the markup of that boundary holds the class, and false when the class is in its namespace. */
  bySource: boolean;
}

interface ClassHolder {
  boundary: Boundary;
  /** Each `kind:id` that a `<blueprint-use>` around the element places, because a class on slot content belongs to that reusable too. */
  placements: ReadonlySet<string>;
}

const classHoldersByBoundaries = new WeakMap<readonly Boundary[], ReadonlyMap<string, readonly ClassHolder[]>>();

/** Each reusable whose source holds a class, read once for each list of boundaries. No boundary places a screen, so a class of a screen is no reach. */
function classHolders(context: StyleContext): ReadonlyMap<string, readonly ClassHolder[]> {
  const known = classHoldersByBoundaries.get(context.boundaries);
  if (known) return known;
  const holders = new Map<string, ClassHolder[]>();
  for (const boundary of context.boundaries) {
    if (boundary.kind === 'screen') continue;
    const tokens = listMarkupTokens(context.bundle.prototypeSourceContents[boundary.source] ?? '');
    const uses = tokens.flatMap((token, index) => token.kind === 'open' && token.name === 'blueprint-use'
      ? [{ index, close: elementCloseIndex(tokens, index), placed: `${token.attributes.find(item => item.name === 'kind')?.value}:${token.attributes.find(item => item.name === 'ref')?.value}` }]
      : []);
    tokens.forEach((token, index) => {
      if (token.kind !== 'open') return;
      const classes = token.attributes.find(attribute => attribute.name === 'class')?.value.split(/\s+/).filter(Boolean) ?? [];
      if (classes.length === 0) return;
      const placements = new Set(uses.filter(use => use.index === index || (use.index < index && index < use.close)).map(use => use.placed));
      for (const name of classes) holders.set(name, [...(holders.get(name) ?? []), { boundary, placements }]);
    });
  }
  classHoldersByBoundaries.set(context.boundaries, holders);
  return holders;
}

/** The boundary that holds a class, when no owner holds it and no placement of an owner holds it as slot content. */
function sourceHolderOf(name: string, context: StyleContext, owners: Boundary[]): Boundary | undefined {
  const holders = classHolders(context).get(name);
  if (!holders || owners.some(owner => classedElements(owner, context).some(element => element.classes.includes(name)))) return undefined;
  const isOwner = (boundary: Boundary): boolean => owners.some(owner => owner.source === boundary.source || (owner.kind === boundary.kind && owner.id === boundary.id));
  if (holders.some(holder => isOwner(holder.boundary) || owners.some(owner => holder.placements.has(`${owner.kind}:${owner.id}`)))) return undefined;
  return holders[0].boundary;
}

function foreignClasses(classes: readonly string[], context: StyleContext, owners: Boundary[]): ForeignPart[] {
  return classes.flatMap((name): ForeignPart[] => {
    if (owners.some(owner => isOwnClass(name, owner))) return [];
    const owner = context.boundaries.find(boundary => name.startsWith(`${boundary.id}__`) || name.startsWith(`${boundary.id}--`));
    if (owner) return [{ name, owner, bySource: false }];
    const holder = sourceHolderOf(name, context, owners);
    return holder ? [{ name, owner: holder, bySource: true }] : [];
  });
}

/** Each boundary whose namespace holds a class that a compound selects, directly or in the subject of a positive branch. */
function foreignParts(compound: CssCompound, context: StyleContext, owners: Boundary[]): ForeignPart[] {
  return [
    ...foreignClasses(compound.classes, context, owners),
    ...positiveBranches(compound).flatMap(branch => {
      const subject = branch.compounds.at(-1);
      return subject ? foreignParts(subject, context, owners) : [];
    })
  ];
}

function nestedCompounds(compound: CssCompound): CssCompound[] {
  return [...compound.alternatives.flat(), ...compound.conditions.flatMap(condition => condition.selectors)]
    .flatMap(selector => selector.compounds.flatMap(inner => [inner, ...nestedCompounds(inner)]));
}

/** Each class of another boundary that a `:not()` or `:has()` reads at any depth, with the outer pseudo-class that holds it. */
function readForeignParts(compound: CssCompound, context: StyleContext, owners: Boundary[]): Array<ForeignPart & { pseudo: string }> {
  return [
    ...compound.alternatives.flat().flatMap(branch => branch.compounds.flatMap(inner => readForeignParts(inner, context, owners))),
    ...compound.conditions.flatMap(condition => condition.selectors
      .flatMap(selector => selector.compounds.flatMap(inner => [inner, ...nestedCompounds(inner)]))
      .flatMap(inner => foreignClasses(inner.classes, context, owners).map(part => ({ ...part, pseudo: condition.pseudo }))))
  ];
}

/** A class in the namespace of the boundary, on slot content for example, belongs to this boundary wherever a root holds it. */
function selectsOwnClass(compound: CssCompound, owners: Boundary[]): boolean {
  return compound.classes.some(name => owners.some(owner => isOwnClass(name, owner)))
    || compound.alternatives.some(branches => branches.length > 0 && branches.every(branch => {
      const subject = branch.compounds.at(-1);
      return subject !== undefined && selectsOwnClass(subject, owners);
    }));
}

/** What a compound before the subject passes through: a root, a forwarded class, or a part of another boundary. */
function passedThrough(compound: CssCompound, context: StyleContext, owners: Boundary[]): string | undefined {
  const forwarded = forwardedClassesIn(compound, owners)[0];
  return foreignRoots(compound, owners)[0]
    ?? (forwarded === undefined ? undefined : `the root that <blueprint-use class="${forwarded}"> places`)
    ?? foreignParts(compound, context, owners).map(part => `${part.owner.kind} "${part.owner.id}"`)[0];
}

function checkReachThrough(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => forEachSelector(rule, selector => {
    const subject = selector.compounds.at(-1);
    if (!subject || foreignRoots(subject, owners).length > 0 || foreignParts(subject, context, owners).length > 0 || selectsOwnClass(subject, owners)) return false;
    const passed = contextCompounds(selector).map(compound => passedThrough(compound, context, owners)).find(Boolean);
    if (passed === undefined) return false;
    const owner = owners.find(candidate => subject.attributes.some(match => isRootAttribute(match, candidate)));
    issues.push({
      rule: 'reach-through',
      boundary: owners[0].label,
      location: styleRef,
      message: owner
        ? `${quoted(selector)} styles the root of ${owner.kind} "${owner.id}" inside ${passed}. Fix: delete this rule from ${styleRef}, add a variant with its declarations to ${owner.kind} "${owner.id}" in its own stylesheet, and set that variant on each placement of "${owner.id}" inside ${passed}.`
        : `${quoted(selector)} reaches inside ${passed}. Fix: delete this rule from ${styleRef}, and add a variant to that reusable in its own stylesheet.`
    });
    return true;
  }));
  return issues;
}

/**
 * Inside `:not()` or `:has()` only a class value counts, because `span:not([class])` reads no class name.
 * A bare `[class]` that selects stays an error, because the reach rules would read it as a pinned element.
 */
function readsClassAttribute(compound: CssCompound, condition = false): boolean {
  return compound.attributes.some(match => match.name === 'class' && (!condition || match.value !== undefined))
    || compound.alternatives.flat().some(branch => branch.compounds.some(inner => readsClassAttribute(inner, condition)))
    || compound.conditions.flatMap(inner => inner.selectors).some(branch => branch.compounds.some(inner => readsClassAttribute(inner, true)));
}

/** The reach rules read class names, so a class attribute match would pass each of them. */
function checkClassAttributes(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => forEachSelector(rule, selector => {
    if (!selector.compounds.some(compound => readsClassAttribute(compound))) return false;
    issues.push({
      rule: 'class-attribute-selector',
      boundary: owners[0].label,
      location: styleRef,
      message: `${quoted(selector)} reads the class attribute, so the reach rules cannot read this class. Fix: select this class with a dot, as ".name", in ${styleRef}.`
    });
    return true;
  }));
  return issues;
}

function checkForeignParts(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => forEachSelector(rule, selector => {
    const subject = selector.compounds.at(-1);
    const part = subject && foreignParts(subject, context, owners)[0];
    if (part) {
      issues.push({
        rule: 'reach-foreign-part',
        boundary: owners[0].label,
        location: styleRef,
        message: `${quoted(selector)} selects the class "${part.name}"${part.bySource ? `, which only the source of ${part.owner.kind} "${part.owner.id}" holds` : ` in the namespace of ${part.owner.kind} "${part.owner.id}"`}. Fix: delete this rule from ${styleRef}, and add a variant to that reusable in its own stylesheet.`
      });
      return true;
    }
    const read = selector.compounds.flatMap(compound => readForeignParts(compound, context, owners))[0];
    if (!read) return false;
    const { kind, id } = read.owner;
    issues.push({
      rule: 'reach-foreign-part',
      boundary: owners[0].label,
      location: styleRef,
      message: `${quoted(selector)} reads the class "${read.name}" inside ${read.pseudo}(), and ${read.bySource ? `only the source of ${kind} "${id}" holds that class` : `that class is in the namespace of ${kind} "${id}"`}. Fix: read the root of ${kind} "${id}" in place of that class in ${styleRef}, as [data-blueprint-${kind}="${id}"], with its data-blueprint-state, data-blueprint-variant, or data-blueprint-size attribute when the rule depends on one.`
    });
    return true;
  }));
  return issues;
}

/** True when a compound has no class and no boundary attribute, so that any element of its type can match, in a reusable too. One `:is()` whose every branch pins its subject pins the compound. */
function selectsOnlyAnElement(compound: CssCompound): boolean {
  if (compound.classes.length > 0) return false;
  if (compound.attributes.some(match => ROOT_ATTRIBUTE_KINDS.some(kind => match.name === `data-blueprint-${kind}`))) return false;
  if (compound.alternatives.some(branches => branches.length > 0 && branches.every(branch => {
    const subject = branch.compounds.at(-1);
    return subject !== undefined && !selectsOnlyAnElement(subject);
  }))) return false;
  return compound.elements.length > 0 || compound.attributes.length === 0;
}

interface Crossing {
  anchor: CssCompound | 'none';
  /** The selector, or the branch, that holds the descendant combinator. */
  selector: CssSelector;
  combinator: number;
}

type AnchorWalk = Crossing | 'pinned' | 'open';

/** From the subject to the left: a descendant combinator gives an anchor, a pinned element first gives `pinned`, and the start of the selector gives `open`. */
function walkToAnchor(selector: CssSelector): AnchorWalk {
  for (let index = selector.compounds.length - 1; index >= 0; index -= 1) {
    const compound = selector.compounds[index];
    if (!selectsOnlyAnElement(compound)) return 'pinned';
    const groups = compound.alternatives.map(branches => branches.map(walkToAnchor));
    const crossing = groups.flat().find((walk): walk is Crossing => typeof walk === 'object');
    if (crossing) return crossing;
    if (groups.some(walks => walks.length > 0 && walks.every(walk => walk === 'pinned'))) return 'pinned';
    if (index > 0 && selector.combinators[index - 1] === ' ') {
      return { anchor: selector.compounds.slice(0, index).reverse().find(earlier => !selectsOnlyAnElement(earlier)) ?? 'none', selector, combinator: index - 1 };
    }
  }
  return 'open';
}

/** The element nearest the subject that the selector names by more than its type, after a descendant combinator that leaves the subject free. */
export function descendantAnchor(selector: CssSelector): CssCompound | 'none' | undefined {
  const walk = walkToAnchor(selector);
  return typeof walk === 'object' ? walk.anchor : undefined;
}

function classedElements(boundary: Boundary, context: StyleContext): readonly ClassedElement[] {
  const source = context.bundle.prototypeSourceContents[boundary.source] ?? '';
  const known = context.classedElements.get(source);
  if (known) return known;
  const tokens = listMarkupTokens(source);
  const elements: ClassedElement[] = [];
  tokens.forEach((token, index) => {
    if (token.kind !== 'open') return;
    const classes = token.attributes.find(attribute => attribute.name === 'class')?.value.split(/\s+/).filter(Boolean) ?? [];
    if (classes.length === 0) return;
    const close = elementCloseIndex(tokens, index);
    const holdsReusable = close > index && tokens.slice(index + 1, close).some(inner => inner.kind === 'open' && inner.name === 'blueprint-use');
    elements.push({ classes, holdsReusable });
  });
  context.classedElements.set(source, elements);
  return elements;
}

/** A class on no element of the boundary can name an element in a placed reusable, unless the namespace of the boundary holds it. */
function classesCanHoldReusable(classes: readonly string[], context: StyleContext, owners: Boundary[]): boolean {
  const named = owners.flatMap(owner => classedElements(owner, context)).filter(element => classes.every(name => element.classes.includes(name)));
  if (named.length > 0) return named.some(element => element.holdsReusable);
  return !classes.some(name => owners.some(owner => isOwnClass(name, owner)));
}

/** Each set of classes that names this compound, or nothing when a root attribute or a branch without a class names it. */
function classSetsOf(compound: CssCompound): ReadonlyArray<readonly string[]> | undefined {
  if (compound.classes.length > 0) return [compound.classes];
  if (compound.alternatives.length === 0) return undefined;
  const sets: Array<readonly string[]> = [];
  for (const branch of compound.alternatives.flat()) {
    const subject = branch.compounds.at(-1);
    const inner = subject && classSetsOf(subject);
    if (!inner) return undefined;
    sets.push(...inner);
  }
  return sets;
}

/**
 * The selector with a child combinator in place of the descendant combinator that crosses, when that combinator is not in a branch.
 * A nested selector without `&` starts with the `:is()` of its parent, so the form leaves that compound out.
 */
function childCombinatorForm(selector: CssSelector): string | undefined {
  const walk = walkToAnchor(selector);
  if (typeof walk !== 'object' || walk.selector !== selector || (selector.nested && selector.text.includes('&'))) return undefined;
  const form = selector.compounds.map((compound, index) => {
    if (index === 0) return compound.text;
    const combinator = index - 1 === walk.combinator ? '>' : selector.combinators[index - 1];
    return `${combinator === ' ' ? ' ' : ` ${combinator} `}${compound.text}`;
  }).join('').trim();
  return selector.nested ? form.slice(selector.compounds[0].text.length).trim() : form;
}

interface RootedSelector {
  /** The selector as the sheet holds it, before the start that selector-root asks for. */
  written: CssSelector;
  more: string;
}

function reachDescendantMessage(selector: CssSelector, styleRef: string, rooted?: RootedSelector): string {
  const subject = selector.compounds.at(-1);
  const childForm = childCombinatorForm(selector);
  const fix = childForm === undefined
    ? `use a child combinator from an element that this boundary owns, such as ".part > ${subject?.elements[0] ?? subject?.text ?? '*'}", in place of the descendant combinator in ${styleRef}`
    : `write "${childForm}" in place of this selector in ${styleRef}${rooted?.more ?? ''}, so that the subject is a child of an element that this boundary owns`;
  const lead = rooted ? `selector "${rooted.written.text}" with the root that selector-root asks for, "${selector.text}",` : quoted(selector);
  return `${lead} has a type or universal subject after a descendant combinator, and the element before that combinator can hold a reusable that this boundary places. Blueprint does not read the source of a placed reusable, so it cannot tell that the subject stays outside it. Fix: ${fix}. Or select a class of this boundary.`;
}

/** A descendant combinator from an element that holds no `<blueprint-use>` cannot cross into a reusable. */
function canCrossIntoReusable(selector: CssSelector, context: StyleContext, owners: Boundary[]): boolean {
  const anchor = descendantAnchor(selector);
  if (!anchor) return false;
  const sets = anchor === 'none' ? undefined : classSetsOf(anchor);
  return sets === undefined || sets.some(classes => classesCanHoldReusable(classes, context, owners));
}

/** Each project resets `box-sizing` this way, and no reusable carries the reset itself, so the rule leaves this one declaration. */
function isBoxSizingReset(rule: CssRule): boolean {
  return rule.declarations.length > 0 && rule.declarations.every(declaration => declaration.property === 'box-sizing');
}

/** The document element and body are never inside a boundary root, so a selector that names them reaches nothing once it starts at the root. */
function namesDocumentElement(selector: CssSelector): boolean {
  return selector.compounds.some(compound => compound.elements.some(name => name === 'html' || name === 'body') || /:root\b/i.test(compound.text));
}

/**
 * A selector that fails selector-root gets this check in the form that the selector-root Fix writes, so that one round shows both errors.
 * A nested selector already starts at its parent.
 */
function checkDescendantSubjects(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => {
    const placing = owners.filter(owner => owner.placesReusable);
    if (placing.length === 0) return;
    const reset = isBoxSizingReset(rule);
    forEachSelector(rule, written => {
      const { prefix, more } = ownerRootsPrefix(owners);
      const rooted = rule.nested || selectorStartsAt(written, owners) ? undefined : { written, more };
      if (rooted && namesDocumentElement(written)) return false;
      const selector = rooted ? readSelector(`${prefix} ${written.text}`) : written;
      if (!canCrossIntoReusable(selector, context, placing)) return false;
      if (reset && selector.compounds.at(-1)?.elements.includes('*')) return false;
      if (contextCompounds(selector).some(compound => passedThrough(compound, context, owners))) return false;
      issues.push({ rule: 'reach-descendant', boundary: owners[0].label, location: styleRef, message: reachDescendantMessage(selector, styleRef, rooted) });
      return true;
    });
  });
  return issues;
}

/** `display: none` changes no look of the placement, because it only takes the placement out of the layout. */
function placesTheElement(declaration: CssDeclaration): boolean {
  return LAYOUT_PROPERTIES.has(declaration.property) || (declaration.property === 'display' && declaration.value.toLowerCase() === 'none');
}

function checkReachIntoRoots(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => {
    const painted = [...new Set(rule.declarations.filter(declaration => !placesTheElement(declaration)).map(declaration => declaration.property))];
    if (painted.length === 0) return;
    forEachSelector(rule, selector => {
      const subject = selector.compounds.at(-1);
      const reached = subject && foreignRoots(subject, owners)[0];
      if (reached === undefined) return false;
      issues.push({
        rule: 'reach-root',
        boundary: owners[0].label,
        location: styleRef,
        message: `${quoted(selector)} reaches the root of ${reached} and sets ${painted.join(', ')}. Fix: delete ${painted.join(', ')} from this rule in ${styleRef}, and add a variant with them to that reusable. A rule on another root sets only margin, size, position, inset, z-index, translate, flex and grid placement, order, self alignment, and display: none.`
      });
      return true;
    });
  });
  return issues;
}

function checkForwardedClasses(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => {
    const painted = [...new Set(rule.declarations.filter(declaration => !placesTheElement(declaration)).map(declaration => declaration.property))];
    if (painted.length === 0) return;
    forEachSelector(rule, selector => {
      const subject = selector.compounds.at(-1);
      if (!subject || foreignParts(subject, context, owners).length > 0) return false;
      const forwarded = forwardedClassesIn(subject, owners)[0];
      if (forwarded === undefined) return false;
      issues.push({
        rule: 'reach-forwarded',
        boundary: owners[0].label,
        location: styleRef,
        message: `${quoted(selector)} reaches the root that <blueprint-use class="${forwarded}"> places, and sets ${painted.join(', ')}. Fix: delete ${painted.join(', ')} from this rule in ${styleRef}, and add a variant with them to that reusable in its own stylesheet.`
      });
      return true;
    });
  });
  return issues;
}

function exactVariantValues(compounds: readonly CssCompound[]): string[] {
  return compounds.flatMap(compound => [
    ...compound.attributes.flatMap(attribute => (attribute.name === 'data-blueprint-variant' && attribute.operator === '=' && attribute.value !== undefined ? [attribute.value] : [])),
    ...[...compound.alternatives, ...compound.conditions.map(condition => condition.selectors)].flatMap(branches => branches.flatMap(branch => exactVariantValues(branch.compounds)))
  ]);
}

/** A placement can list several variants, so only the word form selects a variant of each placement that lists it. */
function checkVariantSelectors(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachRule(context, (rule, styleRef, owners) => {
    forEachSelector(rule, selector => {
      const values = [...new Set(exactVariantValues((selector.nested ? readSelector(selector.text) : selector).compounds))];
      for (const value of values) {
        const ids = value.split(/\s+/).filter(Boolean);
        const words = ids.map(id => `[data-blueprint-variant~="${id}"]`).join('');
        issues.push({
          rule: 'variant-selector',
          boundary: owners[0].label,
          location: styleRef,
          message: ids.length === 1
            ? `${quoted(selector)} selects a variant with [data-blueprint-variant="${value}"], which matches only a placement with that one variant. Fix: write ${words} in ${styleRef}, or run the migrate tool, which rewrites each one.`
            : `${quoted(selector)} selects a variant with [data-blueprint-variant="${value}"], which matches only a placement that lists these variants in this order. Fix: write ${words} in ${styleRef}.`
        });
      }
      return values.length > 0;
    });
  });
  return issues;
}

function checkImportant(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  forEachSheet(context, (styleRef, css, label) => {
    for (const declaration of listCssDeclarations(css)) {
      if (!declaration.important) continue;
      issues.push({
        rule: 'important',
        boundary: label,
        location: styleRef,
        message: `${declaration.property}: "${declaration.value}" uses !important. Fix: delete !important from this declaration in ${styleRef}.`
      });
    }
  });
  return issues;
}

/** A token group restates a role when one of its colors has the id of a color in another group. */
function checkParallelPalettes(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  const firstGroup = new Map<string, string>();
  for (const group of context.bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      if (token.type !== 'color') continue;
      const earlier = firstGroup.get(token.id);
      if (earlier === undefined) {
        firstGroup.set(token.id, group.id);
      } else if (earlier !== group.id) {
        issues.push({
          rule: 'parallel-palette',
          boundary: `tokenGroup.${group.id}`,
          location: 'tokens.json',
          message: `color token "${token.id}" restates the role "${earlier}.${token.id}". Fix: delete this token from tokens.json, and change the value of "${earlier}.${token.id}", or give this token an id that names its new meaning.`
        });
      }
    }
  }
  return issues;
}

function checkTokenPrefixes(context: StyleContext): StyleRuleIssue[] {
  const issues: StyleRuleIssue[] = [];
  for (const group of context.bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      if (typeof token.styleRef !== 'string' || token.styleRef.startsWith('--app-')) continue;
      issues.push({
        rule: 'token-prefix',
        boundary: `tokenGroup.${group.id}`,
        location: 'tokens.json',
        message: `token "${token.id}" has styleRef "${token.styleRef}", which starts a second namespace. Fix: set styleRef of this token to "--app-${group.id}-${token.id}".`
      });
    }
  }
  return issues;
}

function placeholderIn(text: string): string | undefined {
  if (WHOLE_VALUE_PLACEHOLDER.test(text)) return text.trim();
  return (PLACEHOLDER_MARKERS.exec(text) ?? PLACEHOLDER_PHRASES.exec(text))?.[0];
}

function walkStrings(value: unknown, path: string, visit: (text: string, path: string) => void): void {
  if (typeof value === 'string') {
    visit(value, path);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => walkStrings(item, `${path}[${index}]`, visit));
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) walkStrings(item, path ? `${path}.${key}` : key, visit);
  }
}

function checkPlaceholderText(context: StyleContext): StyleRuleIssue[] {
  const { bundle } = context;
  const files: Array<[string, unknown]> = [
    ['manifest.json', bundle.manifest],
    ['tokens.json', bundle.tokens],
    ['primitives.json', bundle.primitives],
    ['components.json', bundle.components],
    ['screens.json', bundle.screens],
    ...(bundle.brand ? [['brand.json', bundle.brand] as [string, unknown]] : [])
  ];
  const issues: StyleRuleIssue[] = [];
  for (const [file, content] of files) {
    walkStrings(content, '', (text, path) => {
      const placeholder = placeholderIn(text);
      if (placeholder === undefined) return;
      issues.push({
        rule: 'placeholder-text',
        boundary: file,
        location: path,
        message: `holds the placeholder "${placeholder}". Fix: replace "${placeholder}" at ${path} in ${file} with the real text or path.`
      });
    });
  }
  return issues;
}

/** Each check is named in this table, so that a test can read the rule of each issue. */
const BASE_SHEET_FORMS = 'A base sheet selects only :root, html, body, type selectors, *, and their pseudo-elements.';
const MOTION_PROPERTY_PREFIXES = ['animation', 'transition'];

function baseSelectorPart(compound: CssCompound): string | undefined {
  if (compound.classes.length > 0) return 'a class';
  if (compound.ids.length > 0) return 'an id';
  if (compound.attributes.length > 0) return 'an attribute';
  const pseudoClass = [...compound.pseudoClasses.filter(name => name !== ':root'), ...compound.conditions.map(condition => condition.pseudo)][0];
  if (pseudoClass) return `the pseudo-class "${pseudoClass}"`;
  for (const branch of compound.alternatives.flat()) {
    const part = branch.compounds.map(baseSelectorPart).find(Boolean);
    if (part) return part;
  }
  return undefined;
}

function isMotionProperty(property: string): boolean {
  return property === 'scroll-behavior' || MOTION_PROPERTY_PREFIXES.some(prefix => property === prefix || property.startsWith(`${prefix}-`));
}

function checkBaseSheet(context: StyleContext): StyleRuleIssue[] {
  const styleRef = context.baseSheet;
  const css = styleRef === undefined ? undefined : context.bundle.prototypeSourceContents[styleRef];
  if (styleRef === undefined || css === undefined) return [];
  const issues: StyleRuleIssue[] = [];
  const report = (message: string): void => {
    issues.push({ rule: 'base-sheet', boundary: BASE_SHEET_LABEL, location: styleRef, message });
  };
  for (const rule of listCssRules(css) ?? []) {
    forEachSelector(rule, selector => {
      const part = selector.compounds.map(baseSelectorPart).find(Boolean);
      if (part) report(`${quoted(selector)} selects ${part}. ${BASE_SHEET_FORMS} Fix: move this rule to a sheet of the reusable or the screen that owns the element.`);
      return part !== undefined;
    });
  }
  const blocks = listCssAtRules(css) ?? [];
  const allowed = (index: number): boolean => blocks[index].topLevel && blocks[index].reducedMotion;
  blocks.forEach((block, index) => {
    if (allowed(index)) {
      for (const property of block.properties.filter(name => !isMotionProperty(name))) {
        report(`sets ${property} in "${block.text}". This block can set only animation, transition, and scroll-behavior properties. Fix: move the ${property} declaration out of this block.`);
      }
    } else if (block.parent === undefined || allowed(block.parent)) {
      report(`holds "${block.text}". A base sheet holds only rules and "@media (prefers-reduced-motion: reduce)" blocks. Fix: move this block to a sheet of a screen, or delete it.`);
    }
  });
  return issues;
}

const STYLE_CHECKS: readonly StyleCheck[] = [
  checkInlineStyles,
  checkStyleElements,
  checkInlineSvgs,
  checkSvgPaintAttributes,
  checkPresentationalMarkup,
  checkUndeclaredVariables,
  checkLocalCustomProperties,
  checkUnmatchedExceptions,
  checkUnparsedStylesheets,
  checkSelectorRoots,
  checkUnnamedOwners,
  checkReachIntoRoots,
  checkReachThrough,
  checkForeignParts,
  checkClassAttributes,
  checkForwardedClasses,
  checkDescendantSubjects,
  checkVariantSelectors,
  checkImportant,
  checkParallelPalettes,
  checkTokenPrefixes,
  checkPlaceholderText,
  checkBaseSheet
];

/** These read the project as a whole, so a candidate file cannot change their result, or they need the whole file list of a boundary. */
const PROJECT_CHECKS: ReadonlySet<StyleCheck> = new Set([checkUnmatchedExceptions, checkParallelPalettes, checkTokenPrefixes, checkPlaceholderText, checkBaseSheet]);
const FILE_CHECKS = STYLE_CHECKS.filter(check => !PROJECT_CHECKS.has(check));

export function collectStyleRuleIssues(bundle: BlueprintProjectBundle<PrototypeAsset>): StyleRuleIssue[] {
  const context = createStyleContext(bundle);
  return STYLE_CHECKS.flatMap(check => check(context));
}

/** The boundary of a screen with the files of another prototype. */
export function withScreenFiles(screen: Boundary, source: string, styles: string[], content: string | undefined): Boundary {
  return { ...screen, source, styles, ...readPlacements(content) };
}

/** A sheet that replaces a canonical sheet keeps the owners of that sheet, and promotion also writes the source that another screen shares. */
export function ownersAfterCopy(context: StyleContext, target: string, current: Boundary, screen: Boundary): Boundary[] {
  const owners = (context.owners.get(target) ?? []).map(owner => {
    if (owner === current) return screen;
    return owner.source === current.source ? { ...owner, source: screen.source, forwardedClasses: screen.forwardedClasses, placesReusable: screen.placesReusable } : owner;
  });
  return owners.includes(screen) ? owners : [screen, ...owners];
}

export function collectSourceIssues(context: StyleContext, boundary: Boundary): StyleRuleIssue[] {
  const scope = { ...context, sources: [boundary], owners: new Map<string, Boundary[]>(), baseSheet: undefined };
  return FILE_CHECKS.flatMap(check => check(scope));
}

export function collectStylesheetIssues(context: StyleContext, styleRef: string, owners: Boundary[]): StyleRuleIssue[] {
  const scope = { ...context, sources: [], owners: new Map([[styleRef, owners]]), baseSheet: undefined };
  return FILE_CHECKS.flatMap(check => check(scope));
}

export function collectExceptionIssues(context: StyleContext, boundaries: Boundary[]): StyleRuleIssue[] {
  return checkUnmatchedExceptions({ ...context, boundaries });
}

/** Each input that the reach checks read from a source. A sheet gives one result for two sources with the same key. */
export function placementKey(boundary: Boundary, context: StyleContext): string {
  return JSON.stringify([[...boundary.forwardedClasses].sort(), boundary.placesReusable, classedElements(boundary, context)]);
}

export function styleRuleMessage(issue: StyleRuleIssue): string {
  return `${issue.boundary} ${issue.location} ${issue.message}`;
}
