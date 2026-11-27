import assert from 'node:assert/strict';
import { describe } from 'node:test';
import fc from 'fast-check';
import {
  applyMarkupEdits,
  collectInvocationSlots,
  firstOpenTag,
  listMarkupTokens,
  listOpenTags,
  listPossibleOpenTags,
  listUsePlacements,
  parseUseAttributes,
  slotContentAccepts,
  type MarkupToken
} from '../../src/core/markup';
import { commentBody, markup, markupWithUses, plainPieces } from '../support/markup-arbitraries';
import { checkProperty } from '../support/property';

function assertFixError(name: string, read: () => unknown): void {
  try {
    read();
  } catch (error) {
    assert.ok(error instanceof Error, `${name} threw ${String(error)}, which is not an Error`);
    assert.ok(error.constructor === Error, `${name} threw a ${error.constructor.name}: ${error.message}`);
    assert.match(error.message, /Fix: /, `${name} threw an error with no Fix: line: ${error.message}`);
  }
}

interface UseReaders {
  listUsePlacements: typeof listUsePlacements;
  slotContentAccepts: typeof slotContentAccepts;
  collectInvocationSlots: typeof collectInvocationSlots;
}

const USE_READERS: UseReaders = { listUsePlacements, slotContentAccepts, collectInvocationSlots };

function withoutFixLine<T>(read: (html: string) => T): (html: string) => T {
  return html => {
    try {
      return read(html);
    } catch (error) {
      throw new Error((error as Error).message.split(' Fix:')[0]);
    }
  };
}

const ATTRIBUTE_NAME = fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/);
const ATTRIBUTE_VALUE = fc.string({ unit: fc.constantFrom(...'ab <>/=\'-&\n\t'), maxLength: 8 });

describe('markup properties', () => {
  checkProperty({
    name: 'the tokens of any text are in order, do not overlap, and stay inside the text',
    arbitrary: markup,
    holds: (tokensOf: typeof listMarkupTokens) => html => {
      let previousEnd = 0;
      for (const token of tokensOf(html)) {
        assert.ok(token.start >= previousEnd, `the ${token.kind} token at ${token.start} starts before the end ${previousEnd} of the token before it`);
        assert.ok(token.start <= token.end && token.end <= html.length, `the ${token.kind} token ${token.start}-${token.end} is not inside the text of length ${html.length}`);
        previousEnd = token.end;
      }
    },
    real: listMarkupTokens,
    defect: html => listMarkupTokens(html).map((token): MarkupToken => (token.kind === 'open' ? { ...token, end: token.end + 1 } : token)),
    defectName: 'an open tag that ends one character after its >'
  });

  checkProperty({
    name: 'the first open tag is the first tag of the open tag list',
    arbitrary: markup,
    holds: (first: typeof firstOpenTag) => html => assert.deepEqual(first(html), listOpenTags(html)[0]),
    real: firstOpenTag,
    defect: html => listOpenTags(html).find(tag => !tag.selfClosing),
    defectName: 'a first tag that skips a self-closing tag'
  });

  checkProperty({
    name: 'the possible open tags hold the start of each open tag, or the read throws an Error with a Fix: line',
    arbitrary: markup,
    holds: (possible: typeof listPossibleOpenTags) => html => {
      let starts: Set<number> | undefined;
      assertFixError('listPossibleOpenTags', () => {
        starts = new Set(possible(html).map(tag => tag.start));
      });
      if (!starts) return;
      for (const tag of listOpenTags(html)) assert.ok(starts.has(tag.start), `the open tag <${tag.name}> at ${tag.start} is not a possible open tag`);
    },
    real: listPossibleOpenTags,
    defect: html => listPossibleOpenTags(html).filter(tag => tag.start > html.indexOf('<')),
    defectName: 'a search that starts after the first <'
  });

  checkProperty({
    name: 'edits that replace each token with its own text give back the text',
    arbitrary: markup,
    holds: (apply: typeof applyMarkupEdits) => html => {
      const edits = listMarkupTokens(html).map(token => ({ start: token.start, end: token.end, text: html.slice(token.start, token.end) }));
      assert.equal(apply(html, edits), html);
    },
    real: applyMarkupEdits,
    defect: (html, edits) => (edits.length === 0 ? html : edits.map(edit => edit.text).join('')),
    defectName: 'an apply that drops the text between edits'
  });

  checkProperty({
    name: 'parseUseAttributes reads back each quoted name and value that a placement writes',
    arbitrary: fc.dictionary(ATTRIBUTE_NAME, ATTRIBUTE_VALUE, { maxKeys: 5 }),
    holds: (parse: typeof parseUseAttributes) => record => {
      const written = Object.entries(record).map(([name, value]) => `${name}="${value}"`).join(' ');
      assert.deepEqual(parse(written, 'markup'), new Map(Object.entries(record)));
    },
    real: parseUseAttributes,
    defect: text => new Map([...text.matchAll(/([a-z][a-z0-9-]*)="([^"\s]*)"/g)].map(match => [match[1], match[2]])),
    defectName: 'a reader that stops a value at white space'
  });

  checkProperty({
    name: 'the readers of <blueprint-use> throw only an Error with a Fix: line',
    arbitrary: markupWithUses,
    holds: (readers: UseReaders) => html => {
      assertFixError('listUsePlacements', () => readers.listUsePlacements(html));
      assertFixError('slotContentAccepts', () => readers.slotContentAccepts(html));
      assertFixError('collectInvocationSlots', () => readers.collectInvocationSlots(html));
    },
    real: USE_READERS,
    defect: { ...USE_READERS, listUsePlacements: withoutFixLine(listUsePlacements) },
    defectName: 'a placement reader that drops the Fix: line of the parser error'
  });

  checkProperty({
    name: 'a comment between two tags keeps the names of the open tags',
    arbitrary: fc.record({ pieces: plainPieces, comments: fc.array(fc.option(commentBody, { nil: undefined }), { maxLength: 9 }) }),
    holds: (openTags: typeof listOpenTags) => ({ pieces, comments }) => {
      const plain = pieces.join('');
      const commented = pieces.map((piece, index) => {
        const body = comments[index];
        return body === undefined ? piece : `<!--${body}-->${piece}`;
      }).join('');
      assert.deepEqual(openTags(commented).map(tag => tag.name), openTags(plain).map(tag => tag.name));
    },
    real: listOpenTags,
    defect: html => [...html.matchAll(/<([a-z][\w-]*)/gi)].map(match => listOpenTags(`<${match[1]}>`)[0]),
    defectName: 'a regex tag scan that also reads tags in a comment'
  });

  checkProperty({
    name: 'empty <template slot> passes "" while <span> keeps its wrapper tag',
    arbitrary: fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/),
    holds: (slotsOf: typeof collectInvocationSlots) => slotId => {
      assert.equal(slotsOf(`<template slot="${slotId}"></template>`).get(slotId), '');
      assert.equal(slotsOf(`<span slot="${slotId}"></span>`).get(slotId), '<span></span>');
    },
    real: collectInvocationSlots,
    defect: () => new Map(),
    defectName: 'a slot collector that omits empty template slots'
  });
});
