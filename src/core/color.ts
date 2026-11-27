import { clampChroma, converter, interpolate, parse } from 'culori';
import valueParser from 'postcss-value-parser';
import { resolveCssVariables } from './css';

export const DEFAULT_LIGHT_SURFACE_STEP = -0.021;
export const DEFAULT_DARK_SURFACE_STEP = 0.036;
export const LIGHT_SURFACE_THRESHOLD = 0.6;

export interface OklchColor {
  l: number;
  c: number;
  h: number;
  alpha: number;
}

export interface ResolvedColor {
  oklch: OklchColor;
  rgb: [number, number, number];
  alpha: number;
  css: string;
}

const toRgb = converter('rgb');
const toOklch = converter('oklch');
const toOklab = converter('oklab');
const toLch = converter('lch');
const toLab = converter('lab');
const toHsl = converter('hsl');
const toHwb = converter('hwb');

/** Derives a child's inner corner radius by subtracting container padding from the container radius. */
export function concentricRadiusPx(outerRadiusPx: number, paddingPx: number): number {
  return Math.max(0, outerRadiusPx - paddingPx);
}

/** Resolves any CSS color literal, variable chain, `color-mix()`, or CSS Color 5 relative color expression into sRGB and OKLCH. */
export function resolveColor(
  value: string,
  lookup?: (name: string) => string | undefined,
  seen: Set<string> = new Set()
): ResolvedColor | undefined {
  const expanded = lookup ? resolveCssVariables(value, lookup, seen) : value;
  const trimmed = expanded.trim();
  if (!trimmed) return undefined;

  const direct = parse(trimmed);
  if (direct) {
    return buildResolvedColor(direct, trimmed);
  }

  const nodes = significantValueNodes(trimmed);
  if (nodes.length !== 1 || nodes[0].type !== 'function' || nodes[0].unclosed) return undefined;
  const fn = nodes[0];
  const name = fn.value.toLowerCase();
  if (name === 'color-mix') {
    return resolveColorMix(fn, lookup, seen);
  }
  if (name === 'oklch' || name === 'oklab' || name === 'lch' || name === 'lab' || name === 'rgb' || name === 'rgba' || name === 'hsl' || name === 'hsla' || name === 'hwb') {
    return resolveRelativeColor(name, fn, lookup, seen);
  }
  return undefined;
}

/** @returns The sRGB channels (0 to 255) and clamped alpha (0 to 1) of any valid CSS color. */
export function parseColorWithAlpha(
  value: string,
  lookup?: (name: string) => string | undefined
): { rgb: [number, number, number]; alpha: number } | undefined {
  const resolved = resolveColor(value, lookup);
  return resolved ? { rgb: resolved.rgb, alpha: resolved.alpha } : undefined;
}

/** @returns The sRGB channels from 0 to 255 of a CSS color with no transparency, because contrast has no answer for a translucent color. */
export function parseOpaqueColor(
  value: string,
  lookup?: (name: string) => string | undefined
): [number, number, number] | undefined {
  const parsed = parseColorWithAlpha(value, lookup);
  return parsed && parsed.alpha === 1 ? parsed.rgb : undefined;
}

/** @returns Perceptual OKLCH channels for any valid or relative CSS color. */
export function parseColorToOklch(
  value: string,
  lookup?: (name: string) => string | undefined
): OklchColor | undefined {
  return resolveColor(value, lookup)?.oklch;
}

/** @returns Euclidean distance in perceptual OKLab space between two colors. */
export function oklabDistance(a: OklchColor, b: OklchColor): number {
  const aRad = (a.h * Math.PI) / 180;
  const bRad = (b.h * Math.PI) / 180;
  const dl = a.l - b.l;
  const da = a.c * Math.cos(aRad) - b.c * Math.cos(bRad);
  const db = a.c * Math.sin(aRad) - b.c * Math.sin(bRad);
  return Math.hypot(dl, da, db);
}

