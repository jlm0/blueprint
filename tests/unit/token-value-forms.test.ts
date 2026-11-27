import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isCssColorTokenValue, isCssLengthValue, isCssSizeValue, isCssStrokeValue, isCssSurfaceValue, readFontValue } from '../../src/core/css';

const LEGAL_SIZES = [
  '44px',
  '0',
  '100%',
  '1.8',
  '1fr',
  'auto 1fr',
  'calc(100% - 8px)',
  'clamp(1rem, 2vw, 2rem)',
  'min(100%, 40rem)',
  '112px minmax(0, 1fr)',
  'repeat(3, max-content)',
  'minmax(0, 1280px)',
  'repeat(auto-fill, minmax(168px, 1fr))',
  'fit-content(40rem) 1fr',
  '[full-start] 1fr [full-end]'
];
const ILLEGAL_SIZES = ['auto', 'wide', '#fff', '12px wide', 'minmax(0)', 'repeat(3)', 'repeat(three, 1fr)', 'url(a.png)', '1.8 wide'];
const LEGAL_COLORS = [
  '#fff',
  'rgba(0, 0, 0, 0.5)',
  'linear-gradient(90deg, #000, #fff)',
  'radial-gradient(circle, #000, transparent)',
  'conic-gradient(#000, #fff)',
  'repeating-linear-gradient(45deg, #000 0 2px, #fff 2px 4px)'
];
const ILLEGAL_COLORS = ['wide', '12px', 'url(a.png)', 'linear-gradient()', 'linear-gradient(#000)', 'wavy-gradient(#000, #fff)', '#000 linear-gradient(#000, #fff)'];

describe('token value forms', () => {
  for (const value of LEGAL_SIZES) it(`a size token holds ${value}`, () => assert.equal(isCssSizeValue(value), true));
  for (const value of ILLEGAL_SIZES) it(`a size token refuses ${value}`, () => assert.equal(isCssSizeValue(value), false));
  for (const value of LEGAL_COLORS) it(`a color token holds ${value}`, () => assert.equal(isCssColorTokenValue(value), true));
  for (const value of ILLEGAL_COLORS) it(`a color token refuses ${value}`, () => assert.equal(isCssColorTokenValue(value), false));

  it('a space or radius token holds one length and refuses a track list or a plain number', () => {
    assert.equal(isCssLengthValue('clamp(1rem, 2vw, 2rem)'), true);
    assert.equal(isCssLengthValue('1fr 1fr'), false);
    assert.equal(isCssLengthValue('1.8'), false);
  });

  it('a typography token takes a math function or var() as the size of a font shorthand', () => {
    for (const value of [
      '400 clamp(64px, 10.5vw, 152px)/0.9 var(--app-font-sans)',
      '300 calc(var(--app-space-4) * 2)/1.04 var(--app-font-sans)',
      'min(4vw, 32px) var(--app-font-sans)',
      'italic 600 max(1rem, 2vw)/1.2 var(--app-font-sans)',
      '400 var(--app-type-section-size)/1.04 var(--app-font-sans)'
    ]) assert.equal(readFontValue(value).form, 'shorthand', value);
    assert.equal(readFontValue('clamp(1rem, 2vw, 2rem)').form, 'length');
    assert.equal(readFontValue('var(--app-font-sans), sans-serif').form, 'family-list');
    assert.equal(readFontValue('var(--app-font-sans)').form, 'family-list');
    assert.equal(readFontValue('400 wide/1 var(--app-font-sans)').form, 'other');
  });

  it('a font shorthand with a math size still names its families for the brand font rule', () => {
    assert.deepEqual(readFontValue('400 clamp(1rem, 2vw, 2rem)/1.2 "Comic Neue", serif').families, ['Comic Neue', 'serif']);
  });

  it('a typography token parses font weights, line heights, tracking, text casing, normal, and var() shorthands with no false families', () => {
    for (const [value, form] of [
      ['400', 'weight'],
      ['700', 'weight'],
      ['bold', 'weight'],
      ['lighter', 'weight'],
      ['1.5', 'line-height'],
      ['1.05', 'line-height'],
      ['0em', 'length'],
      ['-0.02em', 'length'],
      ['14px', 'length'],
      ['uppercase', 'casing'],
      ['lowercase', 'casing'],
      ['capitalize', 'casing'],
      ['none', 'casing'],
      ['normal', 'normal'],
      ['var(--app-type-body-weight) var(--app-type-body-size)/var(--app-type-body-line-height) var(--app-font-body)', 'shorthand'],
      ['var(--app-type-display-weight) var(--app-type-display-size)/1.1 "Inter", sans-serif', 'shorthand']
    ] as const) {
      const parsed = readFontValue(value);
      assert.equal(parsed.form, form, value);
      if (value.includes('"Inter"')) {
        assert.deepEqual(parsed.families, ['Inter', 'sans-serif']);
      } else {
        assert.deepEqual(parsed.families, [], value);
      }
    }
    for (const bad of ['-100', '1200', '-1.2', '400 14px/-1 var(--app-font-body)']) {
      assert.equal(readFontValue(bad).form, 'other', bad);
    }
  });

  it('a stroke token parses widths and CSS line styles and refuses invalid values', () => {
    for (const value of ['0', '1px', '2.5px', '0.125rem', 'calc(1px * 2)', 'none', 'solid', 'dashed', 'dotted', 'double', 'ridge']) {
      assert.equal(isCssStrokeValue(value), true, value);
    }
    for (const value of ['1px solid', '50%', '#18181b', '1.5', 'wavy', 'auto']) {
      assert.equal(isCssStrokeValue(value), false, value);
    }
  });

  it('a surface token parses opacity percentages, depth steps, none, and backdrop filters and refuses invalid values', () => {
    for (const value of ['100%', '72%', '0%', '-0.021', '0.036', 'none', 'blur(12px)', 'blur(0px)', 'blur(16px) saturate(180%)', 'blur(8px) brightness(95%) hue-rotate(15deg)']) {
      assert.equal(isCssSurfaceValue(value), true, value);
    }
    for (const value of ['-10%', '120%', '50', '-0.9', 'blur(-4px)', 'url(filter.svg)', '#ffffff', '16px', 'solid']) {
      assert.equal(isCssSurfaceValue(value), false, value);
    }
  });
});
