import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cssHasImport,
  findUntokenizedStyleValue,
  isCssLengthLiteral,
  isEmptyInsetShape,
  isTokenizedFontSizeValue,
  listCssDeclarations,
  rewriteCssUrls,
  scopeCssForShadowRoot
} from '../../src/core/css';

describe('CSS reader', () => {
  it('keeps offsets and the byte order mark when it rewrites a url', () => {
    const css = '﻿.a { background: url(a.png) }';
    assert.equal(rewriteCssUrls(css, value => `url("${value}!")`), '﻿.a { background: url("a.png!") }');
    assert.deepEqual(listCssDeclarations(css).map(declaration => declaration.value), ['url(a.png)']);
  });

  it('reads a url and a color that a character CSS does not treat as whitespace hides from postcss', () => {
    for (const space of ['\u00a0', '\u000b', '\u3000']) {
      for (const quote of ['"', "'"]) {
        const urls: string[] = [];
        rewriteCssUrls(`.bp { URL(${space}${quote}c) ; background-image: url(https://example.com/p1.png); d: ${quote}): x; }`, value => {
          urls.push(value);
          return '';
        });
        assert.ok(urls.includes('https://example.com/p1.png'), JSON.stringify(space + quote));
        const declarations = listCssDeclarations(`.bp { URL(${space}${quote}c) ; color: #123456; d: ${quote}): x; }`);
        assert.ok(declarations.some(declaration => declaration.hasColorLiteral), JSON.stringify(space + quote));
      }
    }
  });

  it('reads each declaration with its property, its important flag, and its literals', () => {
    assert.deepEqual(listCssDeclarations('.a { MARGIN : /* x */ -1.5rem  2px !important ; *zoom: 1; _gap: 3px; --x: #FFF; b: c }'), [
      { property: 'margin', value: '-1.5rem 2px !important', hasColorLiteral: false, namedColors: [], lengths: ['-1.5rem', '2px'], variables: [], important: true, inFontFace: false },
      { property: 'zoom', value: '1', hasColorLiteral: false, namedColors: [], lengths: [], variables: [], important: false, inFontFace: false },
      { property: '_gap', value: '3px', hasColorLiteral: false, namedColors: [], lengths: ['3px'], variables: [], important: false, inFontFace: false },
      { property: '--x', value: '#FFF', hasColorLiteral: true, namedColors: [], lengths: [], variables: [], important: false, inFontFace: false },
      { property: 'b', value: 'c', hasColorLiteral: false, namedColors: [], lengths: [], variables: [], important: false, inFontFace: false }
    ]);
  });

  it('counts a literal in a var() fallback only when a function in the fallback is not a reference', () => {
    const read = (value: string) => {
      const [declaration] = listCssDeclarations(`.a { b: ${value}; }`);
      return [declaration.hasColorLiteral, declaration.lengths];
    };
    assert.deepEqual(read('var(--a, #fff)'), [false, []]);
    assert.deepEqual(read('var(--a, var(--b, 1px))'), [false, []]);
    assert.deepEqual(read('var(--a, url(#fff))'), [false, []]);
    assert.deepEqual(read('var(--a, rgb(0, 0, 0))'), [true, []]);
    assert.deepEqual(read('var(--a, calc(1px + 2px))'), [false, ['1px', '2px']]);
    assert.deepEqual(read('min(2px*var(--a), 3px)'), [false, ['2px', '3px']]);
    assert.deepEqual(read('url(#fff) RGB(0 0 0)'), [true, []]);
    assert.deepEqual(read('"#fff" "rgb(0 0 0)" "1px"'), [false, []]);
  });

  it('skips an empty url, and reads a url in a selector and in an at-rule prelude', () => {
    const seen: string[] = [];
    rewriteCssUrls('.a { b: url(); c: url(""); d: url(e.png); } .f[g=url(h.png)] { i: j } @document url(k.png) { }', value => {
      seen.push(value);
      return value;
    });
    assert.deepEqual(seen, ['e.png', 'h.png', 'k.png']);
  });

  it('does not throw on any shape of CSS that postcss refuses or cannot walk', () => {
    const deep = 'a{'.repeat(50_000) + '}'.repeat(50_000);
    const deepValue = `.a { b: ${'('.repeat(50_000)}${')'.repeat(50_000)}; }`;
    for (const css of ['.a {', '.a }', '"', '/*', 'a b;', '.a { b: c d: e; }', 'url(', '@', deep, deepValue]) {
      assert.doesNotThrow(() => {
        listCssDeclarations(css);
        cssHasImport(css);
        rewriteCssUrls(css, value => value);
      }, css.slice(0, 40));
    }
  });

  it('reads a token length value', () => {
    for (const value of ['4px', '-1.5rem', '.5em']) assert.equal(isCssLengthLiteral(value), true, value);
    for (const value of ['4', '4vw', 'calc(4px)', '4px 2px']) assert.equal(isCssLengthLiteral(value), false, value);
  });
});

