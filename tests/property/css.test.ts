import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parse as parseColor } from 'culori';
import fc from 'fast-check';
import parse from 'postcss/lib/parse';
import valueParser from 'postcss-value-parser';
import {
  collapseCssWhitespace,
  cssHasImport,
  findUntokenizedStyleValue,
  isCssColorTokenValue,
  isCssColorValue,
  isCssLengthLiteral,
  isCssLengthValue,
  isCssMediaQuery,
  isCssMotionValue,
  isCssParamValue,
  isCssShadowValue,
  isCssSizeValue,
  isCssStrokeValue,
  isCssSurfaceValue,
  isEmptyInsetShape,
  isTokenizedFontSizeValue,
  listCssAtRules,
  listCssDeclarations,
  listCssFontFaces,
  listCssOutputItems,
  listCssRules,
  listCssSelectorStarts,
  readFontValue,
  readPaintValue,
  readSelector,
  rewriteCssUrls,
  rewriteCssValues,
  splitReducedMotionBlocks
} from '../../src/core/css';
import { cssNumberWord, cssSheet, cssSoup, cssValue, PAD, plainSelector, renderSheet, sheetNodes, type PadSlot } from '../support/css-arbitraries';
import { checkProperty } from '../support/property';

const SHEET_READERS = {
  listCssDeclarations,
  listCssRules,
  listCssOutputItems,
  listCssSelectorStarts,
  listCssFontFaces,
  listCssAtRules,
  cssHasImport,
  splitReducedMotionBlocks,
  rewriteCssUrls: (css: string) => rewriteCssUrls(css, value => value),
  rewriteCssValues: (css: string) => rewriteCssValues(css, (_property, value) => value)
};

const VALUE_READERS = {
  isCssColorValue,
  isCssColorTokenValue,
  isCssLengthValue,
  isCssLengthLiteral,
  isCssSizeValue,
  isCssStrokeValue,
  isCssSurfaceValue,
  isCssShadowValue,
  isCssMotionValue,
  isEmptyInsetShape,
  isCssMediaQuery,
  readFontValue,
  readPaintValue,
  isCssLengthParam: (value: string) => isCssParamValue('length', value),
  isCssAngleParam: (value: string) => isCssParamValue('angle', value)
};

function callEach(readers: Readonly<Record<string, (input: string) => unknown>>, input: string): void {
  for (const [name, read] of Object.entries(readers)) {
    try {
      read(input);
    } catch (error) {
      assert.fail(`${name} threw on ${JSON.stringify(input)}: ${String(error)}`);
    }
  }
}

interface Unparsable {
  listCssRules: typeof listCssRules;
  listCssOutputItems: typeof listCssOutputItems;
  listCssAtRules: typeof listCssAtRules;
  listCssSelectorStarts: typeof listCssSelectorStarts;
  splitReducedMotionBlocks: typeof splitReducedMotionBlocks;
  rewriteCssValues: typeof rewriteCssValues;
}

interface PadPlan {
  pads: string[];
  list: boolean;
  params: boolean;
}

function padder(plan: PadPlan): (slot: PadSlot) => string {
  let cursor = 0;
  return slot => {
    const pad = plan.pads[cursor % plan.pads.length] ?? '';
    cursor += 1;
    if (slot === 'list' && !plan.list) return '';
    if (slot === 'params' && !plan.params) return '';
    return pad;
  };
}

function padsSelectorListOrMediaParams(plan: PadPlan): boolean {
  return plan.list || plan.params;
}

function itemTexts(items: ReturnType<typeof listCssOutputItems>): string[] | null {
  return items === null ? null : items.map(item => item.text);
}

function colorParserThrowsOnAPart(value: string): boolean {
  const throws = (nodes: valueParser.Node[]): boolean => nodes.some(node => {
    if (node.type !== 'word' && node.type !== 'function') return false;
    try {
      parseColor(valueParser.stringify(node));
    } catch {
      return true;
    }
    return node.type === 'function' && throws(node.nodes);
  });
  return throws(valueParser(value).nodes);
}

function nestedColorMix(depth: number): string {
  return depth === 0 ? 'red' : `color-mix(in srgb, ${nestedColorMix(depth - 1)}, blue)`;
}

function countStringifyCalls(read: () => void): number {
  const parser = valueParser as unknown as { stringify: typeof valueParser.stringify };
  const original = parser.stringify;
  let calls = 0;
  parser.stringify = ((...args: Parameters<typeof valueParser.stringify>) => {
    calls += 1;
    return original(...args);
  }) as typeof valueParser.stringify;
  try {
    read();
  } finally {
    parser.stringify = original;
  }
  return calls;
}

