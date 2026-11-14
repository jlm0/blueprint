import fc from 'fast-check';

const CSS_SOUP_CHARACTER = fc.constantFrom(...'{}();:,.#[]="\'/*@ \n\\-a1&>+~!%u');

export const cssSoup: fc.Arbitrary<string> = fc.string({ unit: CSS_SOUP_CHARACTER, maxLength: 40 });

const CLASS_NAME = fc.constantFrom('a', 'b', 'card', 'is-on');
const ELEMENT = fc.constantFrom('div', 'p', 'span', '*');
const PSEUDO_CLASS = fc.constantFrom(':hover', ':root', ':first-child', ':focus-visible');
const PSEUDO_ELEMENT = fc.constantFrom('::before', '::after', ':before');
const ATTRIBUTE = fc.constantFrom('[data-blueprint-primitive="button"]', '[data-variant~="ghost"]', '[hidden]', "[data-size='lg']");

const simpleSelector: fc.Arbitrary<string> = fc.oneof(
  CLASS_NAME.map(name => `.${name}`),
  ELEMENT,
  CLASS_NAME.map(name => `#${name}`),
  ATTRIBUTE,
  PSEUDO_CLASS
);

const compound: fc.Arbitrary<string> = fc.tuple(
  fc.option(ELEMENT, { nil: '' }),
  fc.array(simpleSelector, { minLength: 1, maxLength: 3 }),
  fc.option(PSEUDO_ELEMENT, { nil: '' })
).map(([element, parts, pseudoElement]) => `${element}${parts.join('')}${pseudoElement}`);

const COMBINATOR = fc.constantFrom(' ', ' > ', ' + ', ' ~ ');

const { complex: complexSelector } = fc.letrec<{ complex: string; withLogic: string }>(tie => ({
  complex: fc.tuple(tie('withLogic'), fc.array(fc.tuple(COMBINATOR, tie('withLogic')), { maxLength: 2 }))
    .map(([first, rest]) => `${first}${rest.map(([combinator, part]) => `${combinator}${part}`).join('')}`),
  withLogic: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    compound,
    fc.tuple(fc.constantFrom(':is', ':where', ':not', ':has'), fc.array(tie('complex'), { minLength: 1, maxLength: 2 }))
      .map(([pseudo, branches]) => `${pseudo}(${branches.join(', ')})`)
  )
}));

export { complexSelector };

/** A selector with no `:is()` inside it, so that a test can wrap it in one and compare. */
export const plainSelector: fc.Arbitrary<string> = fc.tuple(compound, fc.array(fc.tuple(COMBINATOR, compound), { maxLength: 2 }))
  .map(([first, rest]) => `${first}${rest.map(([combinator, part]) => `${combinator}${part}`).join('')}`);

const NUMBER = fc.oneof(fc.integer({ min: -20, max: 400 }).map(String), fc.double({ min: -50, max: 50, noNaN: true }).map(value => String(Math.round(value * 100) / 100)), fc.constantFrom('.5', '0', '-0', '1e3'));
const UNIT = fc.constantFrom('px', 'rem', 'em', '%', 'vw', 'fr', 'ms', 's', 'deg', '', 'PX', 'Em', 'q');

export const cssNumberWord: fc.Arbitrary<string> = fc.tuple(NUMBER, UNIT).map(([number, unit]) => `${number}${unit}`);

const KEYWORD = fc.constantFrom('auto', 'none', 'red', 'transparent', 'currentColor', 'inset', 'ease-in', 'min-content', 'auto-fill', 'in', 'srgb', 'bold', 'serif', '#fff', '#12345678', '#ggg');
const FUNCTION_NAME = fc.constantFrom('calc', 'var', 'color-mix', 'rgb', 'minmax', 'repeat', 'fit-content', 'linear-gradient', 'cubic-bezier', 'inset', 'url', 'max', 'oklch');

const cssValueTree = fc.letrec<{ value: string; term: string }>(tie => ({
  value: fc.array(tie('term'), { minLength: 1, maxLength: 4 }).chain(terms => fc.array(fc.constantFrom(' ', ', ', ' / ', ''), { minLength: terms.length, maxLength: terms.length })
    .map(separators => terms.map((term, index) => `${index === 0 ? '' : separators[index]}${term}`).join(''))),
  term: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    cssNumberWord,
    KEYWORD,
    fc.constant('--token'),
    fc.tuple(FUNCTION_NAME, tie('value')).map(([name, inner]) => `${name}(${inner})`)
  )
}));