/** Computes surface level `level` (1..6) in OKLCH by stepping lightness from `baseValue`. */
export function stepSurfaceOklch(
  baseValue: string,
  level: number,
  stepOverride?: string,
  lookup?: (name: string) => string | undefined
): { css: string; oklch: OklchColor } | undefined {
  const base = resolveColor(baseValue, lookup);
  if (!base) return undefined;
  const step = parseSurfaceStep(base.oklch.l, stepOverride, lookup);
  if (step === undefined) return undefined;
  const nextL = clamp01(base.oklch.l + step * (level - 1));
  const clamped = clampChroma(
    { mode: 'oklch', l: nextL, c: base.oklch.c, h: base.oklch.h, alpha: base.alpha },
    'oklch'
  );
  const oklch: OklchColor = {
    l: nextL,
    c: clamped.c ?? 0,
    h: Number.isFinite(clamped.h) ? (clamped.h as number) : 0,
    alpha: base.alpha
  };
  return { css: formatOklchCss(oklch), oklch };
}

/** Derives levels 1..6 from a base surface color and optional relative lightness step. */
export function deriveSurfaceLadder(
  baseSurfaceValue: string,
  stepOverride?: string,
  lookup?: (name: string) => string | undefined
): Array<{ level: number; css: string; oklch: OklchColor }> {
  const base = resolveColor(baseSurfaceValue, lookup);
  if (!base) return [];
  const levels: Array<{ level: number; css: string; oklch: OklchColor }> = [
    { level: 1, css: base.css, oklch: base.oklch }
  ];
  for (let level = 2; level <= 6; level += 1) {
    const stepped = stepSurfaceOklch(baseSurfaceValue, level, stepOverride, lookup);
    if (!stepped) break;
    levels.push({ level, ...stepped });
  }
  return levels;
}

function parseSurfaceStep(
  baseLightness: number,
  stepOverride: string | undefined,
  lookup?: (name: string) => string | undefined
): number | undefined {
  if (stepOverride === undefined) {
    return baseLightness >= LIGHT_SURFACE_THRESHOLD ? DEFAULT_LIGHT_SURFACE_STEP : DEFAULT_DARK_SURFACE_STEP;
  }
  const resolved = (lookup ? resolveCssVariables(stepOverride, lookup) : stepOverride).trim();
  const numeric = Number(resolved);
  return Number.isFinite(numeric) ? numeric : undefined;
}

function buildResolvedColor(culoriColor: NonNullable<ReturnType<typeof parse>>, css: string): ResolvedColor {
  const clamped = clampChroma(culoriColor, 'rgb');
  const rgbColor = toRgb(clamped);
  const oklchColor = toOklch(culoriColor);
  const alpha = clamp01(culoriColor.alpha ?? 1);
  return {
    oklch: {
      l: oklchColor.l ?? 0,
      c: oklchColor.c ?? 0,
      h: Number.isFinite(oklchColor.h) ? (oklchColor.h as number) : 0,
      alpha
    },
    rgb: [channel(rgbColor.r), channel(rgbColor.g), channel(rgbColor.b)],
    alpha,
    css
  };
}

function resolveColorMix(
  fn: valueParser.FunctionNode,
  lookup: ((name: string) => string | undefined) | undefined,
  seen: Set<string>
): ResolvedColor | undefined {
  const segments = splitTopLevelCommas(fn.nodes);
  if (segments.length !== 3) return undefined;
  const spaceTokens = segments[0].map(node => node.value.toLowerCase());
  if (spaceTokens[0] !== 'in' || spaceTokens.length < 2) return undefined;
  const rawMode = spaceTokens[1];
  const mode = rawMode === 'oklch' ? 'oklch' : rawMode === 'oklab' ? 'oklab' : rawMode === 'lch' ? 'lch' : rawMode === 'lab' ? 'lab' : rawMode === 'hsl' ? 'hsl' : rawMode === 'hwb' ? 'hwb' : 'rgb';

  const first = parseMixSide(segments[1], lookup, seen);
  const second = parseMixSide(segments[2], lookup, seen);
  if (!first || !second) return undefined;

  let p1 = first.percent;
  let p2 = second.percent;
  if (p1 === undefined && p2 === undefined) {
    p1 = 50;
    p2 = 50;
  } else if (p1 !== undefined && p2 === undefined) {
    p2 = 100 - p1;
  } else if (p1 === undefined && p2 !== undefined) {
    p1 = 100 - p2;
  }
  const total = (p1 ?? 0) + (p2 ?? 0);
  if (total <= 0) return undefined;
  const t = (p2 ?? 0) / total;
  const alphaMultiplier = total < 100 ? total / 100 : 1;

  const startColor = { mode: 'rgb' as const, r: first.color.rgb[0] / 255, g: first.color.rgb[1] / 255, b: first.color.rgb[2] / 255, alpha: first.color.alpha };
  const endColor = { mode: 'rgb' as const, r: second.color.rgb[0] / 255, g: second.color.rgb[1] / 255, b: second.color.rgb[2] / 255, alpha: second.color.alpha };
  const mixed = interpolate([startColor, endColor], mode)(t);
  const adjusted = { ...mixed, alpha: clamp01((mixed.alpha ?? 1) * alphaMultiplier) };
  return buildResolvedColor(adjusted as NonNullable<ReturnType<typeof parse>>, valueParser.stringify(fn));
}

