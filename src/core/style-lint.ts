import {
  collapseCssWhitespace,
  findUntokenizedStyleValue,
  isCssLengthLiteral,
  isPaintingCssProperty,
  isTokenizedFontSizeValue,
  listCssDeclarations,
  type CssDeclaration
} from './css';
import type { BlueprintProjectBundle, DesignToken, LocalValueException, PrototypeAsset } from './types';

export const BASE_SHEET_LABEL = 'project.root';

export type StyleBoundaryScope = 'primitive' | 'component' | 'screen' | 'base';

export type LocalStyleRule =
  | 'literal-color'
  | 'named-color'
  | 'restated-token'
  | 'untokenized-value'
  | 'raw-font-family'
  | 'raw-font-size';

export interface LocalStyleValueIssue {
  rule: LocalStyleRule;
  boundary: string;
  styleRef: string;
  property: string;
  value: string;
  category: 'color' | 'spacing' | 'radius' | 'stroke' | 'typography' | 'shadow';
  tokenStyleRef?: string;
  /** The named color that `named-color` found. */
  namedColor?: string;
  /** The length in `value` that equals the token that `restated-token` found. */
  restatedLength?: string;
  /** The untokenized fragment that `untokenized-value` found when narrower than `value`. */
  untokenizedPart?: string;
  /** The base sheet has no `localValueExceptions`. */
  noExceptions?: true;
}

const spacingEdges = ['top', 'right', 'bottom', 'left', 'inline', 'block'];
const spacingProperties = new Set([
  'gap',
  'row-gap',
  'column-gap',
  '--blueprint-container-padding',
  ...['margin', 'padding'].flatMap(base => [
    base,
    ...spacingEdges.flatMap(edge => [`${base}-${edge}`, `${base}-${edge}-start`, `${base}-${edge}-end`])
  ])
]);
const radiusProperties = new Set([
  'border-radius',
  '--blueprint-container-radius',
  '--blueprint-default-radius',
  ...['top', 'bottom', 'start', 'end'].flatMap(block => ['left', 'right', 'start', 'end'].map(inline => `border-${block}-${inline}-radius`))
]);
const strokeProperties = new Set([
  'border',
  'border-width',
  'outline',
  'outline-width',
  'outline-offset',
  'column-rule',
  'column-rule-width',
  'stroke-width',
  'text-decoration-thickness',
  ...spacingEdges.flatMap(edge => [
    `border-${edge}`,
    `border-${edge}-width`,
    `border-${edge}-start`,
    `border-${edge}-start-width`,
    `border-${edge}-end`,
    `border-${edge}-end-width`
  ])
]);
const strokeStyleProperties = new Set([
  'border-style',
  'outline-style',
  'column-rule-style',
  ...spacingEdges.flatMap(edge => [`${'border'}-${edge}-style`, `border-${edge}-start-style`, `border-${edge}-end-style`])
]);
const typographyLengthProperties = new Set(['font-size', 'letter-spacing']);
const typographyGovernedProperties = new Set([
  'font',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-transform'
]);
const shadowProperties = new Set(['box-shadow', 'text-shadow']);
export const maskProperties: ReadonlySet<string> = new Set(['mask', 'mask-image', '-webkit-mask', '-webkit-mask-image']);
export const tokenLengthCategory: Partial<Record<DesignToken['type'], LocalStyleValueIssue['category']>> = {
  space: 'spacing',
  radius: 'radius',
  stroke: 'stroke',
  typography: 'typography',
  shadow: 'shadow'
};

/**
 * Reusable and base CSS must reference tokens or token math expressions for color, spacing, radius, stroke,
 * shadow, and typography. Screen CSS enforces those rules for visual chrome while permitting non-restated
 * spacing and structural layout dimensions. `localValueExceptions` can excuse non-font values except on `baseSheet`.
 */
export function lintLocalStyleValues(bundle: BlueprintProjectBundle<PrototypeAsset>): LocalStyleValueIssue[] {
  const lengthTokens = readLengthTokens(bundle);
  const boundaries = [
    ...bundle.primitives.primitives.map(primitive => ({ scope: 'primitive' as const, label: `primitive.${primitive.id}`, prototype: primitive.prototype })),
    ...bundle.components.components.map(component => ({ scope: 'component' as const, label: `component.${component.id}`, prototype: component.prototype })),
    ...bundle.screens.screens.map(screen => ({ scope: 'screen' as const, label: `screen.${screen.id}`, prototype: screen.prototype }))
  ];
  const { baseSheet } = bundle.manifest;
  const baseCss = typeof baseSheet === 'string' && baseSheet ? bundle.prototypeSourceContents[baseSheet] : undefined;
  return [
    ...boundaries.flatMap(({ scope, label, prototype }) => (prototype.styles ?? []).flatMap(styleRef => {
      const css = bundle.prototypeSourceContents[styleRef];
      return css === undefined ? [] : lintStylesheetValues(label, styleRef, css, prototype.localValueExceptions, lengthTokens, scope);
    })),
    ...(baseSheet && baseCss !== undefined
      ? lintStylesheetValues(BASE_SHEET_LABEL, baseSheet, baseCss, undefined, lengthTokens, 'base').map(issue => ({ ...issue, noExceptions: true as const }))
      : [])
  ];
}