export const cssValue: fc.Arbitrary<string> = fc.oneof(cssValueTree.value, cssSoup, fc.string({ maxLength: 12 }));

const PROPERTY = fc.constantFrom('color', 'background', 'width', 'grid-template-columns', 'box-shadow', 'transition', 'font', '--brand', 'margin', 'fill', 'COLOR');

export const cssDeclaration: fc.Arbitrary<{ property: string; value: string }> = fc.record({
  property: PROPERTY,
  value: fc.oneof(cssValueTree.value, cssNumberWord)
});

export interface SheetRule {
  kind: 'rule';
  selectors: string[];
  declarations: Array<{ property: string; value: string }>;
  nested: SheetNode[];
}

export interface SheetAtRule {
  kind: 'media';
  feature: string;
  value: string;
  body: SheetNode[];
}

export type SheetNode = SheetRule | SheetAtRule;

const MEDIA_FEATURE = fc.constantFrom('min-width', 'max-width', 'prefers-reduced-motion', 'orientation');
const MEDIA_VALUE = fc.constantFrom('600px', '40rem', 'reduce', 'landscape');

const sheetTree = fc.letrec<{ nodes: SheetNode[]; node: SheetNode }>(tie => ({
  nodes: fc.array(tie('node'), { maxLength: 3 }),
  node: fc.oneof(
    { depthSize: 'small', maxDepth: 3 },
    fc.record({
      kind: fc.constant('rule' as const),
      selectors: fc.array(complexSelector, { minLength: 1, maxLength: 3 }),
      declarations: fc.array(cssDeclaration, { maxLength: 3 }),
      nested: fc.constant([] as SheetNode[])
    }),
    fc.record({
      kind: fc.constant('rule' as const),
      selectors: fc.array(fc.oneof(complexSelector, compound.map(part => `&${part}`), compound.map(part => `& > ${part}`)), { minLength: 1, maxLength: 2 }),
      declarations: fc.array(cssDeclaration, { maxLength: 2 }),
      nested: tie('nodes')
    }),
    fc.record({ kind: fc.constant('media' as const), feature: MEDIA_FEATURE, value: MEDIA_VALUE, body: tie('nodes') })
  )
}));

export const sheetNodes: fc.Arbitrary<SheetNode[]> = sheetTree.nodes;

/** The places where white space or a comment can go in a rendered sheet. `list` and `params` are where the output items keep it (known defect). */
export type PadSlot = 'outside' | 'list' | 'params';

export function renderSheet(nodes: readonly SheetNode[], pad: (slot: PadSlot) => string): string {
  return nodes.map(node => renderNode(node, pad)).join('');
}

function renderNode(node: SheetNode, pad: (slot: PadSlot) => string): string {
  if (node.kind === 'media') {
    return `${pad('outside')}@media${pad('outside') || ' '}(${pad('params')}${node.feature}${pad('params')}:${pad('params')}${node.value}${pad('params')})${pad('outside')}{${renderSheet(node.body, pad)}${pad('outside')}}`;
  }
  const selector = node.selectors.map((text, index) => (index === 0 ? text : `${pad('list')},${pad('list') || ''}${text}`)).join('');
  const declarations = node.declarations.map(({ property, value }) => `${pad('outside')}${property}${pad('outside')}:${pad('outside')}${value}${pad('outside')};`).join('');
  return `${pad('outside')}${selector}${pad('outside')}{${declarations}${renderSheet(node.nested, pad)}${pad('outside')}}`;
}

export const cssSheet: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: sheetNodes.map(nodes => renderSheet(nodes, () => '')), weight: 3 },
  { arbitrary: cssSoup, weight: 2 },
  { arbitrary: fc.tuple(sheetNodes, cssSoup, fc.nat()).map(([nodes, soup, at]) => {
    const text = renderSheet(nodes, () => ' ');
    const index = text.length === 0 ? 0 : at % text.length;
    return `${text.slice(0, index)}${soup}${text.slice(index)}`;
  }), weight: 2 }
);

export const PAD = fc.constantFrom('', ' ', '\n\t', '/**/', ' /* x */ ', '/*{}*/');