describe('image-set strings', () => {
  it('rewrites a string in image-set as a url, and leaves the resolution as written', () => {
    assert.equal(
      rewriteCssUrls('.a { background-image: image-set("a.png" 1x, url(b.png) 2x, -webkit-image-set("c.png" 3x)); }', value => `url("${value}!")`),
      '.a { background-image: image-set(url("a.png!") 1x, url("b.png!") 2x, -webkit-image-set(url("c.png!") 3x)); }'
    );
  });

  it('leaves an empty string in image-set as written', () => {
    assert.equal(rewriteCssUrls('.a { background-image: image-set("" 1x); }', value => `url("${value}!")`), '.a { background-image: image-set("" 1x); }');
  });
});

describe('empty inset shapes', () => {
  it('reads each computed inset() whose opposing offsets reach 100 %', () => {
    for (const value of ['inset(50%)', 'inset(50% round 4px)', 'inset(0px 50%)', 'inset(100%)', 'inset(50% 10px)', 'inset(10% 50% 30%)', 'inset(0px 100% 100% 0px)', 'inset(-10% 110%)']) {
      assert.equal(isEmptyInsetShape(value), true, value);
    }
  });

  it('refuses each form that it cannot prove empty', () => {
    for (const value of [
      'none', 'inset(0px)', 'inset(49% 49%)', 'inset(50px)', 'inset(10% 20% 30%)', 'inset(50% 10px 40% 0px)', 'inset(50%) content-box', 'inset(calc(50% + 1px))',
      'circle(0px)', 'polygon(0px 0px, 0px 0px, 0px 0px)', 'url("#x")', 'inset()', 'inset(50%', 'inset(1% 2% 3% 4% 5%)', 'inset(50%) inset(50%)'
    ]) {
      assert.equal(isEmptyInsetShape(value), false, value);
    }
  });
});

describe('container query math and shadow container nesting', () => {
  it('allows container-query units only inside token-bounded math expressions', () => {
    for (const unit of ['cqi', 'cqw', 'cqb', 'cqh', 'cqmin', 'cqmax']) {
      assert.equal(
        findUntokenizedStyleValue('padding', `clamp(var(--app-space-2), 4${unit}, var(--app-space-4))`, { strictSpacing: true }),
        undefined
      );
      assert.equal(isTokenizedFontSizeValue(`clamp(var(--app-type-body-size), 3.5${unit}, var(--app-type-heading-size))`), true);
      assert.deepEqual(
        findUntokenizedStyleValue('padding', `4${unit}`, { strictSpacing: true }),
        { category: 'spacing', part: `4${unit}` }
      );
      assert.deepEqual(
        findUntokenizedStyleValue('padding', `clamp(8px, 4${unit}, 16px)`, { strictSpacing: true }),
        { category: 'spacing', part: `clamp(8px, 4${unit}, 16px)` }
      );
      assert.equal(isTokenizedFontSizeValue(`4${unit}`), false);
      assert.equal(isTokenizedFontSizeValue(`clamp(12px, 4${unit}, 20px)`), false);
    }
    assert.deepEqual(
      findUntokenizedStyleValue('padding', 'clamp(var(--app-space-2), 4vw, var(--app-space-4))', { strictSpacing: true }),
      { category: 'spacing', part: 'clamp(var(--app-space-2), 4vw, var(--app-space-4))' }
    );
    assert.equal(isTokenizedFontSizeValue('clamp(var(--app-type-body-size), 3vw, var(--app-type-heading-size))'), false);
  });

  it('transforms nested rules and nested @media/@container inside a Rule for Shadow DOM', () => {
    const input = `
      .card {
        min-height: 100vh;
        @media (max-width: 767px) {
          .card__mobile { width: 50vw; }
        }
        @media (min-width: 1024px) {
          .card__desktop { width: 50vw; }
        }
        @container (min-width: 240px) {
          .card__cq { height: 50vh; }
        }
        html & {
          padding-top: 10vh;
        }
      }
    `;
    const scoped = scopeCssForShadowRoot(input, { viewportWidth: 390, viewportHeight: 844 });
    assert.match(scoped.css, /min-height:\s*844px;/);
    assert.match(scoped.css, /\.card__mobile\s*\{\s*width:\s*195px;/);
    assert.doesNotMatch(scoped.css, /\.card__desktop/);
    assert.match(scoped.css, /@container \(min-width: 240px\)\s*\{\s*\.card__cq\s*\{\s*height:\s*422px;/);
    assert.match(scoped.css, /\.bp-shadow-root &\s*\{\s*padding-top:\s*84\.4px;/);
  });
});