function parseMixSide(
  nodes: valueParser.Node[],
  lookup: ((name: string) => string | undefined) | undefined,
  seen: Set<string>
): { color: ResolvedColor; percent?: number } | undefined {
  if (nodes.length === 0 || nodes.length > 2) return undefined;
  let color: ResolvedColor | undefined;
  let percent: number | undefined;
  for (const node of nodes) {
    const parsedUnit = node.type === 'word' ? valueParser.unit(node.value) : false;
    if (parsedUnit !== false && parsedUnit.unit === '%' && percent === undefined) {
      const numeric = Number(parsedUnit.number);
      if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) return undefined;
      percent = numeric;
      continue;
    }
    if (color === undefined) {
      color = resolveColor(valueParser.stringify(node), lookup, seen);
      if (color) continue;
    }
    return undefined;
  }
  return color ? { color, percent } : undefined;
}

function resolveRelativeColor(
  fnName: 'oklch' | 'oklab' | 'lch' | 'lab' | 'rgb' | 'rgba' | 'hsl' | 'hsla' | 'hwb',
  fn: valueParser.FunctionNode,
  lookup: ((name: string) => string | undefined) | undefined,
  seen: Set<string>
): ResolvedColor | undefined {
  const args = fn.nodes.filter(child => child.type !== 'space' && child.type !== 'comment');
  if (args.length < 5 || args[0].type !== 'word' || args[0].value.toLowerCase() !== 'from') return undefined;
  const origin = resolveColor(valueParser.stringify(args[1]), lookup, seen);
  if (!origin) return undefined;

  const rest = args.slice(2);
  const slashIndex = rest.findIndex(node => node.type === 'div' && node.value === '/');
  const channelArgs = slashIndex >= 0 ? rest.slice(0, slashIndex) : rest;
  const alphaArg = slashIndex >= 0 ? rest.slice(slashIndex + 1) : undefined;
  if (channelArgs.length !== 3) return undefined;
  if (alphaArg && alphaArg.length !== 1) return undefined;

  const originRgb = { mode: 'rgb' as const, r: origin.rgb[0] / 255, g: origin.rgb[1] / 255, b: origin.rgb[2] / 255, alpha: origin.alpha };
  let env: Record<string, number>;
  let mode: 'oklch' | 'oklab' | 'lch' | 'lab' | 'rgb' | 'hsl' | 'hwb';

  if (fnName === 'oklch') {
    mode = 'oklch';
    env = { l: origin.oklch.l, c: origin.oklch.c, h: origin.oklch.h, alpha: origin.alpha };
  } else if (fnName === 'oklab') {
    mode = 'oklab';
    const lab = toOklab(originRgb);
    env = { l: lab.l ?? 0, a: lab.a ?? 0, b: lab.b ?? 0, alpha: origin.alpha };
  } else if (fnName === 'lch') {
    mode = 'lch';
    const lch = toLch(originRgb);
    env = { l: lch.l ?? 0, c: lch.c ?? 0, h: Number.isFinite(lch.h) ? (lch.h as number) : 0, alpha: origin.alpha };
  } else if (fnName === 'lab') {
    mode = 'lab';
    const lab = toLab(originRgb);
    env = { l: lab.l ?? 0, a: lab.a ?? 0, b: lab.b ?? 0, alpha: origin.alpha };
  } else if (fnName === 'hsl' || fnName === 'hsla') {
    mode = 'hsl';
    const hsl = toHsl(originRgb);
    env = { h: Number.isFinite(hsl.h) ? (hsl.h as number) : 0, s: (hsl.s ?? 0) * 100, l: (hsl.l ?? 0) * 100, alpha: origin.alpha };
  } else if (fnName === 'hwb') {
    mode = 'hwb';
    const hwb = toHwb(originRgb);
    env = { h: Number.isFinite(hwb.h) ? (hwb.h as number) : 0, w: (hwb.w ?? 0) * 100, b: (hwb.b ?? 0) * 100, alpha: origin.alpha };
  } else {
    mode = 'rgb';
    env = { r: origin.rgb[0], g: origin.rgb[1], b: origin.rgb[2], alpha: origin.alpha };
  }

  const c1 = evaluateChannelNode(channelArgs[0], env, mode, 0);
  const c2 = evaluateChannelNode(channelArgs[1], env, mode, 1);
  const c3 = evaluateChannelNode(channelArgs[2], env, mode, 2);
  const alpha = alphaArg ? evaluateChannelNode(alphaArg[0], env, 'alpha', 0) : origin.alpha;
  if (c1 === undefined || c2 === undefined || c3 === undefined || alpha === undefined) return undefined;

  const built =
    mode === 'oklch' || mode === 'lch'
      ? { mode, l: mode === 'oklch' ? clamp01(c1) : Math.max(0, c1), c: Math.max(0, c2), h: c3, alpha: clamp01(alpha) }
      : mode === 'oklab' || mode === 'lab'
        ? { mode, l: mode === 'oklab' ? clamp01(c1) : Math.max(0, c1), a: c2, b: c3, alpha: clamp01(alpha) }
        : mode === 'hsl'
          ? { mode, h: c1, s: c2 / 100, l: c3 / 100, alpha: clamp01(alpha) }
          : mode === 'hwb'
            ? { mode, h: c1, w: c2 / 100, b: c3 / 100, alpha: clamp01(alpha) }
            : { mode: 'rgb' as const, r: clamp01(c1 / 255), g: clamp01(c2 / 255), b: clamp01(c3 / 255), alpha: clamp01(alpha) };

  return buildResolvedColor(built as NonNullable<ReturnType<typeof parse>>, valueParser.stringify(fn));
}

