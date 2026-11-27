/** The one reader of governed prototype CSS, so it stays a leaf module that imports nothing else from Blueprint. */
import { colorsNamed, parse as parseColor } from 'culori';
import type { AtRule, ChildNode, Declaration, Input, Root, Rule } from 'postcss';
import parse from 'postcss/lib/parse';
import tokenize from 'postcss/lib/tokenize';
import selectorParser from 'postcss-selector-parser';
import valueParser from 'postcss-value-parser';

export interface CssDeclaration {
  /** Lowercase, because CSS property names ignore case. */
  property: string;
  /** Holds any `!important`, because a finding quotes the value as written. */
  value: string;
  hasColorLiteral: boolean;
  /** Named colors in a property that paints, because the same word names something else in other properties. */
  namedColors: string[];
  lengths: string[];
  /** Each custom property that the value reads with `var()`. */
  variables: string[];
  important: boolean;
  /** A descriptor of an `@font-face` rule names the family that it declares, and paints nothing. */
  inFontFace: boolean;
}

export interface CssAttributeMatch {
  name: string;
  /** Absent when the selector tests only that the attribute exists. */
  value?: string;
  /** Absent when the selector tests only that the attribute exists. */
  operator?: string;
}

export interface CssCondition {
  pseudo: ':not' | ':has';
  selectors: CssSelector[];
}

/** One element in a selector: the simple selectors between two combinators. */
export interface CssCompound {
  /** As written, with white space collapsed. */
  text: string;
  attributes: CssAttributeMatch[];
  classes: string[];
  /** Each type selector and each `*` in this compound. */
  elements: string[];
  /** The branches of each `:is()` and `:where()` in this compound. `:not()` and `:has()` select nothing, so they stay out. */
  alternatives: CssSelector[][];
  /** The arguments of each `:not()` and `:has()` in this compound, which read the elements that they name. */
  conditions: CssCondition[];
  /** Lowercase with 2 colons, also for a legacy form such as `:before`. */
  pseudoElements: string[];
  ids: string[];
  /** Lowercase, such as `:root` and `:hover`. The branches of `:is()`, `:where()`, `:not()`, and `:has()` stay in `alternatives` and `conditions`. */
  pseudoClasses: string[];
}

export interface CssSelector {
  /** As written, so that a finding quotes text that the sheet holds. */
  text: string;
  /** Empty when the selector does not parse. */
  compounds: CssCompound[];
  /** `combinators[i]` joins `compounds[i]` and `compounds[i + 1]`. A descendant combinator is one space. */
  combinators: string[];
  /** In a nested rule, the compounds read this selector with `:is(<parent>)` in place of `&`, or before it when it has no `&`. */
  nested?: {
    parent: CssSelector;
    /** The place of the written selector in its rule, because each parent selector gives one copy of it. */
    index: number;
  };
}

export interface CssRule {
  /** A nested rule holds one copy of each selector for each selector of its parent. */
  selectors: CssSelector[];
  nested: boolean;
  /** Also each declaration in an at-rule inside this rule, because it applies to the selectors of this rule. */
  declarations: CssDeclaration[];
}

export interface CssViewportRule extends CssRule {
  /** True when enclosed by a runtime media query or conditional at-rule (`@supports`, `@container`, etc.). */
  conditional: boolean;
}

/** A piece with `selectors` is one whole rule, so that a caller can drop it when no selector can match. */
export interface CssOutputItem {
  text: string;
  selectors?: CssSelector[];
  variables: string[];
}

/** One at-rule with a block, such as `@media`, in a sheet. */
export interface CssAtRuleBlock {
  /** As written, with white space collapsed, such as `@media (min-width: 600px)`. */
  text: string;
  topLevel: boolean;
  reducedMotion: boolean;
  /** The index in the list of the nearest at-rule that holds this one. */
  parent?: number;
  /** Lowercase, once each, for each declaration anywhere in the block. */
  properties: string[];
}

export interface CssFontFace {
  family: string;
  /** Each file that `url()` names, as written. */
  urls: string[];
  /** Each `src` entry that is not a `url()`, such as `local()`. */
  otherSources: string[];
  /** The rule as written, because the canvas installs each project font in its own document. */
  text: string;
}

export interface FontValue {
  form: 'shorthand' | 'family-list' | 'length' | 'weight' | 'line-height' | 'casing' | 'normal' | 'other';
  /** Each family that the value names in text. A `var()` names no family, because the token that it reads does. */
  families: string[];
}

export interface CssAttributeSelector {
  name: string;
  operator: '=' | '~=';
  value: string;
  quote: string;
  start: number;
  end: number;
}

interface CssUrl {
  start: number;
  end: number;
  value: string;
}

interface CssReferences {
  urls: CssUrl[];
  hasImport: boolean;
}

interface CssEdit {
  start: number;
  end: number;
  text: string;
}

interface CssSheet {
  rules?: CssRule[] | null;
  viewportRules?: Map<string, CssViewportRule[] | null>;
  fontFaces?: CssFontFace[];
  declarations?: CssDeclaration[];
  references?: CssReferences;
  selectorRanges?: Array<[number, number]>;
  outputItems?: CssOutputItem[] | null;
}

