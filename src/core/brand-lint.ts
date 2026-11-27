import { parseOpaqueColor } from './color';
import { readFontValue } from './css';
import { attributeWithValue, listOpenTags, listPossibleOpenTags, quotedAttribute } from './markup';
import type { BlueprintProjectBundle, BrandTrait, BrandVoice, PrototypeAsset, ValidationIssue } from './types';

export const BRAND_MARK_ROLES = ['mark', 'wordmark', 'lockup', 'app-icon'] as const;

const STARTER_MARK_SVG_HASHES: ReadonlySet<string> = new Set([
  '7f20749433a594639702cbdc8eff212408c4962f13fe713b58aca9f21e233736',
  '8ae5114c3ecfb6700be402f55c2522a99beea254bec85e60d875f281f24b506f'
]);
const STARTER_BRAND_TAGLINE =
  "A neutral starting point. Replace this brand with your app's own before designing screens.";
const STARTER_MARK_DESCRIPTIONS: ReadonlySet<string> = new Set([
  'Placeholder symbol: a rounded tile with a round counter. Replace it with the app mark.',
  'Placeholder wordmark set in Inter and outlined to paths. Replace it with the app name.'
]);
const STARTER_PERSONALITY: readonly BrandTrait[] = [
  { name: 'Clear', description: 'Says one thing at a time and leaves room around it.' },
  { name: 'Calm', description: 'Quiet surfaces and steady motion; nothing shouts for attention.' },
  { name: 'Capable', description: 'Gets out of the way so the work stays in focus.' }
];
const STARTER_VOICE: BrandVoice = {
  summary: 'Plain and direct. Lead with what happened or what to do next, in as few words as it takes.',
  do: ['Saved. Your changes are live.', 'Add a payment method to continue.'],
  dont: ['Oops! Something went wrong 😬', 'Your request could not be processed at this time.']
};

const STARTER_CORE_COLOR_SRGB: ReadonlyArray<readonly [string, ReadonlyArray<readonly [number, number, number]>]> = [
  ['background', [[250, 250, 250]]],
  ['surface', [[255, 255, 255]]],
  ['surface-muted', [[244, 244, 245]]],
  ['foreground', [[24, 24, 27]]],
  ['muted', [[113, 113, 122], [99, 99, 107]]],
  ['border', [[228, 228, 231]]],
  ['border-strong', [[212, 212, 216]]],
  ['primary', [[24, 24, 27]]],
  ['on-primary', [[250, 250, 250]]],
  ['accent', [[37, 99, 235]]],
  ['destructive', [[220, 38, 38]]],
  ['success', [[22, 163, 74]]],
  ['warning', [[217, 119, 6]]],
  ['focus-ring', [[37, 99, 235]]]
];
const STARTER_CORE_COLOR_THRESHOLD = 12;
const STARTER_FONT_STACKS: ReadonlyArray<readonly [string, string]> = [
  ['--app-font-display', 'ui-sans-serif,system-ui,-apple-system,sans-serif'],
  ['--app-font-body', 'ui-sans-serif,system-ui,-apple-system,sans-serif'],
  ['--app-font-mono', 'ui-monospace,sfmono-regular,menlo,monospace']
];

const SHA256_INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
];
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

const UNSAFE_ELEMENTS: ReadonlyArray<[readonly string[], string]> = [
  [['script'], 'contains a script'],
  [['foreignobject'], 'embeds foreign HTML'],
  [['style'], 'carries a stylesheet that would restyle the page around it'],
  [['blueprint-use'], 'nests a Blueprint use'],
  [['image', 'iframe', 'object', 'embed'], 'embeds an external document or image']
];