export function readLengthTokens(bundle: BlueprintProjectBundle<PrototypeAsset>): ReadonlyMap<string, string> {
  const lengthTokens = new Map<string, string>();
  for (const group of bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      const value = token.value.trim().toLowerCase();
      const category = tokenLengthCategory[token.type];
      const key = `${category}:${value}`;
      if (category && isCssLengthLiteral(value) && Number.parseFloat(value) !== 0 && !lengthTokens.has(key) && (token.media ?? []).length === 0) {
        lengthTokens.set(key, token.styleRef);
      }
    }
  }
  return lengthTokens;
}

export function isGovernedStyleDeclaration(declaration: CssDeclaration, scope: StyleBoundaryScope): boolean {
  if (declaration.inFontFace) return false;
  const { property } = declaration;
  if (isPaintingCssProperty(property) && !maskProperties.has(property)) return true;
  if (radiusProperties.has(property) || strokeProperties.has(property) || strokeStyleProperties.has(property) || shadowProperties.has(property)) {
    return true;
  }
  if (typographyGovernedProperties.has(property)) return true;
  return scope !== 'screen' && spacingProperties.has(property);
}

export function lintStylesheetValues(
  label: string,
  styleRef: string,
  css: string,
  exceptions: LocalValueException[] | undefined,
  lengthTokens: ReadonlyMap<string, string>,
  scope: StyleBoundaryScope = 'screen'
): LocalStyleValueIssue[] {
  const issues: LocalStyleValueIssue[] = [];
  for (const declaration of listCssDeclarations(css)) {
    if (declaration.inFontFace) continue;
    const rawType = rawFontFamilyFinding(declaration) ?? rawFontSizeFinding(declaration);
    const literal = rawType ?? (isExcepted(exceptions, declaration.property, declaration.value)
      ? undefined
      : namedColorFinding(declaration) ?? literalFinding(declaration, lengthTokens) ?? untokenizedFinding(declaration, scope));
    if (literal) {
      issues.push({ boundary: label, styleRef, property: declaration.property, value: declaration.value, ...literal });
    }
  }
  return issues;
}

type LocalStyleFinding = Pick<LocalStyleValueIssue, 'rule' | 'category' | 'tokenStyleRef' | 'namedColor' | 'restatedLength' | 'untokenizedPart'>;

function namedColorFinding(declaration: CssDeclaration): LocalStyleFinding | undefined {
  const namedColor = declaration.namedColors[0];
  return namedColor === undefined ? undefined : { rule: 'named-color', category: 'color', namedColor };
}

function literalFinding(declaration: CssDeclaration, lengthTokens: ReadonlyMap<string, string>): LocalStyleFinding | undefined {
  if (declaration.hasColorLiteral && !maskProperties.has(declaration.property)) return { rule: 'literal-color', category: 'color' };
  const category = lengthCategory(declaration.property);
  if (!category) return undefined;
  for (const length of declaration.lengths) {
    const tokenStyleRef = lengthTokens.get(`${category}:${length.toLowerCase()}`);
    if (tokenStyleRef) return { rule: 'restated-token', category, tokenStyleRef, restatedLength: length };
  }
  return undefined;
}

function untokenizedFinding(declaration: CssDeclaration, scope: StyleBoundaryScope): LocalStyleFinding | undefined {
  const hit = findUntokenizedStyleValue(declaration.property, declaration.value, { strictSpacing: scope !== 'screen' });
  return hit ? { rule: 'untokenized-value', category: hit.category, untokenizedPart: hit.part } : undefined;
}

function rawFontFamilyFinding(declaration: CssDeclaration): LocalStyleFinding | undefined {
  if (declaration.property !== 'font-family' || isInheritOrOneVariable(declaration)) return undefined;
  return { rule: 'raw-font-family', category: 'typography' };
}

/** A `font` shorthand sets the size too, so it is raw for the same reason. */
function rawFontSizeFinding(declaration: CssDeclaration): LocalStyleFinding | undefined {
  if (declaration.property === 'font' && !isInheritOrOneVariable(declaration)) return { rule: 'raw-font-size', category: 'typography' };
  if (declaration.property !== 'font-size') return undefined;
  if (isTokenizedFontSizeValue(declaration.value)) return undefined;
  return { rule: 'raw-font-size', category: 'typography' };
}

function isInheritOrOneVariable(declaration: CssDeclaration): boolean {
  const value = declaration.value.toLowerCase();
  return value === 'inherit' || (declaration.variables.length === 1 && value === `var(${declaration.variables[0].toLowerCase()})`);
}

export function isStrokeStyleProperty(property: string): boolean {
  return strokeStyleProperties.has(property) || strokeShorthandProperties.has(property);
}

const strokeShorthandProperties = new Set([
  'border',
  'outline',
  'column-rule',
  ...spacingEdges.flatMap(edge => [`border-${edge}`, `border-${edge}-start`, `border-${edge}-end`])
]);

export function lengthCategory(property: string): LocalStyleValueIssue['category'] | undefined {
  if (spacingProperties.has(property)) return 'spacing';
  if (radiusProperties.has(property)) return 'radius';
  if (strokeProperties.has(property)) return 'stroke';
  if (typographyLengthProperties.has(property)) return 'typography';
  if (shadowProperties.has(property)) return 'shadow';
  return undefined;
}

export function isExcepted(exceptions: LocalValueException[] | undefined, property: string, value: string): boolean {
  return (exceptions ?? []).some(exception => (
    exception.property.toLowerCase() === property &&
    value.toLowerCase() === collapseCssWhitespace(exception.value.trim()).toLowerCase()
  ));
}