const MEMO_LIMIT = 2048;
const REFERENCE_TEXT = /url\(|@import/i;
const URL_TEXT = /url\(|image-set\(/i;
const LEGACY_PSEUDO_ELEMENTS: ReadonlySet<string> = new Set([':before', ':after', ':first-line', ':first-letter']);
const IMAGE_SET_NAME = /^(-webkit-)?image-set$/i;
const IMPORT_RULE_NAME = /^import\b/i;
const HEX_COLOR = /#[0-9a-f]{3,8}\b/i;
const WHOLE_HEX_COLOR = /^#[0-9a-f]{3,8}$/i;
const COLOR_FUNCTION_NAME = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)$/i;
const LENGTH_IN_WORD = /(?<![\w.#-])-?(?:\d*\.)?\d+(?:px|rem|em)\b/gi;
const LENGTH_VALUE = /^-?(?:\d*\.)?\d+(?:px|rem|em)$/;
const IMPORTANT = /!\s*important\s*$/i;
const QUOTED = /^(["']).*\1$/s;
const COMMENT_OR_STRING = /\/\*[\s\S]*?\*\/|("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')/g;
const ATTRIBUTE_SELECTOR_OR_SKIPPED_TEXT = /\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\[\s*([-\w]+)\s*(~?=)\s*(['"]?)([^'"\]\s]+)\3\s*\]/g;
const COMPOUND_BOUNDARY = /[\s,>+~{};]/;
const RAW_NEWLINE = /(?<!\\)(?:\\\\)*[\n\r\f]/;
const URL_TOKEN_THAT_POSTCSS_SPLITS = /url\([ \t\n\r\f]*(?![ \t\n\r\f"'])(?:[^)\\]|\\[\s\S])*?(?:\/\*|["'])/i;

const LEGACY_IMPORT = /@import\b/i;
const LEGACY_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const LEGACY_COMMENT = /\/\*[\s\S]*?\*\//g;
const LEGACY_DECLARATION = /([-\w]+)\s*:\s*([^;{}]+?)\s*(?=;|})/g;

const PAINTING_PROPERTIES = new Set([
  'accent-color',
  'backdrop-filter',
  'background',
  'background-color',
  'background-image',
  'border',
  'border-block',
  'border-block-color',
  'border-block-end',
  'border-block-end-color',
  'border-block-start',
  'border-block-start-color',
  'border-bottom',
  'border-bottom-color',
  'border-color',
  'border-inline',
  'border-inline-color',
  'border-inline-end',
  'border-inline-end-color',
  'border-inline-start',
  'border-inline-start-color',
  'border-left',
  'border-left-color',
  'border-right',
  'border-right-color',
  'border-top',
  'border-top-color',
  'box-shadow',
  'caret-color',
  'color',
  'column-rule',
  'column-rule-color',
  'fill',
  'filter',
  'flood-color',
  'lighting-color',
  'outline',
  'outline-color',
  'scrollbar-color',
  'stop-color',
  'stroke',
  'text-decoration',
  'text-decoration-color',
  'text-emphasis',
  'text-emphasis-color',
  'text-shadow'
]);
const COLOR_NAMES: ReadonlySet<string> = new Set(Object.keys(colorsNamed));
const COLOR_KEYWORDS: ReadonlySet<string> = new Set([
  'currentcolor',
  'accentcolor',
  'accentcolortext',
  'activetext',
  'buttonborder',
  'buttonface',
  'buttontext',
  'canvas',
  'canvastext',
  'field',
  'fieldtext',
  'graytext',
  'highlight',
  'highlighttext',
  'linktext',
  'mark',
  'marktext',
  'selecteditem',
  'selecteditemtext',
  'visitedtext'
]);
const SELECTOR_ALTERNATIVES = new Set([':is', ':where', ':matches', ':any', ':-webkit-any', ':-moz-any']);
const SELECTOR_CONDITIONS: ReadonlySet<string> = new Set([':not', ':has']);
const LENGTH_FUNCTIONS = new Set(['calc', 'clamp', 'max', 'min']);
const RELATIVE_COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color']);
const TRACK_KEYWORDS = new Set(['auto', 'max-content', 'min-content']);
const FLEX_UNITS = new Set(['fr']);
const REPEAT_COUNT_KEYWORDS = new Set(['auto-fill', 'auto-fit']);
const GRADIENT_FUNCTION = /^(?:repeating-)?(?:linear|radial|conic)-gradient$/;
const GRID_LINE_NAMES = /\[[^\]]*\]/g;
const LENGTH_UNITS = new Set([
  'cap', 'ch', 'cm', 'cqb', 'cqh', 'cqi', 'cqmax', 'cqmin', 'cqw', 'dvb', 'dvh', 'dvi', 'dvmax', 'dvmin', 'dvw', 'em', 'ex', 'ic', 'in', 'lh',
  'lvb', 'lvh', 'lvi', 'lvmax', 'lvmin', 'lvw', 'mm', 'pc', 'pt', 'px', 'q', 'rem', 'rlh', 'svb', 'svh', 'svi', 'svmax', 'svmin', 'svw', 'vb',
  'vh', 'vi', 'vmax', 'vmin', 'vw'
]);
const CONTAINER_QUERY_LENGTH_UNITS: ReadonlySet<string> = new Set(['cqi', 'cqw', 'cqb', 'cqh', 'cqmin', 'cqmax']);
const TIME_UNITS = new Set(['ms', 's']);
const ANGLE_UNITS = new Set(['deg', 'grad', 'rad', 'turn']);
const EASING_KEYWORDS = new Set(['ease', 'ease-in', 'ease-in-out', 'ease-out', 'linear', 'step-end', 'step-start']);
const EASING_FUNCTIONS = new Set(['cubic-bezier', 'linear', 'steps']);
const FONT_SHORTHAND_LEAD = new Set(['bold', 'bolder', 'condensed', 'expanded', 'italic', 'lighter', 'normal', 'oblique', 'small-caps']);
const STROKE_STYLE_KEYWORDS = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
const VISIBLE_LINE_STYLE_KEYWORDS = new Set(['dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
const BORDER_WIDTH_KEYWORDS = new Set(['thin', 'medium', 'thick']);
const CSS_WIDE_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
const MATH_FUNCTIONS = new Set([
  'calc', 'min', 'max', 'clamp', 'abs', 'sign', 'round', 'mod', 'rem', 'pow', 'sqrt', 'hypot', 'log', 'exp',
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2'
]);
const MATH_KEYWORDS = new Set(['nearest', 'up', 'down', 'to-zero', 'e', 'pi', 'infinity', '-infinity', 'nan']);
const FONT_CASING_KEYWORDS = new Set(['none', 'uppercase', 'lowercase', 'capitalize', 'full-width', 'full-size-kana']);
const TEXT_TRANSFORM_UNTOKENIZED_KEYWORDS = new Set(['uppercase', 'lowercase', 'capitalize', 'full-width', 'full-size-kana', 'math-auto']);
const FONT_WEIGHT_KEYWORDS = new Set(['bold', 'bolder', 'lighter']);
const FONT_WEIGHT_UNTOKENIZED_KEYWORDS = new Set(['normal', 'bold', 'bolder', 'lighter']);
const SURFACE_FILTER_PERCENT_OR_NUMBER = new Set(['brightness', 'contrast', 'grayscale', 'invert', 'opacity', 'saturate', 'sepia']);
const SPACING_EDGE_NAMES = ['top', 'right', 'bottom', 'left', 'inline', 'block'] as const;
const STRICT_SPACING_PROPERTIES = new Set([
  'gap',
  'row-gap',
  'column-gap',
  '--blueprint-container-padding',
  ...['margin', 'padding'].flatMap(base => [
    base,
    ...SPACING_EDGE_NAMES.flatMap(edge => [`${base}-${edge}`, `${base}-${edge}-start`, `${base}-${edge}-end`])
  ])
]);
const STRICT_RADIUS_PROPERTIES = new Set([
  'border-radius',
  '--blueprint-container-radius',
  '--blueprint-default-radius',
  ...['top', 'bottom', 'start', 'end'].flatMap(block => ['left', 'right', 'start', 'end'].map(inline => `border-${block}-${inline}-radius`))
]);
const STRICT_STROKE_SHORTHAND_PROPERTIES = new Set([
  'border',
  'outline',
  'column-rule',
  ...SPACING_EDGE_NAMES.flatMap(edge => [`border-${edge}`, `border-${edge}-start`, `border-${edge}-end`])
]);
const STRICT_STROKE_WIDTH_PROPERTIES = new Set([
  'border-width',
  'outline-width',
  'outline-offset',
  'stroke-width',
  'text-decoration-thickness',
  'column-rule-width',
  ...SPACING_EDGE_NAMES.flatMap(edge => [`border-${edge}-width`, `border-${edge}-start-width`, `border-${edge}-end-width`])
]);
const STRICT_STROKE_STYLE_PROPERTIES = new Set([
  'border-style',
  'outline-style',
  'column-rule-style',
  ...SPACING_EDGE_NAMES.flatMap(edge => [`border-${edge}-style`, `border-${edge}-start-style`, `border-${edge}-end-style`])
]);
const STRICT_SHADOW_PROPERTIES = new Set(['box-shadow', 'text-shadow']);

const sheets = new Map<string, CssSheet>();

function sheetFor(css: string): CssSheet {
  let sheet = sheets.get(css);
  if (!sheet) {
    if (sheets.size >= MEMO_LIMIT) {
      sheets.delete(sheets.keys().next().value as string);
    }
    sheet = {};
    sheets.set(css, sheet);
  }
  return sheet;
}

/** Postcss throws on CSS that browsers recover from, so `legacy` keeps the regex reading for those sheets. */
function readSheet<T>(css: string, read: (root: Root, text: string) => T | undefined, legacy: (text: string) => T): T {
  try {
    // Postcss drops a byte order mark, which would shift every offset.
    const first = css.charCodeAt(0);
    const text = first === 0xfeff || first === 0xfffe ? ` ${css.slice(1)}` : css;
    // `map: false` stops postcss from reading a file that a sourceMappingURL comment names.
    return read(parse(text, { map: false }) as Root, text) ?? legacy(css);
  } catch {
    return legacy(css);
  }
}

/** White space inside a string paints under `white-space: pre`, so it stays. */
export function collapseCssWhitespace(text: string): string {
  return text.replace(/("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')|\s+/g, (_match, string?: string) => string ?? ' ');
}

export function isCssLengthLiteral(value: string): boolean {
  return LENGTH_VALUE.test(value);
}

export function listCssDeclarations(css: string): readonly CssDeclaration[] {
  const sheet = sheetFor(css);
  sheet.declarations ??= readSheet(css, parsedDeclarations, legacyDeclarations);
  return sheet.declarations;
}

function parsedDeclarations(root: Root, css: string): CssDeclaration[] | undefined {
  if (URL_TOKEN_THAT_POSTCSS_SPLITS.test(css)) return undefined;
  const declarations: CssDeclaration[] = [];
  root.walkDecls(declaration => {
    const { start, propertyEnd, valueStart, valueEnd } = declarationRange(declaration, css);
    const written = css.slice(start, propertyEnd);
    const parent = declaration.parent as Rule | AtRule | undefined;
    const inFontFace = parent?.type === 'atrule' && parent.name.toLowerCase() === 'font-face';
    declarations.push({ ...describeDeclaration(written.startsWith('*') ? written.slice(1) : written, css.slice(valueStart, valueEnd)), inFontFace });
  });
  return declarations;
}

/** Postcss moves a leading `*` or `_` hack out of the property name, but the source offset still points at it. */
function declarationRange(declaration: Declaration, css: string): { start: number; propertyEnd: number; valueStart: number; valueEnd: number } {
  const start = declaration.source?.start?.offset as number;
  const end = declaration.source?.end?.offset as number;
  const propertyEnd = start + (css.startsWith(declaration.prop, start) ? 0 : 1) + declaration.prop.length;
  return {
    start,
    propertyEnd,
    valueStart: propertyEnd + (declaration.raws.between as string).length,
    valueEnd: css[end - 1] === ';' ? end - 1 : end
  };
}

function legacyDeclarations(css: string): CssDeclaration[] {
  return [...css.replace(LEGACY_COMMENT, '').matchAll(LEGACY_DECLARATION)].map(match => describeDeclaration(match[1], match[2]));
}

function describeDeclaration(property: string, written: string): CssDeclaration {
  const withoutComments = written.includes('/*') ? written.replace(COMMENT_OR_STRING, (_text, string?: string) => string ?? '') : written;
  const value = collapseCssWhitespace(withoutComments.trim());
  const declaration: CssDeclaration = {
    property: property.toLowerCase(),
    value,
    hasColorLiteral: false,
    namedColors: [],
    lengths: [],
    variables: [],
    important: IMPORTANT.test(value),
    inFontFace: false
  };
  try {
    const nodes = valueParser(value).nodes;
    readLiterals(nodes, declaration);
    readVariables(nodes, declaration.variables);
  } catch {
    // A stack overflow on absurd nesting must not stop validation.
    return declaration;
  }
  return declaration;
}

function readLiterals(nodes: valueParser.Node[], declaration: CssDeclaration): void {
  for (const node of nodes) {
    if (node.type !== 'word' && node.type !== 'function') continue;
    if (HEX_COLOR.test(node.value)) declaration.hasColorLiteral = true;
    if (node.type === 'word' && COLOR_NAMES.has(node.value.toLowerCase()) && paintsColor(declaration.property)) {
      declaration.namedColors.push(node.value);
    }
    for (const [length] of node.value.matchAll(LENGTH_IN_WORD)) declaration.lengths.push(length);
    if (node.type === 'function' && !isTokenReference(node)) {
      if (COLOR_FUNCTION_NAME.test(node.value) && !isRelativeColorFromVariable(node)) declaration.hasColorLiteral = true;
      readLiterals(node.nodes, declaration);
    }
  }
}

export function isPaintingCssProperty(property: string): boolean {
  return paintsColor(property);
}

function paintsColor(property: string): boolean {
  return property.startsWith('--') || PAINTING_PROPERTIES.has(property);
}

function readVariables(nodes: valueParser.Node[], variables: string[]): void {
  for (const node of nodes) {
    if (node.type !== 'function') continue;
    const first = node.nodes[0];
    if (node.value.toLowerCase() === 'var' && first?.type === 'word' && !variables.includes(first.value)) variables.push(first.value);
    readVariables(node.nodes, variables);
  }
}

/** Extracts custom property names referenced with `var()` in a CSS value or token expression. */
export function readCssVariables(value: string): string[] {
  const variables: string[] = [];
  try {
    readVariables(valueParser(value).nodes, variables);
  } catch {
    return [];
  }
  return variables;
}

/** A function in a fallback can hold a literal, so a `var()` counts as a reference only when each such function is one too. */
function isTokenReference(node: valueParser.FunctionNode): boolean {
  const name = node.value.toLowerCase();
  if (name.endsWith('url')) return true;
  return name.endsWith('var') && node.nodes.every(child => child.type !== 'function' || isTokenReference(child));
}

function isRelativeColorFromVariable(node: valueParser.Node): boolean {
  if (node.type !== 'function' || node.unclosed || !RELATIVE_COLOR_FUNCTIONS.has(node.value.toLowerCase())) return false;
  const args = node.nodes.filter(child => child.type !== 'space' && child.type !== 'comment');
  return (
    args.length >= 5 &&
    args[0].type === 'word' &&
    args[0].value.toLowerCase() === 'from' &&
    args[1].type === 'function' &&
    isVariable(args[1]) &&
    isTokenReference(args[1])
  );
}

function isZeroLengthOrNumber(node: valueParser.Node): boolean {
  if (node.type !== 'word') return false;
  const parsed = valueParser.unit(node.value);
  if (parsed === false || Number(parsed.number) !== 0) return false;
  const unit = parsed.unit.toLowerCase();
  return unit === '' || unit === '%' || LENGTH_UNITS.has(unit);
}

function isTokenVarCall(node: valueParser.Node): boolean {
  return node.type === 'function' && !node.unclosed && node.value.toLowerCase().endsWith('var') && isTokenReference(node);
}

function isTokenMathNode(node: valueParser.Node, options: { allowPercent: boolean }): boolean {
  if (node.type !== 'function' || node.unclosed || !MATH_FUNCTIONS.has(node.value.toLowerCase())) return false;
  let hasVar = false;
  const walk = (children: valueParser.Node[]): boolean => {
    for (const child of children) {
      if (child.type === 'space' || child.type === 'comment') continue;
      if (child.type === 'div') {
        if (child.value === ',' || child.value === '/') continue;
        return false;
      }
      if (child.type === 'function') {
        if (isTokenVarCall(child)) {
          hasVar = true;
          continue;
        }
        const name = child.value.toLowerCase();
        if (!child.unclosed && (name === '' || MATH_FUNCTIONS.has(name))) {
          if (!walk(child.nodes)) return false;
          continue;
        }
        return false;
      }
      if (child.type === 'word') {
        const lower = child.value.toLowerCase();
        if (lower === '+' || lower === '-' || lower === '*' || lower === '/' || MATH_KEYWORDS.has(lower)) continue;
        if (isZeroLengthOrNumber(child) || isPlainNumber(child) || isUnit(child, CONTAINER_QUERY_LENGTH_UNITS)) continue;
        if (options.allowPercent && isPercentage(child)) continue;
        return false;
      }
      return false;
    }
    return true;
  };
  return walk(node.nodes) && hasVar;
}

function hasColorLiteralInTree(nodes: valueParser.Node[]): boolean {
  for (const node of nodes) {
    if (node.type === 'word') {
      if (HEX_COLOR.test(node.value) || COLOR_NAMES.has(node.value.toLowerCase())) return true;
    } else if (node.type === 'function') {
      if (node.value.toLowerCase() === 'var' && isTokenReference(node)) continue;
      if (COLOR_FUNCTION_NAME.test(node.value) && !isRelativeColorFromVariable(node)) return true;
      if (hasColorLiteralInTree(node.nodes)) return true;
    }
  }
  return false;
}

function isTokenColorExpression(node: valueParser.Node): boolean {
  if (node.type !== 'function' || node.unclosed) return false;
  const lower = node.value.toLowerCase();
  if (lower === 'color-mix') return isColorMix(node) && !hasColorLiteralInTree(node.nodes);
  return isRelativeColorFromVariable(node) && !hasColorLiteralInTree(node.nodes);
}

function stripImportant(value: string): string {
  return value.replace(IMPORTANT, '').trim();
}

export type UntokenizedStyleCategory = 'spacing' | 'radius' | 'stroke' | 'shadow' | 'typography';

export interface UntokenizedStyleValue {
  category: UntokenizedStyleCategory;
  part: string;
}

/** Checks `font-size` values so only `var()`, `inherit`, or valid math over tokens are accepted. */
export function isTokenizedFontSizeValue(value: string): boolean {
  const stripped = stripImportant(value);
  if (!stripped) return false;
  try {
    const nodes = significantNodes(stripped);
    if (nodes.length !== 1) return false;
    const [only] = nodes;
    if (only.type === 'word') return only.value.toLowerCase() === 'inherit';
    return isTokenVarCall(only) || isTokenMathNode(only, { allowPercent: false });
  } catch {
    return false;
  }
}

/**
 * Inspects non-color governed CSS declarations for untokenized values, respecting scope rules
 * (screens permit spacing composition literals unless restated, while reusables enforce strict spacing too).
 */
export function findUntokenizedStyleValue(
  property: string,
  value: string,
  options: { strictSpacing: boolean }
): UntokenizedStyleValue | undefined {
  const stripped = stripImportant(value);
  if (!stripped) return undefined;
  let nodes: valueParser.Node[];
  try {
    nodes = significantNodes(stripped);
  } catch {
    return undefined;
  }
  if (nodes.length === 0) return undefined;
  if (nodes.length === 1 && nodes[0].type === 'word' && CSS_WIDE_KEYWORDS.has(nodes[0].value.toLowerCase())) {
    return undefined;
  }

  if (STRICT_SPACING_PROPERTIES.has(property)) {
    if (!options.strictSpacing) return undefined;
    const allowAuto = property.startsWith('margin');
    const allowNormal = property.endsWith('gap');
    for (const node of nodes) {
      if (isTokenReferenceNode(node) || isTokenMathNode(node, { allowPercent: true }) || isZeroLengthOrNumber(node)) continue;
      if (node.type === 'word') {
        const lower = node.value.toLowerCase();
        if ((allowAuto && lower === 'auto') || (allowNormal && lower === 'normal')) continue;
      }
      return { category: 'spacing', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  if (STRICT_RADIUS_PROPERTIES.has(property)) {
    for (const node of nodes) {
      if (node.type === 'div' && node.value === '/') continue;
      if (isTokenReferenceNode(node) || isTokenMathNode(node, { allowPercent: false }) || isZeroLengthOrNumber(node)) continue;
      return { category: 'radius', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  if (STRICT_STROKE_SHORTHAND_PROPERTIES.has(property)) {
    for (const node of nodes) {
      if (isTokenReferenceNode(node) || isTokenMathNode(node, { allowPercent: false }) || isZeroLengthOrNumber(node) || isTokenColorExpression(node)) {
        continue;
      }
      if (node.type === 'word') {
        const lower = node.value.toLowerCase();
        if (lower === 'none' || lower === 'hidden' || lower === 'transparent' || COLOR_KEYWORDS.has(lower)) continue;
        if (BORDER_WIDTH_KEYWORDS.has(lower) || VISIBLE_LINE_STYLE_KEYWORDS.has(lower) || lower === 'auto') {
          return { category: 'stroke', part: valueParser.stringify(node) };
        }
      }
      return { category: 'stroke', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  if (STRICT_STROKE_WIDTH_PROPERTIES.has(property)) {
    const isTextDecoration = property === 'text-decoration-thickness';
    for (const node of nodes) {
      if (isTokenReferenceNode(node) || isTokenMathNode(node, { allowPercent: false }) || isZeroLengthOrNumber(node)) continue;
      if (isTextDecoration && node.type === 'word') {
        const lower = node.value.toLowerCase();
        if (lower === 'auto' || lower === 'from-font') continue;
      }
      return { category: 'stroke', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  if (STRICT_STROKE_STYLE_PROPERTIES.has(property)) {
    for (const node of nodes) {
      if (isTokenReferenceNode(node)) continue;
      if (node.type === 'word') {
        const lower = node.value.toLowerCase();
        if (lower === 'none' || lower === 'hidden') continue;
        if (VISIBLE_LINE_STYLE_KEYWORDS.has(lower) || lower === 'auto') {
          return { category: 'stroke', part: valueParser.stringify(node) };
        }
      }
      return { category: 'stroke', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  if (STRICT_SHADOW_PROPERTIES.has(property)) {
    if (nodes.length === 1 && nodes[0].type === 'word' && nodes[0].value.toLowerCase() === 'none') return undefined;
    const allowInset = property === 'box-shadow';
    for (const segment of commaSegments(stripped)) {
      for (const node of segment) {
        if (isTokenReferenceNode(node) || isTokenMathNode(node, { allowPercent: false }) || isZeroLengthOrNumber(node) || isTokenColorExpression(node)) {
          continue;
        }
        if (node.type === 'word') {
          const lower = node.value.toLowerCase();
          if (lower === 'none' || lower === 'transparent' || COLOR_KEYWORDS.has(lower) || (allowInset && lower === 'inset')) continue;
        }
        return { category: 'shadow', part: valueParser.stringify(node) };
      }
    }
    return undefined;
  }

  if (property === 'font-weight') {
    for (const node of nodes) {
      if (isTokenReferenceNode(node) || isTokenMathNode(node, { allowPercent: false })) continue;
      if (node.type === 'word' && FONT_WEIGHT_UNTOKENIZED_KEYWORDS.has(node.value.toLowerCase())) {
        return { category: 'typography', part: valueParser.stringify(node) };
      }
      return { category: 'typography', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  if (property === 'line-height' || property === 'letter-spacing') {
    for (const node of nodes) {
      if (isTokenReferenceNode(node) || isTokenMathNode(node, { allowPercent: false }) || isZeroLengthOrNumber(node)) continue;
      if (node.type === 'word' && node.value.toLowerCase() === 'normal') continue;
      return { category: 'typography', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  if (property === 'text-transform') {
    for (const node of nodes) {
      if (isTokenReferenceNode(node)) continue;
      if (node.type === 'word') {
        const lower = node.value.toLowerCase();
        if (lower === 'none') continue;
        if (TEXT_TRANSFORM_UNTOKENIZED_KEYWORDS.has(lower)) return { category: 'typography', part: valueParser.stringify(node) };
      }
      return { category: 'typography', part: valueParser.stringify(node) };
    }
    return undefined;
  }

  return undefined;
}

function isTokenReferenceNode(node: valueParser.Node): boolean {
  return node.type === 'function' && isTokenReference(node);
}

/** `null` means that the sheet does not parse, so no rule can be read from it. */
export function listCssRules(css: string): readonly CssRule[] | null {
  const sheet = sheetFor(css);
  if (sheet.rules === undefined) {
    try {
      sheet.rules = parsedRules(parse(css, { map: false }) as Root);
    } catch {
      sheet.rules = null;
    }
  }
  return sheet.rules;
}

/** Extracts rules active at a static `(viewportWidth, viewportHeight)`, tagging runtime/conditional blocks. */
export function listCssRulesForViewport(
  css: string,
  viewportWidth: number,
  viewportHeight: number
): readonly CssViewportRule[] | null {
  const sheet = sheetFor(css);
  const key = `${viewportWidth}x${viewportHeight}`;
  let byViewport = sheet.viewportRules;
  if (!byViewport) {
    byViewport = new Map();
    sheet.viewportRules = byViewport;
  }
  if (!byViewport.has(key)) {
    try {
      const root = parse(css, { map: false }) as Root;
      const rules: CssViewportRule[] = [];
      let unsafeKeyframes = false;
      root.walkAtRules(atRule => {
        if (KEYFRAME_AT_RULE.test(atRule.name)) {
          atRule.walkDecls(decl => {
            if (decl.prop.toLowerCase() === 'display') unsafeKeyframes = true;
          });
        }
      });
      if (unsafeKeyframes) {
        byViewport.set(key, null);
      } else {
        collectViewportRules(root, viewportWidth, viewportHeight, false, undefined, rules);
        byViewport.set(key, rules);
      }
    } catch {
      byViewport.set(key, null);
    }
  }
  return byViewport.get(key) ?? null;
}

function collectViewportRules(
  container: Root | AtRule | Rule,
  viewportWidth: number,
  viewportHeight: number,
  conditional: boolean,
  parentCopies: SelectorCopy[] | undefined,
  out: CssViewportRule[]
): void {
  for (const node of container.nodes ?? []) {
    if (node.type === 'atrule') {
      const name = node.name.toLowerCase();
      if (KEYFRAME_AT_RULE.test(name) || !node.nodes) continue;
      let nextConditional = conditional;
      if (name === 'media') {
        const evaluated = evaluateMediaQueryList(node.params, viewportWidth, viewportHeight);
        if (evaluated === 'false') continue;
        if (evaluated !== 'true') nextConditional = true;
      } else if (name !== 'layer') {
        nextConditional = true;
      }
      collectViewportRules(node, viewportWidth, viewportHeight, nextConditional, parentCopies, out);
      continue;
    }
    if (node.type !== 'rule') continue;
    const own: SelectorCopy[] = parentCopies === undefined
      ? node.selectors.map(text => ({ selector: readSelector(text), resolved: text }))
      : parentCopies.flatMap(parentCopy => node.selectors.map((text, index) => {
          const resolved = withParent(text, parentCopy.resolved);
          return { selector: { ...readSelector(resolved), text: collapseCssWhitespace(text.trim()), nested: { parent: parentCopy.selector, index } }, resolved };
        }));
    const directDecls: CssDeclaration[] = [];
    for (const child of node.nodes ?? []) {
      if (child.type === 'decl') {
        directDecls.push(describeDeclaration(child.prop, `${child.value}${child.important ? ' !important' : ''}`));
      }
    }
    if (directDecls.length > 0) {
      out.push({
        selectors: own.map(copy => copy.selector),
        nested: parentCopies !== undefined,
        declarations: directDecls,
        conditional
      });
    }
    collectViewportRules(node, viewportWidth, viewportHeight, conditional, own, out);
  }
}

interface SelectorCopy {
  selector: CssSelector;
  /** The selector with each parent in place, which a nested rule inside it reads as its parent. */
  resolved: string;
}

function parsedRules(root: Root): CssRule[] {
  const rules: CssRule[] = [];
  const copies = new Map<Rule, SelectorCopy[]>();
  root.walkRules(rule => {
    const parent = rule.parent as ChildNode | Root;
    if (parent.type === 'atrule' && (parent as AtRule).name.toLowerCase().endsWith('keyframes')) return;
    const outer = enclosingRule(rule);
    const own: SelectorCopy[] = outer === undefined
      ? rule.selectors.map(text => ({ selector: readSelector(text), resolved: text }))
      : (copies.get(outer) ?? []).flatMap(parentCopy => rule.selectors.map((text, index) => {
          const resolved = withParent(text, parentCopy.resolved);
          return { selector: { ...readSelector(resolved), text: collapseCssWhitespace(text.trim()), nested: { parent: parentCopy.selector, index } }, resolved };
        }));
    copies.set(rule, own);
    rules.push({ selectors: own.map(copy => copy.selector), nested: outer !== undefined, declarations: ruleDeclarations(rule) });
  });
  return rules;
}

function ruleDeclarations(container: Rule | AtRule): CssDeclaration[] {
  return (container.nodes ?? []).flatMap(node => {
    if (node.type === 'decl') return [describeDeclaration(node.prop, `${node.value}${node.important ? ' !important' : ''}`)];
    return node.type === 'atrule' && !node.name.toLowerCase().endsWith('keyframes') ? ruleDeclarations(node) : [];
  });
}

function enclosingRule(rule: Rule): Rule | undefined {
  for (let parent = rule.parent as ChildNode | Root | undefined; parent; parent = parent.parent as ChildNode | Root | undefined) {
    if (parent.type === 'rule') return parent;
  }
  return undefined;
}

function isNestedRule(rule: Rule): boolean {
  return enclosingRule(rule) !== undefined;
}

/** The selector with `:is(<parent>)` in place of each `&`. A selector without `&` reads as a descendant of its parent. */
function withParent(text: string, parent: string): string {
  let nests = false;
  try {
    const resolved = selectorParser(selectors => {
      selectors.walkNesting(node => {
        nests = true;
        const pseudo = selectorParser.pseudo({ value: ':is' });
        for (const selector of selectorParser().astSync(parent).nodes) pseudo.append(selector);
        node.replaceWith(pseudo);
      });
    }).processSync(text);
    if (nests) return resolved;
  } catch {
    return text;
  }
  return `:is(${parent}) ${text.trim()}`;
}

export function readSelector(text: string): CssSelector {
  const written = collapseCssWhitespace(text.trim());
  try {
    const parsed = selectorParser().astSync(text);
    return parsed.nodes.length === 1 ? partsOf(written, parsed.nodes[0]) : { text: written, compounds: [], combinators: [] };
  } catch {
    return { text: written, compounds: [], combinators: [] };
  }
}

function pseudoElementName(value: string): string | undefined {
  const name = value.toLowerCase();
  if (name.startsWith('::')) return name;
  return LEGACY_PSEUDO_ELEMENTS.has(name) ? `:${name}` : undefined;
}

function partsOf(text: string, selector: selectorParser.Selector): CssSelector {
  const empty = (): CssCompound => ({ text: '', attributes: [], classes: [], elements: [], alternatives: [], conditions: [], pseudoElements: [], ids: [], pseudoClasses: [] });
  const compounds = [empty()];
  const combinators: string[] = [];
  for (const node of selector.nodes) {
    const compound = compounds[compounds.length - 1];
    if (node.type !== 'combinator') compound.text = collapseCssWhitespace(`${compound.text}${String(node)}`.trim());
    if (node.type === 'combinator') {
      compounds.push(empty());
      combinators.push(node.value.trim() || ' ');
    } else if (node.type === 'class') compound.classes.push(node.value);
    else if (node.type === 'tag' || node.type === 'universal') compound.elements.push(node.value);
    else if (node.type === 'id') compound.ids.push(node.value);
    else if (node.type === 'attribute') compound.attributes.push({ name: node.attribute.toLowerCase(), ...(node.value === undefined ? {} : { value: node.value, operator: node.operator }) });
    else if (node.type === 'pseudo' && SELECTOR_ALTERNATIVES.has(node.value.toLowerCase())) {
      compound.alternatives.push(node.nodes.map(branch => partsOf(collapseCssWhitespace(String(branch).trim()), branch)));
    } else if (node.type === 'pseudo' && SELECTOR_CONDITIONS.has(node.value.toLowerCase())) {
      compound.conditions.push({ pseudo: node.value.toLowerCase() as CssCondition['pseudo'], selectors: node.nodes.map(branch => partsOf(collapseCssWhitespace(String(branch).trim()), branch)) });
    } else if (node.type === 'pseudo') {
      const pseudoElement = pseudoElementName(node.value);
      if (pseudoElement) compound.pseudoElements.push(pseudoElement);
      else compound.pseudoClasses.push(node.value.toLowerCase());
    }
  }
  return { text, compounds, combinators };
}

/** The pieces hold no comment and no white space of the sheet, so that an edit to them does not change what a caller compares. */
export function listCssOutputItems(css: string): readonly CssOutputItem[] | null {
  const sheet = sheetFor(css);
  if (sheet.outputItems === undefined) {
    try {
      const items: CssOutputItem[] = [];
      if (URL_TOKEN_THAT_POSTCSS_SPLITS.test(css) || !appendOutputItems(parse(css, { map: false }) as Root, true, items)) sheet.outputItems = null;
      else sheet.outputItems = items;
    } catch {
      sheet.outputItems = null;
    }
  }
  return sheet.outputItems;
}

function canonicalizeCssTokens(text: string, parenDepth: number, isParams: boolean): string {
  const tokens = tokenize({ css: text } as Input);
  let result = '';
  let depth = parenDepth;
  let pendingSpace = false;
  const emit = (chunk: string, spaceBefore: boolean): void => {
    if (spaceBefore) result += ' ';
    result += chunk;
    pendingSpace = false;
  };
  while (!tokens.endOfFile()) {
    const [type, raw] = tokens.nextToken();
    if (type === 'comment') continue;
    if (type === 'space') {
      if (result.length > 0) pendingSpace = true;
      continue;
    }
    if (type === 'brackets') {
      emit(`(${canonicalizeCssTokens(raw.slice(1, -1), depth + 1, isParams)})`, pendingSpace);
      continue;
    }
    if (raw === '(') {
      emit('(', pendingSpace && !result.endsWith('('));
      depth += 1;
      continue;
    }
    if (raw === ')') {
      emit(')', false);
      depth -= 1;
      continue;
    }
    if (isParams && (raw === ':' || raw === ',')) {
      emit(raw, false);
      if (raw === ':' && depth > 0) pendingSpace = true;
      continue;
    }
    emit(raw, pendingSpace && !result.endsWith('('));
  }
  return result;
}

function appendOutputItems(container: Root | AtRule | Rule, droppable: boolean, items: CssOutputItem[]): boolean {
  for (const node of container.nodes ?? []) {
    if (node.type === 'decl') {
      const item = declarationOutput(node);
      if (!item) return false;
      items.push(item);
    } else if (node.type === 'atrule') {
      const params = canonicalizeCssTokens(node.params, 0, true);
      const lowerParams = params.toLowerCase();
      if (lowerParams.includes('style(') || lowerParams.includes('var(')) return false;
      if (!node.nodes) {
        items.push({ text: `@${node.name} ${params};`, variables: [] });
        continue;
      }
      items.push({ text: `@${node.name} ${params}{`, variables: [] });
      if (!appendOutputItems(node, droppable && !node.name.toLowerCase().endsWith('keyframes'), items)) return false;
      items.push({ text: '}', variables: [] });
    } else if (node.type === 'rule') {
      const selector = node.selectors.map(part => canonicalizeCssTokens(part, 0, false)).join(',');
      if (droppable && node.nodes.every(child => child.type === 'decl' || child.type === 'comment')) {
        const declarations = node.nodes.flatMap(child => child.type === 'decl' ? [declarationOutput(child)] : []);
        if (declarations.some(declaration => !declaration)) return false;
        items.push({
          text: `${selector}{${declarations.map(declaration => declaration?.text).join('')}}`,
          selectors: node.selectors.map(readSelector),
          variables: declarations.flatMap(declaration => declaration?.variables ?? [])
        });
        continue;
      }
      items.push({ text: `${selector}{`, variables: [] });
      if (!appendOutputItems(node, false, items)) return false;
      items.push({ text: '}', variables: [] });
    }
  }
  return true;
}

function declarationOutput(node: Declaration): CssOutputItem | undefined {
  const { variables, value } = describeDeclaration(node.prop, `${node.value}${node.important ? ' !important' : ''}`);
  if (value.toLowerCase().includes('var(') && (variables.length === 0 || variables.some(variable => variable.includes('\\')))) return undefined;
  return { text: `${node.prop}:${value};`, variables };
}

/** Where each selector of each rule that is not nested and not in `@keyframes` starts, for an edit that keeps the rest of the sheet as written. */
export function listCssSelectorStarts(css: string): Array<{ selector: CssSelector; start: number }> {
  const starts: Array<{ selector: CssSelector; start: number }> = [];
  let root: Root;
  try {
    root = parse(css, { map: false }) as Root;
  } catch {
    return starts;
  }
  root.walkRules(rule => {
    const parent = rule.parent as ChildNode | Root;
    if (isNestedRule(rule) || rule.raws.selector || (parent.type === 'atrule' && (parent as AtRule).name.toLowerCase().endsWith('keyframes'))) return;
    const offset = rule.source?.start?.offset as number;
    let cursor = 0;
    for (const text of rule.selectors) {
      const index = rule.selector.indexOf(text, cursor);
      cursor = index + text.length;
      starts.push({ selector: readSelector(text), start: offset + index });
    }
  });
  return starts;
}

/**
 * Replaces the value of each declaration that `rewrite` answers for, and keeps every other byte. The rewrite skips a font face,
 * which cannot read var(), and a value with a comment, whose comment it cannot keep. A sheet that does not parse stays as it is.
 */
export function rewriteCssValues(css: string, rewrite: (property: string, value: string) => string | undefined): string {
  let root: Root;
  try {
    root = parse(css, { map: false }) as Root;
  } catch {
    return css;
  }
  const edits: Array<{ start: number; end: number; text: string }> = [];
  root.walkDecls(declaration => {
    if (declaration.parent?.type === 'atrule' && (declaration.parent as AtRule).name.toLowerCase() === 'font-face') return;
    if (declaration.raws.value) return;
    const next = rewrite(declaration.prop.toLowerCase(), declaration.value);
    if (next === undefined || next === declaration.value) return;
    const start = declarationRange(declaration, css).valueStart;
    if (!css.startsWith(declaration.value, start)) return;
    edits.push({ start, end: start + declaration.value.length, text: next });
  });
  return edits.length === 0 ? css : applyCssEdits(css, edits.sort((left, right) => left.start - right.start));
}

/** True when `value` is a CSS visible line-style keyword (such as `solid` or `dashed`). */
export function isVisibleStrokeStyleKeyword(value: string): boolean {
  return VISIBLE_LINE_STYLE_KEYWORDS.has(value.trim().toLowerCase());
}

/** Replaces each color literal, length word, and visible line-style keyword of a value through `replace`. Text in url(), in var(), and in a string stays. */
export function replaceValueLiterals(value: string, replace: (literal: string, kind: 'color' | 'length' | 'keyword') => string | undefined): string {
  const parsed = valueParser(value);
  const visit = (nodes: valueParser.Node[]): void => {
    for (const [index, node] of nodes.entries()) {
      if (node.type === 'word') {
        const kind = WHOLE_HEX_COLOR.test(node.value)
          ? 'color'
          : LENGTH_VALUE.test(node.value)
            ? 'length'
            : VISIBLE_LINE_STYLE_KEYWORDS.has(node.value.toLowerCase())
              ? 'keyword'
              : undefined;
        const next = kind && replace(node.value, kind);
        if (next) node.value = next;
      } else if (node.type === 'function') {
        const name = node.value.toLowerCase();
        if (name === 'url' || name === 'var') continue;
        const whole = COLOR_FUNCTION_NAME.test(node.value) ? replace(valueParser.stringify(node), 'color') : undefined;
        if (whole) {
          nodes[index] = { type: 'word', value: whole, sourceIndex: node.sourceIndex, sourceEndIndex: node.sourceEndIndex };
        } else {
          visit(node.nodes);
        }
      }
    }
  };
  visit(parsed.nodes);
  return parsed.toString();
}

export function insertIntoCss(css: string, inserts: ReadonlyArray<{ at: number; text: string }>): string {
  return applyCssEdits(css, [...inserts].sort((left, right) => left.at - right.at).map(({ at, text }) => ({ start: at, end: at, text })));
}

export function listCssFontFaces(css: string): readonly CssFontFace[] {
  const sheet = sheetFor(css);
  if (!sheet.fontFaces) {
    const fontFaces: CssFontFace[] = [];
    try {
      (parse(css, { map: false }) as Root).walkAtRules(/^font-face$/i, rule => {
        const face: CssFontFace = { family: '', urls: [], otherSources: [], text: rule.toString() };
        rule.walkDecls(declaration => {
          const property = declaration.prop.toLowerCase();
          if (property === 'font-family') face.family = unquoted(declaration.value.trim());
          if (property === 'src') readFontSources(declaration.value, face);
        });
        fontFaces.push(face);
      });
    } catch {
      fontFaces.length = 0;
    }
    sheet.fontFaces = fontFaces;
  }
  return sheet.fontFaces;
}

function readFontSources(value: string, face: CssFontFace): void {
  for (const node of valueParser(value).nodes) {
    if (node.type !== 'function') continue;
    const name = node.value.toLowerCase();
    if (name === 'url') {
      const first = node.nodes[0];
      if (first) face.urls.push(first.value.trim());
    } else if (name !== 'format' && name !== 'tech') {
      face.otherSources.push(valueParser.stringify(node));
    }
  }
}

function unquoted(text: string): string {
  return QUOTED.test(text) ? text.slice(1, -1) : text;
}

function isUnit(node: valueParser.Node, units: ReadonlySet<string>): boolean {
  if (node.type !== 'word') return false;
  const parsed = valueParser.unit(node.value);
  return parsed !== false && units.has(parsed.unit.toLowerCase());
}

function isZero(node: valueParser.Node): boolean {
  if (node.type !== 'word') return false;
  const parsed = valueParser.unit(node.value);
  return parsed !== false && parsed.unit === '' && Number(parsed.number) === 0;
}

function isPercentage(node: valueParser.Node): boolean {
  if (node.type !== 'word') return false;
  const parsed = valueParser.unit(node.value);
  return parsed !== false && parsed.unit === '%';
}

function isLengthNode(node: valueParser.Node): boolean {
  return isUnit(node, LENGTH_UNITS) || isZero(node) || (node.type === 'function' && LENGTH_FUNCTIONS.has(node.value.toLowerCase()));
}

function significantNodes(value: string): valueParser.Node[] {
  return valueParser(value).nodes.filter(node => node.type !== 'space' && node.type !== 'comment');
}

/** Splits already-parsed nodes at each top-level comma while ignoring spaces and comments. */
function splitCommaNodes(nodes: readonly valueParser.Node[]): valueParser.Node[][] {
  const segments: valueParser.Node[][] = [[]];
  for (const node of nodes) {
    if (node.type === 'div' && node.value === ',') segments.push([]);
    else if (node.type !== 'space' && node.type !== 'comment') segments[segments.length - 1].push(node);
  }
  return segments;
}

/** Checks function nesting depth iteratively so deeply unclosed or nested functions never overflow the call stack. */
function nodeExceedsDepth(nodes: readonly valueParser.Node[], maxDepth = 64): boolean {
  const stack: Array<{ node: valueParser.Node; depth: number }> = [];
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    stack.push({ node: nodes[index], depth: 1 });
  }
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.node.type !== 'function') continue;
    if (current.depth > maxDepth) return true;
    const children = current.node.nodes;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index], depth: current.depth + 1 });
    }
  }
  return false;
}

/** Splits a value at each comma that is not in a function. */
function commaSegments(value: string): valueParser.Node[][] {
  return splitCommaNodes(valueParser(value).nodes);
}

/** A presentation attribute holds a CSS value, so it reads as the property `fill`. A `url()` names a paint server and holds no color. */
export function readPaintValue(value: string): Pick<CssDeclaration, 'hasColorLiteral' | 'namedColors' | 'variables'> {
  return describeDeclaration('fill', value.replace(/url\([^)]*\)/gi, ''));
}

export function isCssColorValue(value: string): boolean {
  const nodes = significantNodes(value);
  if (nodeExceedsDepth(nodes)) return false;
  return nodes.length === 1 && isColorNode(nodes[0]);
}

function isColorNode(node: valueParser.Node): boolean {
  if (node.type === 'function' && node.value.toLowerCase() === 'color-mix') return isColorMix(node);
  if (node.type === 'function' && isRelativeColorFunction(node)) return true;
  if (node.type !== 'word' && node.type !== 'function') return false;
  if (node.type === 'word' && COLOR_KEYWORDS.has(node.value.toLowerCase())) return true;
  try {
    return parseColor(valueParser.stringify(node)) !== undefined;
  } catch {
    return false;
  }
}

function isRelativeColorFunction(node: valueParser.FunctionNode): boolean {
  if (node.unclosed || !RELATIVE_COLOR_FUNCTIONS.has(node.value.toLowerCase())) return false;
  const args = node.nodes.filter(child => child.type !== 'space' && child.type !== 'comment');
  if (args.length < 5) return false;
  if (args[0].type !== 'word' || args[0].value.toLowerCase() !== 'from') return false;
  if (!isColorNode(args[1]) && !isVariable(args[1])) return false;
  const rest = args.slice(2);
  if (!rest.every(arg => arg.type === 'word' || arg.type === 'function' || (arg.type === 'div' && arg.value === '/'))) return false;
  const channelArgs = rest.filter(arg => !(arg.type === 'div' && arg.value === '/'));
  return channelArgs.length >= 3 && channelArgs.length <= 5;
}

function isColorMix(node: valueParser.FunctionNode): boolean {
  const segments = splitCommaNodes(node.nodes);
  if (segments.length !== 3 || segments[0][0]?.value.toLowerCase() !== 'in') return false;
  return segments.slice(1).every(segment => {
    if (segment.length > 2) return false;
    let hasColor = false;
    for (const part of segment) {
      if (isColorNode(part) || isVariable(part)) hasColor = true;
      else if (!isPercentage(part)) return false;
    }
    return hasColor;
  });
}

/** A color, or a gradient that `background-image: var()` paints. */
export function isCssColorTokenValue(value: string): boolean {
  if (isCssColorValue(value)) return true;
  const nodes = significantNodes(value);
  if (nodes.length !== 1 || nodes[0].type !== 'function' || nodeExceedsDepth(nodes) || !GRADIENT_FUNCTION.test(nodes[0].value.toLowerCase())) return false;
  return splitCommaNodes(nodes[0].nodes).length >= 2;
}

/** A length, a percentage, `0`, or a math function. */
export function isCssLengthValue(value: string): boolean {
  const nodes = significantNodes(value);
  return nodes.length === 1 && (isLengthNode(nodes[0]) || isPercentage(nodes[0]));
}

/** One number with its unit, and no function, so that a placement passes a value and no CSS. */
export function isCssParamValue(type: 'length' | 'percentage' | 'number' | 'angle', value: string): boolean {
  const nodes = significantNodes(value);
  if (nodes.length !== 1 || nodes[0].type !== 'word') return false;
  const [node] = nodes;
  if (type === 'length') return isUnit(node, LENGTH_UNITS) || isZero(node);
  if (type === 'percentage') return isPercentage(node);
  if (type === 'angle') return isUnit(node, ANGLE_UNITS) || isZero(node);
  return isPlainNumber(node);
}

/** A length, a plain number such as a stroke width, or a grid track list. */
export function isCssSizeValue(value: string): boolean {
  if (isCssLengthValue(value)) return true;
  const nodes = significantNodes(value);
  if (nodes.length === 1 && nodes[0].type === 'word' && isPlainNumber(nodes[0])) return true;
  const tracks = significantNodes(value.replace(GRID_LINE_NAMES, ' '));
  if (nodeExceedsDepth(tracks)) return false;
  if (tracks.length === 1 && tracks[0].type === 'word' && TRACK_KEYWORDS.has(tracks[0].value.toLowerCase())) return false;
  return tracks.length > 0 && tracks.every(isGridTrack);
}

function isPlainNumber(node: valueParser.Node): boolean {
  if (node.type !== 'word') return false;
  const parsed = valueParser.unit(node.value);
  return parsed !== false && parsed.unit === '';
}

function isTrackBreadth(node: valueParser.Node): boolean {
  if (node.type === 'word' && TRACK_KEYWORDS.has(node.value.toLowerCase())) return true;
  return isLengthNode(node) || isPercentage(node) || isUnit(node, FLEX_UNITS);
}

function isGridTrack(node: valueParser.Node): boolean {
  if (node.type !== 'function') return isTrackBreadth(node);
  if (node.unclosed) return false;
  const segments = splitCommaNodes(node.nodes);
  const name = node.value.toLowerCase();
  if (name === 'minmax') return segments.length === 2 && segments.every(segment => segment.length === 1 && isTrackBreadth(segment[0]));
  if (name === 'fit-content') return segments.length === 1 && segments[0].length === 1 && (isLengthNode(segments[0][0]) || isPercentage(segments[0][0]));
  if (name === 'repeat') return segments.length === 2 && isRepeatCount(segments[0]) && segments[1].length > 0 && segments[1].every(isGridTrack);
  return isLengthNode(node);
}

function isRepeatCount(segment: readonly valueParser.Node[]): boolean {
  if (segment.length !== 1 || segment[0].type !== 'word') return false;
  return REPEAT_COUNT_KEYWORDS.has(segment[0].value.toLowerCase()) || isPlainNumber(segment[0]);
}

export function isCssShadowValue(value: string): boolean {
  const nodes = significantNodes(value);
  if (nodeExceedsDepth(nodes)) return false;
  if (nodes.length === 1 && nodes[0].type === 'word' && nodes[0].value.toLowerCase() === 'none') return true;
  return splitCommaNodes(nodes).every(segment => {
    let lengths = 0;
    let colors = 0;
    for (const node of segment) {
      if (isLengthNode(node)) lengths += 1;
      else if (isColorNode(node) || (node.type === 'function' && node.value.toLowerCase() === 'var')) colors += 1;
      else if (node.type !== 'word' || node.value.toLowerCase() !== 'inset') return false;
    }
    return lengths >= 2 && lengths <= 4 && colors <= 1;
  });
}

/** A duration, an easing, or one of each, as a `transition` reads them. */
export function isCssMotionValue(value: string): boolean {
  const nodes = significantNodes(value);
  if (nodes.length === 0) return false;
  let times = 0;
  let easings = 0;
  for (const node of nodes) {
    if (isUnit(node, TIME_UNITS)) times += 1;
    else if (node.type === 'word' && EASING_KEYWORDS.has(node.value.toLowerCase())) easings += 1;
    else if (node.type === 'function' && EASING_FUNCTIONS.has(node.value.toLowerCase())) easings += 1;
    else return false;
  }
  return times <= 2 && easings <= 1;
}

/** A stroke width (length, 0, or math function) or a CSS line style keyword. */
export function isCssStrokeValue(value: string): boolean {
  const nodes = significantNodes(value);
  if (nodes.length !== 1) return false;
  const [node] = nodes;
  return (node.type === 'word' && STROKE_STYLE_KEYWORDS.has(node.value.toLowerCase())) || isLengthNode(node);
}

/** A surface opacity percentage (0%-100%), a relative depth step (-0.5 to 0.5), `none`, or a backdrop filter function list. */
export function isCssSurfaceValue(value: string): boolean {
  const nodes = significantNodes(value);
  if (nodes.length === 0) return false;
  if (nodes.length === 1) {
    const [only] = nodes;
    if (isPercentage(only)) {
      const parsed = valueParser.unit(only.value);
      if (parsed === false) return false;
      const numeric = Number(parsed.number);
      return Number.isFinite(numeric) && numeric >= 0 && numeric <= 100;
    }
    if (isPlainNumber(only)) {
      const numeric = Number((only as valueParser.WordNode).value);
      return Number.isFinite(numeric) && numeric >= -0.5 && numeric <= 0.5;
    }
    if (only.type === 'word' && only.value.toLowerCase() === 'none') return true;
  }
  return nodes.every(isSurfaceFilterFunction);
}

function isSurfaceFilterFunction(node: valueParser.Node): boolean {
  if (node.type !== 'function' || node.unclosed) return false;
  const name = node.value.toLowerCase();
  const args = node.nodes.filter(child => child.type !== 'space' && child.type !== 'comment');
  if (args.length === 0) return false;
  if (name === 'blur') {
    if (args.length !== 1 || !isLengthNode(args[0])) return false;
    const parsed = args[0].type === 'word' ? valueParser.unit(args[0].value) : false;
    return parsed === false || Number(parsed.number) >= 0;
  }
  if (name === 'hue-rotate') {
    return args.length === 1 && (isUnit(args[0], ANGLE_UNITS) || isZero(args[0]));
  }
  if (SURFACE_FILTER_PERCENT_OR_NUMBER.has(name)) {
    if (args.length !== 1 || (!isPlainNumber(args[0]) && !isPercentage(args[0]))) return false;
    const parsed = valueParser.unit((args[0] as valueParser.WordNode).value);
    return parsed !== false && Number(parsed.number) >= 0;
  }
  if (name === 'drop-shadow') {
    if (args.length < 2 || args.length > 4) return false;
    let lengths = 0;
    let colors = 0;
    for (const arg of args) {
      if (isLengthNode(arg)) lengths += 1;
      else if (isColorNode(arg) || isVariable(arg)) colors += 1;
      else return false;
    }
    return lengths >= 2 && lengths <= 3 && colors <= 1;
  }
  return false;
}

/** An `inset()` shape whose opposing offsets reach 100 % or more holds no area. A shape with a reference box, or any other form, answers false. */
export function isEmptyInsetShape(value: string): boolean {
  const nodes = significantNodes(value);
  if (nodes.length !== 1 || nodes[0].type !== 'function' || nodes[0].value.toLowerCase() !== 'inset' || nodes[0].unclosed) return false;
  const offsets: number[] = [];
  for (const node of nodes[0].nodes) {
    if (node.type === 'word' && node.value.toLowerCase() === 'round') break;
    if (node.type !== 'space') offsets.push(insetOffsetPercent(node));
  }
  if (offsets.length === 0 || offsets.length > 4) return false;
  const [top, right = top, bottom = top, left = right] = offsets;
  return top + bottom >= 100 || left + right >= 100;
}

/** A length other than 0 depends on the size of the box, so it reads as NaN and its pair of offsets never reaches 100. */
function insetOffsetPercent(node: valueParser.Node): number {
  const parsed = node.type === 'word' ? valueParser.unit(node.value) : false;
  if (parsed === false) return Number.NaN;
  const number = Number(parsed.number);
  if (parsed.unit === '%') return number;
  return number === 0 && (parsed.unit === '' || LENGTH_UNITS.has(parsed.unit.toLowerCase())) ? 0 : Number.NaN;
}

/** Reads a typography token: a `font` shorthand, a family list, a length, a weight, a line height, or a text case. */
export function readFontValue(value: string): FontValue {
  const segments = commaSegments(value);
  if (segments.length === 1 && segments[0].length === 1) {
    const [only] = segments[0];
    if (isLengthNode(only) || isPercentage(only)) return { form: 'length', families: [] };
    if (only.type === 'word') {
      const lower = only.value.toLowerCase();
      if (lower === 'normal') return { form: 'normal', families: [] };
      if (FONT_CASING_KEYWORDS.has(lower)) return { form: 'casing', families: [] };
      if (FONT_WEIGHT_KEYWORDS.has(lower)) return { form: 'weight', families: [] };
      if (isPlainNumber(only)) {
        const numeric = Number(only.value);
        if (numeric >= 100 && numeric <= 1000) return { form: 'weight', families: [] };
        if (numeric > 0 && numeric < 100) return { form: 'line-height', families: [] };
        return { form: 'other', families: [] };
      }
    }
  }
  const first = segments[0];
  const rest = segments.slice(1);
  const slashIndex = first.findIndex(node => node.type === 'div' && node.value === '/');
  if (slashIndex >= 0) return readFontSlashShorthand(first, slashIndex, rest);
  const lengthIndex = first.findIndex(node => isLengthNode(node) || isPercentage(node));
  if (lengthIndex >= 0) return readFontPlainShorthand(first, lengthIndex, rest);
  if (first.length >= 2 && first.some(isVariable)) {
    for (let sizeIndex = first.length - 2; sizeIndex >= 0; sizeIndex -= 1) {
      if (!isVariable(first[sizeIndex])) continue;
      const result = readFontPlainShorthand(first, sizeIndex, rest);
      if (result.form === 'shorthand') return result;
    }
  }
  const families = segments.map(familyName);
  return families.some(family => family === undefined) ? { form: 'other', families: [] } : { form: 'family-list', families: families.filter((family): family is string => family !== '') };
}

const FONT_FAMILY_WORD = /^-?[a-zA-Z_][\w-]*$/;

function isShorthandLead(node: valueParser.Node): boolean {
  if (isVariable(node)) return true;
  if (node.type !== 'word') return false;
  const lower = node.value.toLowerCase();
  if (FONT_SHORTHAND_LEAD.has(lower)) return true;
  if (!isPlainNumber(node)) return false;
  const numeric = Number(node.value);
  return numeric >= 1 && numeric <= 1000;
}

function isLineHeightNode(node: valueParser.Node): boolean {
  if (isVariable(node) || isLengthNode(node) || isPercentage(node)) return true;
  if (node.type !== 'word') return false;
  if (node.value.toLowerCase() === 'normal') return true;
  return isPlainNumber(node) && Number(node.value) > 0;
}

function readFontSlashShorthand(first: valueParser.Node[], slashIndex: number, rest: valueParser.Node[][]): FontValue {
  if (slashIndex < 1 || slashIndex + 2 >= first.length) return { form: 'other', families: [] };
  const sizeNode = first[slashIndex - 1];
  const lineHeightNode = first[slashIndex + 1];
  if (!(isLengthNode(sizeNode) || isPercentage(sizeNode) || isVariable(sizeNode)) || !isLineHeightNode(lineHeightNode)) {
    return { form: 'other', families: [] };
  }
  if (!first.slice(0, slashIndex - 1).every(isShorthandLead)) return { form: 'other', families: [] };
  const families = [first.slice(slashIndex + 2), ...rest].map(familyName);
  return families.some(family => family === undefined)
    ? { form: 'other', families: [] }
    : { form: 'shorthand', families: families.filter((family): family is string => family !== '') };
}

function readFontPlainShorthand(first: valueParser.Node[], sizeIndex: number, rest: valueParser.Node[][]): FontValue {
  const familyStart = sizeIndex + 1;
  const leadIsValid = first.slice(0, sizeIndex).every(isShorthandLead);
  const families = [first.slice(familyStart), ...rest].map(familyName);
  if (!leadIsValid || first.length <= familyStart || families.some(family => family === undefined)) return { form: 'other', families: [] };
  return { form: 'shorthand', families: families.filter((family): family is string => family !== '') };
}

function isVariable(node: valueParser.Node): boolean {
  return node.type === 'function' && node.value.toLowerCase() === 'var';
}

/** Replaces CSS `var(--name[, fallback])` calls using `lookup` with cycle protection. */
export function resolveCssVariables(
  value: string,
  lookup: (name: string) => string | undefined,
  seen: Set<string> = new Set()
): string {
  const resolveNodes = (nodes: valueParser.Node[]): string =>
    nodes
      .map(node => {
        if (node.type !== 'function') return valueParser.stringify(node);
        if (node.value.toLowerCase() === 'var') {
          const segments = commaSegments(valueParser.stringify(node.nodes));
          const nameNode = segments[0]?.[0];
          if (nameNode && nameNode.type === 'word' && nameNode.value.startsWith('--') && !seen.has(nameNode.value)) {
            const target = lookup(nameNode.value);
            const nextSeen = new Set(seen);
            nextSeen.add(nameNode.value);
            if (target !== undefined) return resolveCssVariables(target, lookup, nextSeen);
            if (segments.length > 1) {
              const fallback = segments
                .slice(1)
                .map(seg => seg.map(part => valueParser.stringify(part)).join(' '))
                .join(', ');
              return resolveCssVariables(fallback, lookup, nextSeen);
            }
          }
        }
        return `${node.value}(${node.before}${resolveNodes(node.nodes)}${node.after}${node.unclosed ? '' : ')'}`;
      })
      .join('');
  return resolveNodes(valueParser(value).nodes).trim();
}

/** Parses a static CSS length (or scalar arithmetic on lengths) into pixels. Returns undefined for fluid/viewport expressions. */
export function parseCssLengthPx(
  value: string,
  lookup?: (name: string) => string | undefined
): number | undefined {
  const resolved = lookup ? resolveCssVariables(value, lookup) : value;
  const nodes = significantNodes(resolved);
  if (nodes.length !== 1) return undefined;
  return evaluateStaticLengthNode(nodes[0]);
}

function evaluateStaticLengthNode(node: valueParser.Node): number | undefined {
  if (node.type === 'word') {
    const parsed = valueParser.unit(node.value);
    if (parsed === false) return undefined;
    const num = Number(parsed.number);
    if (!Number.isFinite(num)) return undefined;
    const unit = parsed.unit.toLowerCase();
    if (unit === '' && num === 0) return 0;
    if (unit === 'px') return num;
    if (unit === 'rem' || unit === 'em' || unit === 'pc') return num * 16;
    if (unit === 'pt') return (num * 96) / 72;
    if (unit === 'in') return num * 96;
    if (unit === 'cm') return (num * 96) / 2.54;
    if (unit === 'mm') return (num * 96) / 25.4;
    return undefined;
  }
  if (node.type !== 'function' || node.unclosed) return undefined;
  const name = node.value.toLowerCase();
  if (name === 'min' || name === 'max') {
    const args = commaSegments(valueParser.stringify(node.nodes));
    if (args.length === 0) return undefined;
    const values = args.map(seg => (seg.length === 1 ? evaluateStaticLengthNode(seg[0]) : undefined));
    if (values.some(item => item === undefined)) return undefined;
    const nums = values as number[];
    return name === 'min' ? Math.min(...nums) : Math.max(...nums);
  }
  if (name === 'clamp') {
    const args = commaSegments(valueParser.stringify(node.nodes));
    if (args.length !== 3) return undefined;
    const values = args.map(seg => (seg.length === 1 ? evaluateStaticLengthNode(seg[0]) : undefined));
    if (values.some(item => item === undefined)) return undefined;
    const [minVal, prefVal, maxVal] = values as [number, number, number];
    return Math.max(minVal, Math.min(prefVal, maxVal));
  }
  if (name === 'calc') {
    return evaluateStaticCalcNodes(node.nodes.filter(child => child.type !== 'space' && child.type !== 'comment'));
  }
  return undefined;
}

function evaluateStaticCalcNodes(nodes: valueParser.Node[]): number | undefined {
  if (nodes.length === 1) return evaluateStaticLengthNode(nodes[0]);
  if (nodes.length === 3 && nodes[1].type === 'word' && (nodes[1].value === '+' || nodes[1].value === '-')) {
    const left = evaluateStaticLengthNode(nodes[0]);
    const right = evaluateStaticLengthNode(nodes[2]);
    if (left === undefined || right === undefined) return undefined;
    return nodes[1].value === '+' ? left + right : left - right;
  }
  return undefined;
}

/** Parses a line-height token value into a dimensionless ratio against `fontSizePx`. */
export function parseCssLineHeightRatio(
  value: string,
  fontSizePx?: number,
  lookup?: (name: string) => string | undefined
): number | undefined {
  const resolved = lookup ? resolveCssVariables(value, lookup) : value;
  const nodes = significantNodes(resolved);
  if (nodes.length !== 1) return undefined;
  const [only] = nodes;
  if (only.type === 'word') {
    if (isPlainNumber(only)) {
      const numeric = Number(only.value);
      return Number.isFinite(numeric) && numeric > 0 ? numeric : undefined;
    }
    if (isPercentage(only)) {
      const parsed = valueParser.unit(only.value);
      if (parsed === false) return undefined;
      const numeric = Number(parsed.number);
      return Number.isFinite(numeric) && numeric > 0 ? numeric / 100 : undefined;
    }
  }
  if (fontSizePx !== undefined && fontSizePx > 0) {
    const px = evaluateStaticLengthNode(only);
    return px !== undefined && px > 0 ? px / fontSizePx : undefined;
  }
  return undefined;
}

/** Extracts static pixel font size and dimensionless line-height ratio from a typography token value. */
export function readFontMetrics(
  value: string,
  lookup?: (name: string) => string | undefined
): { fontSizePx?: number; lineHeightRatio?: number } {
  const resolved = lookup ? resolveCssVariables(value, lookup) : value;
  const segments = commaSegments(resolved);
  if (segments.length === 0 || segments[0].length === 0) return {};
  const first = segments[0];
  if (segments.length === 1 && first.length === 1) {
    const form = readFontValue(resolved).form;
    if (form === 'line-height') {
      const lineHeightRatio = parseCssLineHeightRatio(resolved);
      return lineHeightRatio !== undefined ? { lineHeightRatio } : {};
    }
    if (form === 'length') {
      const fontSizePx = evaluateStaticLengthNode(first[0]);
      return fontSizePx !== undefined ? { fontSizePx } : {};
    }
    return {};
  }
  const slashIndex = first.findIndex(node => node.type === 'div' && node.value === '/');
  if (slashIndex >= 1 && slashIndex + 1 < first.length) {
    const sizeText = valueParser.stringify(first.slice(slashIndex - 1, slashIndex));
    const lineHeightText = valueParser.stringify(first.slice(slashIndex + 1, slashIndex + 2));
    const fontSizePx = parseCssLengthPx(sizeText);
    const lineHeightRatio = parseCssLineHeightRatio(lineHeightText, fontSizePx);
    return { fontSizePx, lineHeightRatio };
  }
  const sizeNode = first.find(node => isLengthNode(node) || isPercentage(node));
  if (sizeNode) {
    const fontSizePx = evaluateStaticLengthNode(sizeNode);
    return { fontSizePx };
  }
  return {};
}

/** `''` for a `var()`, and `undefined` when the nodes cannot name a family. */
function familyName(nodes: valueParser.Node[]): string | undefined {
  if (nodes.length === 1 && isVariable(nodes[0])) return '';
  if (nodes.length === 1 && nodes[0].type === 'string') return nodes[0].value;
  if (nodes.length === 0 || !nodes.every(node => node.type === 'word' && FONT_FAMILY_WORD.test(node.value))) return undefined;
  return nodes.map(node => node.value).join(' ');
}

function isReducedMotionBlock(node: ChildNode): node is AtRule {
  return node.type === 'atrule' && node.name.toLowerCase() === 'media' && node.params.toLowerCase().replace(/\s+/g, '') === '(prefers-reduced-motion:reduce)';
}

/** Each at-rule with a block, in sheet order, or null when the sheet does not parse. */
export function listCssAtRules(css: string): CssAtRuleBlock[] | null {
  let root: Root;
  try {
    root = parse(css, { map: false }) as Root;
  } catch {
    return null;
  }
  const blocks: CssAtRuleBlock[] = [];
  const indexes = new Map<AtRule, number>();
  root.walkAtRules(node => {
    if (!node.nodes) return;
    let holder = node.parent as ChildNode | Root | undefined;
    while (holder && holder.type !== 'root' && holder.type !== 'atrule') holder = holder.parent as ChildNode | Root | undefined;
    const properties = new Set<string>();
    node.walkDecls(declaration => {
      properties.add(declaration.prop.toLowerCase());
    });
    indexes.set(node, blocks.length);
    blocks.push({
      text: collapseCssWhitespace(`@${node.name} ${node.params}`.trim()),
      topLevel: node.parent?.type === 'root',
      reducedMotion: isReducedMotionBlock(node),
      ...(holder?.type === 'atrule' ? { parent: indexes.get(holder as AtRule) } : {}),
      properties: [...properties]
    });
  });
  return blocks;
}

/** A sheet that does not parse stays whole in `rest`. */
export function splitReducedMotionBlocks(css: string): { rest: string; motion: string } {
  let root: Root;
  try {
    root = parse(css, { map: false }) as Root;
  } catch {
    return { rest: css, motion: '' };
  }
  const blocks = root.nodes.filter(isReducedMotionBlock);
  if (blocks.length === 0) return { rest: css, motion: '' };
  const motion = blocks.map(block => block.toString()).join('\n');
  for (const block of blocks) block.remove();
  return { rest: root.toString(), motion };
}

const MEDIA_QUERY_WORDS: ReadonlySet<string> = new Set(['all', 'and', 'not', 'only', 'or', 'print', 'screen']);

/** A media query list whose conditions sit in parentheses, such as `(min-width: 600px)` or `screen and (orientation: landscape)`. */
export function isCssMediaQuery(query: string): boolean {
  const text = query.trim();
  if (!text.includes('(') || /[{};]|<\/|\/\*|\*\//.test(text)) return false;
  let depth = 0;
  let outside = '';
  for (const character of text) {
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (depth === 0) outside += character;
    if (depth < 0) return false;
  }
  if (depth !== 0 || !outside.split(/[\s,]+/).filter(Boolean).every(word => MEDIA_QUERY_WORDS.has(word.toLowerCase()))) return false;
  try {
    const parsed = parse(`@media ${text}{}`, { map: false }) as Root;
    return parsed.nodes.length === 1 && parsed.nodes[0].type === 'atrule';
  } catch {
    return false;
  }
}

export function cssHasImport(css: string): boolean {
  return REFERENCE_TEXT.test(css) && readReferences(css).hasImport;
}

export function rewriteCssUrls(css: string, rewrite: (value: string) => string): string {
  if (!URL_TEXT.test(css)) return css;
  return applyCssEdits(css, readReferences(css).urls.map(url => ({ start: url.start, end: url.end, text: rewrite(url.value) })));
}

function readReferences(css: string): CssReferences {
  const sheet = sheetFor(css);
  sheet.references ??= readSheet(css, parsedReferences, legacyReferences);
  return sheet.references;
}

function legacyReferences(css: string): CssReferences {
  return {
    hasImport: LEGACY_IMPORT.test(css),
    urls: [...css.matchAll(LEGACY_URL)].map(match => ({ start: match.index, end: match.index + match[0].length, value: match[2].trim() }))
  };
}

function parsedReferences(root: Root, css: string): CssReferences | undefined {
  if (mayHideReference(root.source?.input as Input)) return undefined;
  const references: CssReferences = { urls: [], hasImport: false };
  root.walk(node => {
    if (node.type === 'decl') {
      const { valueStart, valueEnd } = declarationRange(node, css);
      readUrls(css, valueStart, valueEnd, references.urls);
    } else if (node.type === 'rule' || node.type === 'atrule') {
      if (node.type === 'atrule' && IMPORT_RULE_NAME.test(node.name)) references.hasImport = true;
      const [start, end] = selectorRange(node);
      readUrls(css, start, end, references.urls);
    }
  });
  return references;
}

/**
 * Postcss and browsers disagree on a string that runs over a line, on an escape, and on the body of an unquoted
 * `URL(`, so in such a sheet a comment or a string can hide a reference that a browser still loads.
 */
function mayHideReference(input: Input): boolean {
  const tokens = tokenize(input);
  let hidesText = false;
  let disagrees = URL_TOKEN_THAT_POSTCSS_SPLITS.test(input.css);
  while (!tokens.endOfFile()) {
    const [type, text] = tokens.nextToken();
    if (type === 'comment' || type === 'string') {
      hidesText ||= REFERENCE_TEXT.test(text);
      disagrees ||= type === 'string' && RAW_NEWLINE.test(text);
    } else {
      disagrees ||= text.includes('\\');
    }
  }
  return hidesText && disagrees;
}

function readUrls(css: string, start: number, end: number, urls: CssUrl[]): void {
  const text = css.slice(start, end);
  if (!URL_TEXT.test(text)) return;
  const visit = (nodes: valueParser.Node[]): void => {
    for (const node of nodes) {
      if (node.type !== 'function') continue;
      if (node.value.toLowerCase().endsWith('url')) {
        const url = describeUrl(node, text, start);
        if (url) urls.push(url);
      } else {
        if (IMAGE_SET_NAME.test(node.value)) urls.push(...imageSetUrls(node, start));
        visit(node.nodes);
      }
    }
  };
  visit(valueParser(text).nodes);
}

/** The browser loads a string in `image-set()` as a `url()`. */
function imageSetUrls(node: valueParser.FunctionNode, offset: number): CssUrl[] {
  return node.nodes.flatMap(child => (child.type === 'string' && child.value.trim() !== ''
    ? [{ start: offset + child.sourceIndex, end: offset + child.sourceEndIndex, value: child.value.trim() }]
    : []));
}

/** An empty `url()` or `url("")` asks for nothing, so it stays as written. */
function describeUrl(node: valueParser.FunctionNode, text: string, offset: number): CssUrl | undefined {
  const open = node.sourceIndex + node.value.length;
  const inner = text.slice(open + 1, node.unclosed ? node.sourceEndIndex : node.sourceEndIndex - 1);
  const body = inner.trim();
  const unquoted = QUOTED.test(body) ? body.slice(1, -1) : body;
  if (inner === '' || (body !== '' && unquoted === '')) return undefined;
  return { start: offset + open - 'url'.length, end: offset + node.sourceEndIndex, value: unquoted.trim() };
}

function selectorRange(node: Rule | AtRule): [number, number] {
  const start = node.source?.start?.offset as number;
  if (node.type === 'rule') {
    return [start, start + (node.raws.selector?.raw ?? node.selector).length];
  }
  const paramsStart = start + 1 + node.name.length + (node.raws.afterName ?? '').length;
  return [paramsStart, paramsStart + (node.raws.params?.raw ?? node.params).length];
}

export function rewriteCssAttributeSelectors(
  css: string,
  rewrite: (selector: CssAttributeSelector) => string | undefined,
  compoundedWith?: { name: string; value: string }
): string {
  const selectors = listAttributeSelectors(css);
  const compounds = compoundedWith && selectors
    .filter(selector => selector.name === compoundedWith.name && selector.value === compoundedWith.value)
    .map(selector => compoundRange(css, selector.start, selector.end));
  const edits: CssEdit[] = [];
  for (const selector of selectors) {
    if (compounds && !compounds.some(([start, end]) => start <= selector.start && selector.end <= end)) continue;
    const text = rewrite(selector);
    if (text !== undefined) edits.push({ start: selector.start, end: selector.end, text });
  }
  return applyCssEdits(css, edits);
}

const BOUNDARY_ATTRIBUTES: ReadonlySet<string> = new Set(['data-blueprint-primitive', 'data-blueprint-component', 'data-blueprint-screen']);

/** The boundary attribute in the compound of each selector, so that a reader can tell which boundary an axis selector means. */
function selectorsWithBoundary(css: string, attribute: string, value: string): Array<{ selector: CssAttributeSelector; boundary?: CssAttributeSelector }> {
  const selectors = listAttributeSelectors(css);
  const owners = selectors.filter(selector => BOUNDARY_ATTRIBUTES.has(selector.name)).map(selector => ({ selector, range: compoundRange(css, selector.start, selector.end) }));
  return selectors
    .filter(selector => selector.name === attribute && selector.value === value)
    .map(selector => ({ selector, boundary: owners.find(({ range: [start, end] }) => start <= selector.start && selector.end <= end)?.selector }));
}

/** True when a selector tests the attribute with no boundary in its compound, so it can mean any boundary. */
export function hasUnownedAttributeSelector(css: string, attribute: string, value: string): boolean {
  return selectorsWithBoundary(css, attribute, value).some(({ boundary }) => boundary === undefined);
}

/** Renames an attribute value on each selector of one boundary. A selector with no boundary in its compound belongs to the boundary that owns the sheet. */
export function renameBoundaryAttributeValue(
  css: string,
  rename: { attribute: string; from: string; to: string },
  boundary: { name: string; value: string },
  ownsFile: boolean
): string {
  const edits: CssEdit[] = [];
  for (const { selector, boundary: owner } of selectorsWithBoundary(css, rename.attribute, rename.from)) {
    const belongs = owner ? owner.name === boundary.name && owner.value === boundary.value : ownsFile;
    if (belongs) edits.push({ start: selector.start, end: selector.end, text: `[${rename.attribute}${selector.operator}${selector.quote || '"'}${rename.to}${selector.quote || '"'}]` });
  }
  return applyCssEdits(css, edits);
}

function listAttributeSelectors(css: string): CssAttributeSelector[] {
  const sheet = sheetFor(css);
  sheet.selectorRanges ??= readSheet(css, parsedSelectorRanges, text => [[0, text.length]]);
  const selectors: CssAttributeSelector[] = [];
  for (const [start, end] of sheet.selectorRanges) {
    for (const match of css.slice(start, end).matchAll(ATTRIBUTE_SELECTOR_OR_SKIPPED_TEXT)) {
      if (match[1]) {
        selectors.push({ name: match[1], operator: match[2] as CssAttributeSelector['operator'], quote: match[3], value: match[4], start: start + match.index, end: start + match.index + match[0].length });
      }
    }
  }
  return selectors;
}

function parsedSelectorRanges(root: Root): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  root.walk(node => {
    if (node.type === 'rule' || node.type === 'atrule') ranges.push(selectorRange(node));
  });
  return ranges;
}

function compoundRange(css: string, anchorStart: number, anchorEnd: number): [number, number] {
  let start = anchorStart;
  let depth = 0;
  while (start > 0) {
    const character = css[start - 1];
    if (character === ')' || character === ']') depth += 1;
    else if (character === '(' || character === '[') {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && COMPOUND_BOUNDARY.test(character)) break;
    start -= 1;
  }
  let end = anchorEnd;
  depth = 0;
  while (end < css.length) {
    const character = css[end];
    if (character === '(' || character === '[') depth += 1;
    else if (character === ')' || character === ']') {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && COMPOUND_BOUNDARY.test(character)) break;
    end += 1;
  }
  return [start, end];
}

function applyCssEdits(css: string, edits: readonly CssEdit[]): string {
  if (edits.length === 0) return css;
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    parts.push(css.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  parts.push(css.slice(cursor));
  return parts.join('');
}

export interface ShadowCssScopeOptions {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly rootSelector?: string;
  readonly bodySelector?: string;
  readonly hostSelector?: string;
  readonly evaluateMedia?: boolean;
  readonly rewriteViewportUnits?: boolean;
  readonly extractFontFaces?: boolean;
}

export interface ScopedShadowCss {
  readonly css: string;
  readonly fontFaces: readonly string[];
}

const SHADOW_WIDTH_VIEWPORT_UNITS: ReadonlySet<string> = new Set([
  'vw', 'svw', 'lvw', 'dvw', 'vi', 'svi', 'lvi', 'dvi'
]);
const SHADOW_HEIGHT_VIEWPORT_UNITS: ReadonlySet<string> = new Set([
  'vh', 'svh', 'lvh', 'dvh', 'vb', 'svb', 'lvb', 'dvb'
]);
const SHADOW_MIN_VIEWPORT_UNITS: ReadonlySet<string> = new Set(['vmin', 'svmin', 'lvmin', 'dvmin']);
const SHADOW_MAX_VIEWPORT_UNITS: ReadonlySet<string> = new Set(['vmax', 'svmax', 'lvmax', 'dvmax']);
const KEYFRAME_AT_RULE = /^(?:-webkit-|-moz-)?keyframes$/i;
const MEDIA_LENGTH_VALUE = /^(-?(?:\d+|\d*\.\d+))(px|rem|em|pt|pc|in)?$/i;
const MEDIA_RATIO_VALUE = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/;

type MediaEvalResult = 'true' | 'false' | { readonly runtime: string };

/** Scopes prototype CSS for Shadow DOM hosts with static @media, selector, viewport-unit, and @font-face transforms. */
export function scopeCssForShadowRoot(css: string, options: ShadowCssScopeOptions): ScopedShadowCss {
  if (!css.trim()) return { css, fontFaces: [] };
  const rootClass = stripLeadingDot(options.rootSelector ?? '.bp-shadow-root');
  const bodyClass = stripLeadingDot(options.bodySelector ?? '.bp-shadow-body');
  const hostSelector = options.hostSelector ?? ':host';
  const evaluateMedia = options.evaluateMedia !== false;
  const rewriteViewportUnits = options.rewriteViewportUnits !== false;
  const extractFontFaces = options.extractFontFaces !== false;
  const root = parse(css) as Root;
  const fontFaces: string[] = [];

  transformShadowContainer(root, {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    rootClass,
    bodyClass,
    hostSelector,
    evaluateMedia,
    rewriteViewportUnits,
    extractFontFaces,
    fontFaces,
    inKeyframes: false
  });

  return { css: root.toString(), fontFaces };
}

interface ShadowTransformContext {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly rootClass: string;
  readonly bodyClass: string;
  readonly hostSelector: string;
  readonly evaluateMedia: boolean;
  readonly rewriteViewportUnits: boolean;
  readonly extractFontFaces: boolean;
  readonly fontFaces: string[];
  readonly inKeyframes: boolean;
}

function stripLeadingDot(selector: string): string {
  return selector.startsWith('.') ? selector.slice(1) : selector;
}

function transformShadowContainer(container: Root | AtRule | Rule, context: ShadowTransformContext): void {
  const children = container.nodes ? [...container.nodes] : [];
  for (const child of children) {
    if (child.type === 'decl') {
      if (context.rewriteViewportUnits) {
        child.value = rewriteViewportUnitsInValue(child.value, context.viewportWidth, context.viewportHeight);
      }
      continue;
    }
    if (child.type === 'rule') {
      if (!context.inKeyframes) {
        child.selector = rewriteShadowRuleSelector(child.selector, context.hostSelector, context.rootClass, context.bodyClass);
      }
      transformShadowContainer(child, context);
      continue;
    }
    if (child.type !== 'atrule') continue;

    const name = child.name.toLowerCase();
    if (name === 'font-face' && context.extractFontFaces) {
      context.fontFaces.push(child.toString());
      child.remove();
      continue;
    }
    if (name === 'media' && context.evaluateMedia) {
      const evaluated = evaluateMediaQueryList(child.params, context.viewportWidth, context.viewportHeight);
      if (evaluated === 'false') {
        child.remove();
        continue;
      }
      transformShadowContainer(child, context);
      if (evaluated === 'true') {
        if (child.nodes && child.nodes.length > 0) {
          child.replaceWith(...child.nodes);
        } else {
          child.remove();
        }
        continue;
      }
      child.params = evaluated.runtime;
      continue;
    }
    if (KEYFRAME_AT_RULE.test(name)) {
      transformShadowContainer(child, { ...context, inKeyframes: true });
      continue;
    }
    if (child.nodes) {
      transformShadowContainer(child, context);
    }
  }
}

function rewriteShadowRuleSelector(
  selectorText: string,
  hostSelector: string,
  rootClass: string,
  bodyClass: string
): string {
  const processor = selectorParser(selectors => {
    for (const selector of selectors.nodes.slice()) {
      const nonCommentNodes = selector.nodes.filter(node => node.type !== 'comment');
      const standaloneRoot =
        nonCommentNodes.length === 1 &&
        nonCommentNodes[0].type === 'pseudo' &&
        nonCommentNodes[0].value.toLowerCase() === ':root';
      if (standaloneRoot) {
        const hostSel = selectorParser.selector({
          value: hostSelector,
          nodes: [selectorParser.pseudo({ value: hostSelector })]
        });
        const classSel = selectorParser.selector({
          value: `.${rootClass}`,
          nodes: [selectorParser.className({ value: rootClass })]
        });
        selector.replaceWith(hostSel, classSel);
        continue;
      }

      selector.walk(node => {
        if (node.type === 'pseudo' && node.value.toLowerCase() === ':root') {
          node.replaceWith(selectorParser.className({ value: rootClass, spaces: node.spaces }));
          return;
        }
        if (node.type === 'tag') {
          const tag = node.value.toLowerCase();
          if (tag === 'html') {
            node.replaceWith(selectorParser.className({ value: rootClass, spaces: node.spaces }));
          } else if (tag === 'body') {
            node.replaceWith(selectorParser.className({ value: bodyClass, spaces: node.spaces }));
          }
        }
      });
    }
  });
  try {
    return processor.processSync(selectorText);
  } catch {
    return selectorText;
  }
}

function rewriteViewportUnitsInValue(value: string, viewportWidth: number, viewportHeight: number): string {
  if (!/v[whib]|vmin|vmax/i.test(value)) return value;
  const parsed = valueParser(value);
  let changed = false;
  parsed.walk(node => {
    if (node.type === 'function' && node.value.toLowerCase() === 'url') {
      return false;
    }
    if (node.type !== 'word') return;
    const unit = valueParser.unit(node.value);
    if (!unit || !unit.unit) return;
    const lowerUnit = unit.unit.toLowerCase();
    let basis: number | undefined;
    if (SHADOW_WIDTH_VIEWPORT_UNITS.has(lowerUnit)) basis = viewportWidth;
    else if (SHADOW_HEIGHT_VIEWPORT_UNITS.has(lowerUnit)) basis = viewportHeight;
    else if (SHADOW_MIN_VIEWPORT_UNITS.has(lowerUnit)) basis = Math.min(viewportWidth, viewportHeight);
    else if (SHADOW_MAX_VIEWPORT_UNITS.has(lowerUnit)) basis = Math.max(viewportWidth, viewportHeight);
    if (basis === undefined) return;
    const numeric = Number(unit.number);
    if (!Number.isFinite(numeric)) return;
    node.value = `${formatShadowPx((numeric * basis) / 100)}px`;
    changed = true;
  });
  return changed ? parsed.toString() : value;
}

function formatShadowPx(value: number): string {
  if (Object.is(value, -0) || value === 0) return '0';
  return String(Number(value.toFixed(4)));
}

function splitTopLevelMedia(text: string, delimiter: ',' | 'and' | 'or'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    if (depth !== 0) continue;

    if (delimiter === ',') {
      if (ch === ',') {
        parts.push(text.slice(start, i));
        start = i + 1;
      }
      continue;
    }
    const keyword = delimiter;
    if (
      text.slice(i, i + keyword.length).toLowerCase() === keyword &&
      (i === 0 || /\s|\)/.test(text[i - 1])) &&
      (i + keyword.length === text.length || /\s|\(/.test(text[i + keyword.length]))
    ) {
      parts.push(text.slice(start, i));
      i += keyword.length - 1;
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function stripOuterParens(text: string): string {
  let trimmed = text.trim();
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] === '(') depth += 1;
      else if (trimmed[i] === ')') depth -= 1;
      if (depth === 0 && i < trimmed.length - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 0) break;
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function evaluateMediaQueryList(params: string, width: number, height: number): MediaEvalResult {
  const clean = params.replace(LEGACY_COMMENT, ' ').trim();
  if (!clean) return 'true';
  const branches = splitTopLevelMedia(clean, ',').map(part => evaluateSingleMediaBranch(part, width, height));
  if (branches.some(result => result === 'true')) return 'true';
  const runtimeBranches = branches.filter((result): result is { readonly runtime: string } => typeof result === 'object');
  if (runtimeBranches.length === 0) return 'false';
  return { runtime: runtimeBranches.map(branch => branch.runtime).join(', ') };
}

function evaluateSingleMediaBranch(rawBranch: string, width: number, height: number): MediaEvalResult {
  let branch = rawBranch.trim();
  if (!branch) return 'false';

  let negated = false;
  const modifierMatch = /^(not|only)\s+([\s\S]+)$/i.exec(branch);
  if (modifierMatch) {
    negated = modifierMatch[1].toLowerCase() === 'not';
    branch = modifierMatch[2].trim();
  }

  let parts = splitTopLevelMedia(branch, 'and').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) return 'false';

  let typeKnown = true;
  if (!parts[0].startsWith('(')) {
    const mediaType = parts[0].toLowerCase();
    parts = parts.slice(1);
    if (mediaType === 'print' || mediaType === 'speech') {
      typeKnown = false;
    } else if (mediaType !== 'screen' && mediaType !== 'all') {
      typeKnown = false;
    }
  }

  if (!typeKnown) {
    return negated ? 'true' : 'false';
  }

  if (parts.length === 0) {
    return negated ? 'false' : 'true';
  }

  const evaluatedClauses = parts.map(part => evaluateMediaGroup(part, width, height));
  if (evaluatedClauses.some(result => result === 'false')) {
    return negated ? 'true' : 'false';
  }
  const runtimeClauses = evaluatedClauses.filter((result): result is { readonly runtime: string } => typeof result === 'object');
  if (runtimeClauses.length === 0) {
    return negated ? 'false' : 'true';
  }
  const combined = runtimeClauses.map(clause => clause.runtime).join(' and ');
  return { runtime: negated ? `not all and ${combined}` : combined };
}

function evaluateMediaGroup(rawClause: string, width: number, height: number): MediaEvalResult {
  const trimmed = rawClause.trim();
  const notParen = /^not\s+(\([\s\S]+\))$/i.exec(trimmed);
  if (notParen) {
    const inner = evaluateMediaGroup(notParen[1], width, height);
    if (inner === 'true') return 'false';
    if (inner === 'false') return 'true';
    return { runtime: `not ${inner.runtime}` };
  }

  const unwrapped = stripOuterParens(trimmed);
  const orParts = splitTopLevelMedia(unwrapped, 'or').map(part => part.trim()).filter(Boolean);
  if (orParts.length > 1) {
    const results = orParts.map(part => evaluateMediaGroup(part, width, height));
    if (results.some(result => result === 'true')) return 'true';
    const remaining = results.filter((result): result is { readonly runtime: string } => typeof result === 'object');
    if (remaining.length === 0) return 'false';
    if (remaining.length === 1) return remaining[0];
    return { runtime: `(${remaining.map(item => item.runtime).join(' or ')})` };
  }

  const andParts = splitTopLevelMedia(unwrapped, 'and').map(part => part.trim()).filter(Boolean);
  if (andParts.length > 1) {
    const results = andParts.map(part => evaluateMediaGroup(part, width, height));
    if (results.some(result => result === 'false')) return 'false';
    const remaining = results.filter((result): result is { readonly runtime: string } => typeof result === 'object');
    if (remaining.length === 0) return 'true';
    if (remaining.length === 1) return remaining[0];
    return { runtime: `(${remaining.map(item => item.runtime).join(' and ')})` };
  }

  const evaluated = evaluateMediaFeature(unwrapped, width, height);
  if (typeof evaluated === 'boolean') return evaluated ? 'true' : 'false';
  return { runtime: `(${unwrapped})` };
}

function evaluateMediaFeature(feature: string, width: number, height: number): boolean | undefined {
  const colonIdx = feature.indexOf(':');
  if (colonIdx !== -1) {
    const name = feature.slice(0, colonIdx).trim().toLowerCase();
    const rawValue = feature.slice(colonIdx + 1).trim().toLowerCase();
    if (name === 'orientation') {
      if (rawValue === 'portrait') return height >= width;
      if (rawValue === 'landscape') return width > height;
      return undefined;
    }
    if (name === 'aspect-ratio' || name === 'min-aspect-ratio' || name === 'max-aspect-ratio' ||
        name === 'device-aspect-ratio' || name === 'min-device-aspect-ratio' || name === 'max-device-aspect-ratio') {
      const target = parseMediaRatio(rawValue);
      if (target === undefined) return undefined;
      const actual = width / Math.max(height, 1);
      if (name.startsWith('min-')) return actual >= target;
      if (name.startsWith('max-')) return actual <= target;
      return Math.abs(actual - target) < 0.0001;
    }
    const px = parseMediaLengthPx(rawValue);
    if (px === undefined) return undefined;
    if (name === 'width' || name === 'device-width') return width === px;
    if (name === 'min-width' || name === 'min-device-width') return width >= px;
    if (name === 'max-width' || name === 'max-device-width') return width <= px;
    if (name === 'height' || name === 'device-height') return height === px;
    if (name === 'min-height' || name === 'min-device-height') return height >= px;
    if (name === 'max-height' || name === 'max-device-height') return height <= px;
    return undefined;
  }

  // Media Queries Level 4 range expressions: `(width >= 768px)` or `(400px <= width < 900px)`
  const dualRange = /^(.+?)\s*(<=|<|>=|>)\s*(width|device-width|height|device-height)\s*(<=|<|>=|>)\s*(.+)$/i.exec(feature);
  if (dualRange) {
    const leftPx = parseMediaLengthPx(dualRange[1].trim());
    const rightPx = parseMediaLengthPx(dualRange[5].trim());
    if (leftPx === undefined || rightPx === undefined) return undefined;
    const metric = dualRange[3].toLowerCase().includes('height') ? height : width;
    return compareMediaNumber(leftPx, dualRange[2], metric) && compareMediaNumber(metric, dualRange[4], rightPx);
  }

  const singleLeft = /^(width|device-width|height|device-height)\s*(<=|<|>=|>|=)\s*(.+)$/i.exec(feature);
  if (singleLeft) {
    const rightPx = parseMediaLengthPx(singleLeft[3].trim());
    if (rightPx === undefined) return undefined;
    const metric = singleLeft[1].toLowerCase().includes('height') ? height : width;
    return compareMediaNumber(metric, singleLeft[2], rightPx);
  }

  const singleRight = /^(.+?)\s*(<=|<|>=|>|=)\s*(width|device-width|height|device-height)$/i.exec(feature);
  if (singleRight) {
    const leftPx = parseMediaLengthPx(singleRight[1].trim());
    if (leftPx === undefined) return undefined;
    const metric = singleRight[3].toLowerCase().includes('height') ? height : width;
    return compareMediaNumber(leftPx, singleRight[2], metric);
  }

  return undefined;
}

function compareMediaNumber(left: number, op: string, right: number): boolean {
  if (op === '<') return left < right;
  if (op === '<=') return left <= right;
  if (op === '>') return left > right;
  if (op === '>=') return left >= right;
  return left === right;
}

function parseMediaLengthPx(rawValue: string): number | undefined {
  const match = MEDIA_LENGTH_VALUE.exec(rawValue);
  if (!match) return undefined;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return undefined;
  const unit = (match[2] ?? 'px').toLowerCase();
  if (num === 0 && !match[2]) return 0;
  if (!match[2] && num !== 0) return undefined;
  if (unit === 'px') return num;
  if (unit === 'rem' || unit === 'em' || unit === 'pc') return num * 16;
  if (unit === 'pt') return (num * 96) / 72;
  if (unit === 'in') return num * 96;
  return undefined;
}

function parseMediaRatio(rawValue: string): number | undefined {
  const ratio = MEDIA_RATIO_VALUE.exec(rawValue);
  if (ratio) {
    const num = Number(ratio[1]);
    const den = Number(ratio[2]);
    return den > 0 ? num / den : undefined;
  }
  const scalar = Number(rawValue);
  return Number.isFinite(scalar) && scalar > 0 ? scalar : undefined;
}