function evaluateChannelNode(
  node: valueParser.Node,
  env: Record<string, number>,
  mode: string,
  index: number
): number | undefined {
  if (node.type === 'word') {
    const key = node.value.toLowerCase();
    if (key === 'none') return 0;
    if (key in env) return env[key];
    const parsed = valueParser.unit(node.value);
    if (parsed !== false) {
      const numeric = Number(parsed.number);
      if (!Number.isFinite(numeric)) return undefined;
      if (parsed.unit === '%') {
        if (mode === 'alpha') return numeric / 100;
        if (mode === 'oklch' || mode === 'oklab') {
          if (index === 0) return numeric / 100;
          if (index === 1) return (numeric / 100) * 0.4;
          if (index === 2 && mode === 'oklab') return (numeric / 100) * 0.4;
        }
        if (mode === 'rgb') return (numeric / 100) * 255;
        return numeric;
      }
      if (parsed.unit === 'deg' || parsed.unit === '') return numeric;
      if (parsed.unit === 'turn') return numeric * 360;
      if (parsed.unit === 'rad') return (numeric * 180) / Math.PI;
      if (parsed.unit === 'grad') return numeric * 0.9;
    }
    return undefined;
  }
  if (node.type !== 'function' || node.unclosed) return undefined;
  const fnName = node.value.toLowerCase();
  if (fnName === 'calc') {
    return evaluateMathExpression(node.nodes, env);
  }
  if (fnName === 'min' || fnName === 'max') {
    const args = splitTopLevelCommas(node.nodes);
    const values = args.map(seg => evaluateMathExpression(seg, env));
    if (values.length === 0 || values.some(val => val === undefined)) return undefined;
    return fnName === 'min' ? Math.min(...(values as number[])) : Math.max(...(values as number[]));
  }
  if (fnName === 'clamp') {
    const args = splitTopLevelCommas(node.nodes);
    if (args.length !== 3) return undefined;
    const minVal = evaluateMathExpression(args[0], env);
    const prefVal = evaluateMathExpression(args[1], env);
    const maxVal = evaluateMathExpression(args[2], env);
    if (minVal === undefined || prefVal === undefined || maxVal === undefined) return undefined;
    return Math.max(minVal, Math.min(prefVal, maxVal));
  }
  return undefined;
}

