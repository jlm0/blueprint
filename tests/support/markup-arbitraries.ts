import fc from 'fast-check';

const SOUP_CHARACTER = fc.constantFrom(...'<>/!-="\' abp\n?[]&;'.split(''), '<!--', '-->', '<![CDATA[', ']]>', '</', '/>', '<blueprint-use', 'slot="a"');

export const markupSoup: fc.Arbitrary<string> = fc.array(SOUP_CHARACTER, { maxLength: 30 }).map(parts => parts.join(''));

const ELEMENT = fc.constantFrom('div', 'span', 'p', 'section', 'a', 'b', 'svg', 'path', 'foreignObject', 'template', 'math', 'slot', 'img', 'br', 'input', 'DIV');
const RAW_TEXT_ELEMENT = fc.constantFrom('script', 'style', 'textarea', 'title');
const ATTRIBUTE_NAME = fc.constantFrom('class', 'id', 'slot', 'name', 'kind', 'ref', 'data-blueprint-slot', 'data-blueprint-section', 'hidden', 'x:y', 'DATA-X');
const ATTRIBUTE_VALUE = fc.string({ unit: fc.constantFrom(...'ab <>/=\'-&'), maxLength: 6 });

export const attribute: fc.Arbitrary<string> = fc.tuple(ATTRIBUTE_NAME, ATTRIBUTE_VALUE, fc.constantFrom('"', "'", '', 'none'))
  .map(([name, value, quote]) => {
    if (quote === 'none') return name;
    if (quote === '') return `${name}=${value.replace(/[\s>'"<=`]/g, '') || 'v'}`;
    return `${name}=${quote}${value.replaceAll(quote, '')}${quote}`;
  });

const attributes = fc.array(attribute, { maxLength: 3 }).map(list => list.map(text => ` ${text}`).join(''));

const TEXT = fc.string({ unit: fc.constantFrom(...'ab &;\n'), maxLength: 6 });
const COMMENT_TEXT = fc.string({ unit: fc.constantFrom(...'ab <>/'), maxLength: 8 }).map(text => text.replace(/^>|^->/, ''));

export const markupTree = fc.letrec<{ nodes: string; node: string }>(tie => ({
  nodes: fc.array(tie('node'), { maxLength: 4 }).map(parts => parts.join('')),
  node: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    TEXT,
    COMMENT_TEXT.map(text => `<!--${text}-->`),
    fc.tuple(ELEMENT, attributes, tie('nodes'), fc.constantFrom('closed', 'open', 'self')).map(([name, attrs, children, form]) => {
      if (form === 'self') return `<${name}${attrs}/>`;
      return form === 'closed' ? `<${name}${attrs}>${children}</${name}>` : `<${name}${attrs}>${children}`;
    }),
    fc.tuple(RAW_TEXT_ELEMENT, attributes, fc.string({ unit: fc.constantFrom(...'a<>/b- '), maxLength: 8 })).map(([name, attrs, text]) => `<${name}${attrs}>${text}</${name}>`),
    fc.tuple(fc.array(attribute, { maxLength: 3 }), tie('nodes'), fc.boolean()).map(([attrs, children, closed]) => {
      const opening = `<blueprint-use${attrs.map(text => ` ${text}`).join('')}>`;
      return closed ? `${opening}${children}</blueprint-use>` : opening;
    }),
    fc.constantFrom('<!doctype html>', '<![CDATA[x]]>', '<?xml x?>', '</p x>', '<br>', '<a', '</')
  )
}));

export const markup: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: markupTree.nodes, weight: 4 },
  { arbitrary: markupSoup, weight: 2 },
  { arbitrary: fc.tuple(markupTree.nodes, markupSoup, fc.nat()).map(([tree, soup, at]) => {
    const index = tree.length === 0 ? 0 : at % tree.length;
    return `${tree.slice(0, index)}${soup}${tree.slice(index)}`;
  }), weight: 1 }
);

const USE_KIND = fc.constantFrom('primitive', 'component', 'brand-mark', 'section');
const USE_REF = fc.constantFrom('button', 'card', 'row', '');

const useMarkup = fc.letrec<{ nodes: string; node: string }>(tie => ({
  nodes: fc.array(tie('node'), { maxLength: 3 }).map(parts => parts.join('')),
  node: fc.oneof(
    { depthSize: 'small', maxDepth: 3 },
    TEXT,
    fc.constantFrom('<img src="a.png">', '<svg><path/></svg>', '<svg>', '<picture></picture>'),
    fc.tuple(fc.constantFrom('div', 'span', 'p'), fc.option(fc.constantFrom('title', 'icon', 'default', ''), { nil: undefined }), tie('nodes')).map(([name, slot, children]) => (
      `<${name}${slot === undefined ? '' : ` slot="${slot}"`}>${children}</${name}>`
    )),
    fc.tuple(USE_KIND, USE_REF, fc.array(attribute, { maxLength: 2 }), tie('nodes'), fc.constantFrom('closed', 'self', 'open')).map(([kind, ref, extra, children, form]) => {
      const attrs = ` kind="${kind}" ref="${ref}"${extra.map(text => ` ${text}`).join('')}`;
      if (form === 'self') return `<blueprint-use${attrs}/>`;
      return form === 'closed' ? `<blueprint-use${attrs}>${children}</blueprint-use>` : `<blueprint-use${attrs}>${children}`;
    })
  )
}));

export const markupWithUses: fc.Arbitrary<string> = fc.oneof({ arbitrary: useMarkup.nodes, weight: 4 }, { arbitrary: markup, weight: 1 });

const PLAIN_ELEMENT = fc.constantFrom('div', 'span', 'p', 'section', 'b', 'img', 'br', 'blueprint-use', 'svg', 'path');

/** Tags and text with no raw text element, so that a comment between two pieces sits between tags. */
export const plainPieces: fc.Arbitrary<string[]> = fc.array(fc.oneof(
  fc.tuple(PLAIN_ELEMENT, attributes).map(([name, attrs]) => `<${name}${attrs}>`),
  PLAIN_ELEMENT.map(name => `</${name}>`),
  fc.string({ unit: fc.constantFrom(...'ab \n&;'), minLength: 1, maxLength: 5 })
), { maxLength: 8 });

export const commentBody: fc.Arbitrary<string> = fc.string({ unit: fc.constantFrom(...'ab <>/="\'!'), maxLength: 10 })
  .filter(text => !text.startsWith('>') && !text.endsWith('<!') && !text.includes('--'));