describe('css properties', () => {
  checkProperty({
    name: 'no reader of a sheet throws on any text',
    arbitrary: cssSheet,
    holds: (readers: typeof SHEET_READERS) => css => callEach(readers, css),
    real: SHEET_READERS,
    defect: { ...SHEET_READERS, listCssRules: css => (parse(css, { map: false }) ? listCssRules(css) : null) },
    defectName: 'a rule list that does not catch the error of the parser'
  });

  checkProperty({
    name: 'no reader of a value throws on any text with at most 4 nested functions, except where the color parser throws',
    arbitrary: cssValue.filter(value => !colorParserThrowsOnAPart(value)),
    holds: (readers: typeof VALUE_READERS) => value => callEach(readers, value),
    real: VALUE_READERS,
    defect: { ...VALUE_READERS, isCssLengthValue: value => valueParser(value).nodes[0].type === 'word' },
    defectName: 'a length check that reads the first node of an empty value'
  });

  checkProperty({
    name: 'collapsing white space twice gives the text of collapsing it once',
    arbitrary: fc.oneof(cssSoup, fc.string({ unit: fc.constantFrom(' ', '\n', '\t', 'a', '"', "'", '\\'), maxLength: 30 })),
    holds: (collapse: typeof collapseCssWhitespace) => text => assert.equal(collapse(collapse(text)), collapse(text)),
    real: collapseCssWhitespace,
    defect: text => text.replace(/\s\s/g, ' '),
    defectName: 'a collapse that joins only pairs of white space characters'
  });

  checkProperty({
    name: 'a value rewrite that keeps each value returns the sheet unchanged',
    arbitrary: cssSheet,
    holds: (rewrite: typeof rewriteCssValues) => css => assert.equal(rewrite(css, (_property, value) => value), css),
    real: rewriteCssValues,
    defect: (css, rewrite) => rewriteCssValues(css, (property, value) => {
      const next = rewrite(property, value);
      return next === value ? `${collapseCssWhitespace(value)} ` : next;
    }),
    defectName: 'a rewrite that writes a value back when the callback keeps it'
  });

  checkProperty({
    name: 'a sheet that does not parse gives no rules, no output items, no at-rules, no selector starts, and stays as written',
    arbitrary: cssSheet,
    holds: (readers: Unparsable) => css => {
      if (readers.listCssRules(css) !== null) return;
      assert.equal(readers.listCssOutputItems(css), null);
      assert.equal(readers.listCssAtRules(css), null);
      assert.deepEqual(readers.listCssSelectorStarts(css), []);
      assert.deepEqual(readers.splitReducedMotionBlocks(css), { rest: css, motion: '' });
      assert.equal(readers.rewriteCssValues(css, () => 'x'), css);
    },
    real: { listCssRules, listCssOutputItems, listCssAtRules, listCssSelectorStarts, splitReducedMotionBlocks, rewriteCssValues },
    defect: { listCssRules, listCssOutputItems: css => listCssOutputItems(css) ?? [], listCssAtRules, listCssSelectorStarts, splitReducedMotionBlocks, rewriteCssValues },
    defectName: 'output items that answer an empty list for a sheet that does not parse'
  });

  checkProperty({
    name: 'a selector in :is() or :where() reads as the same compounds and combinators',
    arbitrary: fc.tuple(plainSelector, fc.constantFrom(':is', ':where', ':IS')),
    holds: (read: typeof readSelector) => ([selector, pseudo]) => {
      const plain = read(selector);
      const wrapped = read(`${pseudo}(${selector})`);
      assert.equal(wrapped.compounds.length, 1);
      assert.deepEqual(wrapped.compounds[0].alternatives.length, 1);
      const [branch] = wrapped.compounds[0].alternatives[0];
      assert.deepEqual(branch.compounds, plain.compounds);
      assert.deepEqual(branch.combinators, plain.combinators);
    },
    real: readSelector,
    defect: text => {
      const selector = readSelector(text);
      return { ...selector, compounds: selector.compounds.map(part => ({ ...part, alternatives: part.alternatives.map(branches => branches.slice(1)) })) };
    },
    defectName: 'a reader that drops the first branch of :is()'
  });

  checkProperty({
    name: 'each selector start is inside the sheet, and the text there is the selector',
    arbitrary: cssSheet,
    holds: (starts: typeof listCssSelectorStarts) => css => {
      for (const { selector, start } of starts(css)) {
        assert.ok(start >= 0 && start < css.length, `start ${start} is outside the sheet`);
        assert.ok(collapseCssWhitespace(css.slice(start)).startsWith(selector.text), `the text at ${start} is not ${JSON.stringify(selector.text)}`);
      }
    },
    real: listCssSelectorStarts,
    defect: css => {
      let root;
      try {
        root = parse(css, { map: false });
      } catch {
        return [];
      }
      const starts: Array<{ selector: ReturnType<typeof readSelector>; start: number }> = [];
      root.walkRules(rule => {
        for (const text of rule.selectors) starts.push({ selector: readSelector(text), start: rule.source?.start?.offset ?? 0 });
      });
      return starts;
    },
    defectName: 'each selector of a list starts where its rule starts'
  });

  checkProperty({
    name: 'a length literal is a length value',
    arbitrary: fc.oneof(cssNumberWord, cssValue),
    holds: (impl: { literal: typeof isCssLengthLiteral; value: typeof isCssLengthValue }) => value => {
      if (impl.literal(value)) assert.ok(impl.value(value), `${JSON.stringify(value)} is a length literal and not a length value`);
    },
    real: { literal: isCssLengthLiteral, value: isCssLengthValue },
    defect: { literal: isCssLengthLiteral, value: value => isCssLengthValue(value) && !value.endsWith('em') },
    defectName: 'a length value check that refuses the em unit'
  });

  checkProperty({
    name: 'output items hold no white space and no comment of the sheet, outside selector lists and media params',
    arbitrary: fc.record({
      nodes: sheetNodes,
      plan: fc.record({ pads: fc.array(PAD, { minLength: 1, maxLength: 8 }), list: fc.boolean(), params: fc.boolean() })
    }).filter(({ plan }) => !padsSelectorListOrMediaParams(plan)),
    holds: (items: typeof listCssOutputItems) => ({ nodes, plan }) => {
      const tight = renderSheet(nodes, () => '');
      const padded = renderSheet(nodes, padder(plan));
      assert.deepEqual(itemTexts(items(padded)), itemTexts(items(tight)));
    },
    real: listCssOutputItems,
    defect: css => {
      try {
        return parse(css, { map: false }).nodes.map(node => ({ text: node.toString(), variables: [] }));
      } catch {
        return null;
      }
    },
    defectName: 'items that keep the text of each node as written'
  });

  const OUTPUT_ITEM_EXAMPLES: ReadonlyArray<readonly [string, string, string]> = [
    ['a media query with white space before its colon', '@media (min-width:600px){.a{color:red}}', '@media (min-width /**/:600px){.a{color:red}}'],
    ['a selector list with white space around its comma', '.a,.b{color:red}', '.a , .b{color:red}']
  ];
  for (const [name, tight, padded] of OUTPUT_ITEM_EXAMPLES) {
    it(`gives the same output items for ${name} as for the sheet with no white space (known defect)`, { todo: 'listCssOutputItems keeps the white space and comments of selector lists and at-rule params, which its doc comment rules out.' }, () => {
      assert.deepEqual(itemTexts(listCssOutputItems(padded)), itemTexts(listCssOutputItems(tight)));
    });
  }

  const COLOR_PARSER_EXAMPLES: ReadonlyArray<readonly [string, (value: string) => boolean, string]> = [
    ['isCssColorValue', isCssColorValue, 'rgb(1px)'],
    ['isCssColorTokenValue', isCssColorTokenValue, 'calc(1px)'],
    ['isCssShadowValue', isCssShadowValue, '0 1px 2px rgb(1px)']
  ];
  for (const [name, read, value] of COLOR_PARSER_EXAMPLES) {
    it(`${name} answers false, and does not throw, on ${JSON.stringify(value)} (known defect)`, { todo: 'isColorNode calls the culori parser with no catch, and culori throws a TypeError on a function with a length argument.' }, () => {
      assert.equal(read(value), false);
    });
  }

  const DEEP_NESTING = 50000;
  for (const [name, read] of [['isCssSizeValue', isCssSizeValue], ['isCssColorValue', isCssColorValue], ['isCssShadowValue', isCssShadowValue]] as const) {
    it(`${name} answers false, and does not throw, on ${DEEP_NESTING} nested repeat( (known defect)`, { todo: `${name} recurses once for each nested function and throws a RangeError on deep nesting.` }, () => {
      assert.equal(read('repeat('.repeat(DEEP_NESTING)), false);
    });
  }

  it('reads a color-mix() nested 16 deep with a number of value reads that grows at most with the square of the depth (known defect)', { todo: 'isColorMix reads each nested color twice, so the work doubles with each level of nesting.' }, () => {
    const depth = 16;
    const calls = countStringifyCalls(() => {
      isCssColorValue(nestedColorMix(depth));
    });
    assert.ok(calls <= depth * depth, `isCssColorValue made ${calls} value reads for a color-mix() nested ${depth} deep.`);
  });

  checkProperty({
    name: 'container-query length units are allowed inside token-bounded math and rejected raw',
    arbitrary: fc.record({
      n: fc.double({ min: 0.1, max: 99, noNaN: true, noDefaultInfinity: true }).map(v => Number(v.toFixed(2))),
      unit: fc.constantFrom('cqi', 'cqw', 'cqb', 'cqh', 'cqmin', 'cqmax')
    }),
    holds: (readers: { find: typeof findUntokenizedStyleValue; font: typeof isTokenizedFontSizeValue }) => ({ n, unit }) => {
      const cq = `${n}${unit}`;
      assert.equal(readers.find('padding', `clamp(var(--app-space-2), ${cq}, var(--app-space-4))`, { strictSpacing: true }), undefined);
      assert.equal(readers.font(`clamp(var(--app-type-body-size), ${cq}, var(--app-type-heading-size))`), true);
      assert.notEqual(readers.find('padding', cq, { strictSpacing: true }), undefined);
      assert.equal(readers.font(cq), false);
    },
    real: { find: findUntokenizedStyleValue, font: isTokenizedFontSizeValue },
    defect: {
      find: (prop, val, opts) => (val.includes('cqi') ? undefined : findUntokenizedStyleValue(prop, val, opts)),
      font: isTokenizedFontSizeValue
    },
    defectName: 'a style check that permits raw cqi units'
  });
});