const UNSAFE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\son[a-z]+\s*=/i, 'declares an event handler'],
  [/\b(?:xlink:)?href\s*=\s*["'](?!#)/i, 'links outside the file'],
  [/url\(\s*["']?(?!#)/i, 'loads a url() outside the file'],
  [/@import\b/i, 'imports a stylesheet'],
  [/javascript:/i, 'uses a javascript: URL']
];

const LITERAL_COLOR = /(?:fill|stroke|stop-color|flood-color|color)\s*(?:=\s*["']|:\s*)\s*(?:#[0-9a-f]{3,8}\b|(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\()/i;

/** Rejects mark sources that could run code, reach the network, or stop drawing partway when inlined. */
export function brandMarkSourceIssues(svg: string): string[] {
  let elements: Set<string>;
  try {
    elements = new Set(listPossibleOpenTags(svg).map(tag => tag.name));
  } catch (error) {
    return [(error as Error).message];
  }
  const issues = [
    ...UNSAFE_ELEMENTS.filter(([names]) => names.some(name => elements.has(name))),
    ...UNSAFE_PATTERNS.filter(([pattern]) => pattern.test(svg))
  ].map(([, issue]) => `${issue}; brand marks must be self-contained drawings. Fix: remove that content from the SVG file, and draw the mark with paths.`);
  if (!listOpenTags(svg).some(tag => tag.name === 'svg' && attributeWithValue(tag, 'viewbox'))) {
    issues.unshift('must be an <svg> with a viewBox so it scales. Fix: make <svg> the root element of this file, and add a viewBox attribute to it.');
  }
  if (/NaN|Infinity/.test(svg)) {
    issues.push('contains a NaN or Infinity coordinate, which stops the drawing partway. Fix: replace each NaN or Infinity in this file with a number.');
  }
  return issues;
}

/** Handoff rules that keep marks recolorable by their variants and identical on every platform. */
export function brandMarkHandoffIssues(svg: string): string[] {
  const issues: string[] = [];
  if (LITERAL_COLOR.test(svg)) {
    issues.push('draws with a literal color; use currentColor or var(--brand-accent) so each variant can recolor it. Fix: replace each literal color in this file with currentColor or var(--brand-accent).');
  }
  if (listOpenTags(svg).some(tag => tag.name === 'text')) {
    issues.push('sets live text; outline the lettering to paths so it never depends on an installed font. Fix: convert each <text> element in this file to paths.');
  }
  return issues;
}

/** Brand mark IDs a governed prototype source places with `<blueprint-use kind="brand-mark">`, in document order. */
export function placedBrandMarkIds(html: string): string[] {
  const ids: string[] = [];
  for (const tag of listOpenTags(html)) {
    if (tag.name !== 'blueprint-use' || quotedAttribute(tag, 'kind')?.value !== 'brand-mark') continue;
    const ref = quotedAttribute(tag, 'ref')?.value;
    if (ref && !ids.includes(ref)) ids.push(ref);
  }
  return ids;
}

/** Rejects starter placeholder brand.json copy or mark SVGs in strict handoff and readiness checks. */
export function starterBrandPlaceholderIssues(bundle: BlueprintProjectBundle<PrototypeAsset>): ValidationIssue[] {
  const brand = bundle.brand;
  if (!brand) return [];

  const placeholderMarkSvgs: string[] = [];
  const placeholderMarkDescriptions: string[] = [];
  for (const mark of brand.marks) {
    const svg = bundle.prototypeSourceContents[mark.source];
    if (svg !== undefined && STARTER_MARK_SVG_HASHES.has(sha256Hex(normalizeBrandSvg(svg)))) {
      placeholderMarkSvgs.push(mark.source);
    }
    if (STARTER_MARK_DESCRIPTIONS.has(mark.description.trim())) {
      placeholderMarkDescriptions.push(mark.id);
    }
  }

  const taglineMatches = brand.tagline !== undefined && brand.tagline.trim() === STARTER_BRAND_TAGLINE;
  const copyMatchesAll = taglineMatches && matchesStarterPersonality(brand.personality) && matchesStarterVoice(brand.voice);

  const reasons: string[] = [];
  if (placeholderMarkSvgs.length > 0) reasons.push(`starter mark SVG (${placeholderMarkSvgs.join(', ')})`);
  if (placeholderMarkDescriptions.length > 0) reasons.push(`starter mark description (${placeholderMarkDescriptions.join(', ')})`);
  if (copyMatchesAll) reasons.push('starter tagline, personality, and voice');
  else if (taglineMatches) reasons.push('starter tagline');

  if (reasons.length === 0) return [];
  return [{
    ruleId: 'brand-starter-placeholder',
    location: 'brand.json',
    message: `brand.json still holds starter placeholder content (${reasons.join('; ')}). Fix: replace the starter mark SVGs, mark descriptions, tagline, personality, and voice in brand.json and brand/*.svg with your app's own brand.`
  }];
}

/** Rejects un-themed neutral starter color and system-font token defaults in strict handoff and readiness checks. */
export function starterNeutralTokenIssues(bundle: BlueprintProjectBundle<PrototypeAsset>): ValidationIssue[] {
  const styleRefValues = new Map<string, string>();
  for (const group of bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      styleRefValues.set(token.styleRef, token.value);
    }
  }
  const lookup = (name: string): string | undefined => styleRefValues.get(name);

  let matchedColors = 0;
  for (const [id, expectedList] of STARTER_CORE_COLOR_SRGB) {
    const raw = styleRefValues.get(`--app-color-${id}`);
    const rgb = raw === undefined ? undefined : parseOpaqueColor(raw, lookup);
    if (rgb && expectedList.some(expected => rgb[0] === expected[0] && rgb[1] === expected[1] && rgb[2] === expected[2])) {
      matchedColors += 1;
    }
  }
  if (matchedColors < STARTER_CORE_COLOR_THRESHOLD) return [];

  const allFontsStarter = STARTER_FONT_STACKS.every(([styleRef, expectedStack]) => {
    const value = styleRefValues.get(styleRef);
    return value !== undefined && readFontValue(value).families.map(family => family.toLowerCase()).join(',') === expectedStack;
  });
  if (!allFontsStarter) return [];

  return [{
    ruleId: 'tokens-starter-defaults',
    boundary: 'token-group.color',
    location: 'tokens.json',
    message:
      `tokens.json still uses the neutral starter palette (${matchedColors} of 14 core color tokens) and starter system font stacks. ` +
      `Fix: replace the starter color tokens and font-display, font-body, and font-mono values in tokens.json with your app's own brand palette and typography.`
  }];
}

function normalizeBrandSvg(svg: string): string {
  return svg.replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
}

function matchesStarterPersonality(personality: readonly BrandTrait[] | undefined): boolean {
  if (!personality || personality.length !== STARTER_PERSONALITY.length) return false;
  return STARTER_PERSONALITY.every((expected, index) => {
    const actual = personality[index];
    return actual.name.trim() === expected.name && actual.description.trim() === expected.description;
  });
}

function matchesStarterVoice(voice: BrandVoice | undefined): boolean {
  if (!voice || voice.summary.trim() !== STARTER_VOICE.summary) return false;
  return stringListsEqual(voice.do, STARTER_VOICE.do) && stringListsEqual(voice.dont, STARTER_VOICE.dont);
}

function stringListsEqual(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && expected.every((item, index) => actual[index].trim() === item);
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLength = bytes.length * 8;
  const totalBytes = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalBytes);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(totalBytes - 4, bitLength >>> 0, false);

  const hash = [...SHA256_INIT];
  const schedule = new Uint32Array(64);
  for (let offset = 0; offset < totalBytes; offset += 64) {
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      if (i < 16) {
        schedule[i] = view.getUint32(offset + i * 4, false);
      } else {
        const s0 = rotr(schedule[i - 15], 7) ^ rotr(schedule[i - 15], 18) ^ (schedule[i - 15] >>> 3);
        const s1 = rotr(schedule[i - 2], 17) ^ rotr(schedule[i - 2], 19) ^ (schedule[i - 2] >>> 10);
        schedule[i] = schedule[i - 16] + s0 + schedule[i - 7] + s1;
      }
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = h + S1 + ch + SHA256_K[i] + schedule[i];
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = S0 + maj;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
  return hash.map(word => word.toString(16).padStart(8, '0')).join('');
}