function evaluateMathExpression(nodes: valueParser.Node[], env: Record<string, number>): number | undefined {
  const tokens: Array<{ kind: 'num'; value: number } | { kind: 'op'; value: '+' | '-' | '*' | '/' }> = [];
  for (const node of nodes) {
    if (node.type === 'space' || node.type === 'comment') continue;
    if (node.type === 'div' && node.value === '/') {
      tokens.push({ kind: 'op', value: '/' });
      continue;
    }
    if (node.type === 'word') {
      const val = node.value;
      if (val === '+' || val === '-' || val === '*' || val === '/') {
        tokens.push({ kind: 'op', value: val });
        continue;
      }
      const num = evaluateChannelNode(node, env, '', 0);
      if (num === undefined) return undefined;
      tokens.push({ kind: 'num', value: num });
      continue;
    }
    if (node.type === 'function') {
      const fnVal = node.value === ''
        ? evaluateMathExpression(node.nodes, env)
        : evaluateChannelNode(node, env, '', 0);
      if (fnVal === undefined) return undefined;
      tokens.push({ kind: 'num', value: fnVal });
      continue;
    }
    return undefined;
  }
  if (tokens.length === 0) return undefined;

  const afterMulDiv: typeof tokens = [];
  let idx = 0;
  while (idx < tokens.length) {
    const current = tokens[idx];
    if (current.kind === 'op' && (current.value === '*' || current.value === '/') && afterMulDiv.length > 0 && idx + 1 < tokens.length) {
      const left = afterMulDiv[afterMulDiv.length - 1];
      const right = tokens[idx + 1];
      if (left.kind !== 'num' || right.kind !== 'num') return undefined;
      if (current.value === '/' && right.value === 0) return undefined;
      afterMulDiv[afterMulDiv.length - 1] = {
        kind: 'num',
        value: current.value === '*' ? left.value * right.value : left.value / right.value
      };
      idx += 2;
      continue;
    }
    afterMulDiv.push(current);
    idx += 1;
  }

  const first = afterMulDiv[0];
  if (first.kind !== 'num') return undefined;
  let result = first.value;
  for (let pos = 1; pos < afterMulDiv.length; pos += 2) {
    const op = afterMulDiv[pos];
    const rhs = afterMulDiv[pos + 1];
    if (!op || op.kind !== 'op' || !rhs || rhs.kind !== 'num') return undefined;
    result = op.value === '+' ? result + rhs.value : result - rhs.value;
  }
  return Number.isFinite(result) ? result : undefined;
}

function significantValueNodes(value: string): valueParser.Node[] {
  return valueParser(value).nodes.filter(node => node.type !== 'space' && node.type !== 'comment');
}

function splitTopLevelCommas(nodes: valueParser.Node[]): valueParser.Node[][] {
  const segments: valueParser.Node[][] = [[]];
  for (const node of nodes) {
    if (node.type === 'div' && node.value === ',') segments.push([]);
    else if (node.type !== 'space' && node.type !== 'comment') segments[segments.length - 1].push(node);
  }
  return segments;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function formatOklchCss(color: OklchColor): string {
  const round = (num: number): string => `${Math.round(num * 10000) / 10000}`;
  const alphaSuffix = color.alpha < 1 ? ` / ${round(color.alpha)}` : '';
  return `oklch(${round(color.l)} ${round(color.c)} ${round(color.h)}${alphaSuffix})`;
}

/** Alpha-composites an sRGB foreground color over an opaque sRGB background color. */
export function compositeRgb(
  foreground: [number, number, number],
  alpha: number,
  background: [number, number, number]
): [number, number, number] {
  const clamped = Math.min(1, Math.max(0, alpha));
  const mix = (fg: number, bg: number): number => Math.round(fg * clamped + bg * (1 - clamped));
  return [mix(foreground[0], background[0]), mix(foreground[1], background[1]), mix(foreground[2], background[2])];
}

/** Parses an opacity percentage (e.g. "68%") or unit interval number ("0.68") into [0, 1]. */
export function parseOpacityPercent(value: string): number | undefined {
  const trimmed = value.trim();
  const percent = /^(\d+(?:\.\d+)?)%$/.exec(trimmed);
  if (percent) {
    const ratio = Number(percent[1]) / 100;
    return ratio >= 0 && ratio <= 1 ? ratio : undefined;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ratio = Number(trimmed);
    return ratio >= 0 && ratio <= 1 ? ratio : undefined;
  }
  return undefined;
}

function channel(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

export function relativeLuminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
