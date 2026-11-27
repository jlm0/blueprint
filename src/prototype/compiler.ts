import type {
  BlueprintProjectBundle,
  CanvasProjectBundle,
  FramePreset,
  PrototypeAsset,
  PrototypeSourceGraphIssue,
  PrototypeUseDeclaration,
  ReusableDefinition,
  ReusableKind,
  ReusableParam,
  ReviewCondition,
  ScreenDefinition,
  TokenFile,
  ValidationRuleId
} from '../core/types';
import { brandMarkSourceIssues } from '../core/brand-lint';
import { stepSurfaceOklch } from '../core/color';
import { cssHasImport, isCssParamValue, rewriteCssUrls, scopeCssForShadowRoot, splitReducedMotionBlocks } from '../core/css';
import { PARAM_ATTRIBUTE_PREFIX, axisIds } from '../core/reusable-contract';
import {
  applyMarkupEdits,
  attributeRemovalStart,
  collectInvocationSlots,
  elementCloseIndex,
  firstOpenTag,
  isDefaultSlot,
  iterateUseElements,
  listMarkupTokens,
  listOpenTags,
  listPossibleOpenTags,
  listSectionTags,
  outerSvgMarkup,
  parseUseAttributes,
  quotedAttribute,
  setTagAttribute,
  slotContentAccepts,
  useTagAttributes,
  type MarkupAttribute,
  type MarkupEdit,
  type MarkupToken,
  type OpenTag,
  type SectionTag,
  type UseElement
} from '../core/markup';
import { checkVariantList, hasVariantSeparator, variantListIds, variantListMessage } from '../core/variant-list';
import { PROTOTYPE_ASSET_PATH_PREFIX } from './host-policy';
import {
  type DisplayPruningIndex,
  type ElementDescriptor,
  ancestorCacheSignature,
  buildDisplayPruningIndex,
  pruneHiddenSubtrees
} from './prune-hidden';

/**
 * Identifies the canonical source boundary to compile.
 * @see {@linkcode compilePrototypeDocument}
 */
export type PrototypeCompileTarget =
  | { kind: 'primitive'; id: string }
  | { kind: 'component'; id: string }
  | { kind: 'screen'; id: string };

/**
 * Inputs for one deterministic, browser-native prototype document.
 * @see {@linkcode compilePrototypeDocument}
 */
export interface CompilePrototypeDocumentOptions {
  /** Fully loaded sidecar contract and governed source contents. */
  bundle: BlueprintProjectBundle;
  /** Canonical primitive, component, or screen to render. */
  target: PrototypeCompileTarget;
  /** Declared target state. The first declared state is used when omitted. */
  state?: string;
  /** Declared reusable variant (primitive and component targets only); the variant default when omitted. */
  variant?: string;
  /** Declared reusable size (primitive and component targets only); the size default when omitted. */
  size?: string;
  /** Frame preset the screen renders in; exposes its safe-area insets as `--blueprint-safe-area-*`. */
  framePreset?: FramePreset;
}

/** Only the live canvas links assets, because capture, handoff, and MCP documents must stay self-contained. */
export interface CompileLinkedPrototypeDocumentOptions extends Omit<CompilePrototypeDocumentOptions, 'bundle'> {
  bundle: CanvasProjectBundle;
  assetOrigin: string;
}

export interface CompilePrototypeShadowOptions extends Omit<CompilePrototypeDocumentOptions, 'bundle'> {
  /** Loaded sidecar bundle (inline or linked assets). */
  bundle: CanvasProjectBundle;
  /** Optional `serve` server origin used to resolve linked asset URLs. */
  assetOrigin?: string;
  /** Virtual viewport width in CSS pixels used for static @media and viewport-unit scoping. */
  viewportWidth?: number;
  /** Virtual viewport height in CSS pixels used for static @media and viewport-unit scoping. */
  viewportHeight?: number;
  /** Optional shared compile session to deduplicate work across frames in one pass. */
  session?: CompileSession;
  /** Prunes subtrees provably forced to `display: none` for the target state and viewport. Defaults to true. */
  pruneHidden?: boolean;
}

export interface CompiledPrototypeShadow {
  css: string;
  tokenCss: string;
  bodyHtml: string;
  fontFaces: readonly string[];
  targetBoundaryId: string;
  state: string;
  observedUses: readonly ObservedPrototypeUse[];
  brandMarks: readonly PlacedBrandMark[];
}

/**
 * One mechanically observed reusable-boundary instantiation.
 * @see {@linkcode CompiledPrototypeDocument.observedUses}
 */
export interface ObservedPrototypeUse {
  /** Boundary containing the `<blueprint-use>` declaration. */
  sourceBoundaryId: string;
  /** Instantiated canonical boundary ID. */
  targetBoundaryId: string;
  /** Reusable boundary category. */
  kind: 'primitive' | 'component';
  /** App-owned local reusable-boundary ID. */
  id: string;
  /** Variant selected for this instance, the reusable's default when the placement names none. */
  variant: string;
  /** Size selected for this instance, the reusable's default when the placement names none. */
  size: string;
  /** Deterministic state selected for this instance. */
  state: string;
}

/**
 * One brand mark placed with `<blueprint-use kind="brand-mark">`.
 * @see {@linkcode CompiledPrototypeDocument.brandMarks}
 */
export interface PlacedBrandMark {
  /** Boundary whose source placed the mark. */
  sourceBoundaryId: string;
  /** Mark ID declared in brand.json. */
  id: string;
  /** Declared variant, when the placement picks one. */
  variant?: string;
}

/** Complete isolated document and evidence produced by {@linkcode compilePrototypeDocument}. */
export interface CompiledPrototypeDocument {
  /** Complete HTML document suitable for a sandboxed iframe `srcdoc`. */
  html: string;
  /** Canonical boundary ID rendered at the document root. */
  targetBoundaryId: string;
  /** Resolved target state. */
  state: string;
  /** Reusable boundaries encountered in deterministic document order. */
  observedUses: ObservedPrototypeUse[];
  /** Brand marks placed in deterministic document order. */
  brandMarks: PlacedBrandMark[];
}

/**
 * Optional URL-level selectors used to choose one declared screen review condition.
 * @see {@linkcode selectPrototypeReviewCondition}
 */
export interface PrototypeReviewSelectionRequest {
  /** Declared screen state to render. */
  state?: string;
  /** Declared frame preset ID or review-condition ID to render. */
  viewport?: string;
}

/**
 * Deterministic screen state and frame selected from the sidecar contract.
 * @see {@linkcode selectPrototypeReviewCondition}
 */
export interface SelectedPrototypeReviewCondition {
  /** Stable review-condition ID. */
  conditionId: string;
  /** Declared frame preset ID. */
  framePresetId: string;
  /** Declared screen state. */
  state: string;
}

interface SourceBoundary {
  kind: PrototypeCompileTarget['kind'];
  id: string;
  name: string;
  prototype: { source: string; styles: string[]; assetRefs?: string[] };
  /** Reusables the source renders, checked against what it actually renders. */
  renderedUses: PrototypeUseDeclaration[];
  states: string[];
  defaultState: string;
  /** The full definition, for primitive and component boundaries. */
  reusable?: ReusableDefinition;
}

interface CompilerContext {
  bundle: CanvasProjectBundle;
  session: CompileSession;
  allowedAssetRefs: Set<string>;
  recorders: FragmentRecord[];
  observedUses: ObservedPrototypeUse[];
  activeObservedUsesBySource: Map<string, Set<string>>;
  brandMarks: PlacedBrandMark[];
  styleRefs: string[];
  styleRefSet: Set<string>;
  pruneHidden: boolean;
  pruningIndex?: DisplayPruningIndex;
  ancestorStack: ElementDescriptor[];
}

/** State shared by the documents compiled in one call, such as one validation pass. */
export interface CompileSession {
  fragments: Map<string, CompiledFragment>;
  prunedFragments?: Map<string, CompiledFragment>;
  preparedSources: Map<string, PreparedSource>;
  reusableSheetOrder?: Map<string, number>;
  tokenSource?: TokenFile;
  tokenCss?: string;
  scopedCss?: Map<string, { css: string; fontFaces: readonly string[] }>;
  displayPruningIndices?: Map<string, DisplayPruningIndex>;
}

const MAX_SCOPED_CSS_CACHE = 256;
let globalScopedCssCache: Map<string, { css: string; fontFaces: readonly string[] }> | undefined;

function scopeCssCached(
  session: CompileSession,
  rawCss: string,
  viewportWidth: number,
  viewportHeight: number,
  extractFontFaces: boolean
): { css: string; fontFaces: readonly string[] } {
  const cacheKey = `${viewportWidth}x${viewportHeight}|${extractFontFaces ? 1 : 0}|${rawCss}`;
  const sessionHit = session.scopedCss?.get(cacheKey);
  if (sessionHit) return sessionHit;
  const globalCache = (globalScopedCssCache ??= new Map());
  const globalHit = globalCache.get(cacheKey);
  if (globalHit) {
    globalCache.delete(cacheKey);
    globalCache.set(cacheKey, globalHit);
    session.scopedCss ??= new Map();
    session.scopedCss.set(cacheKey, globalHit);
    return globalHit;
  }
  const computed = scopeCssForShadowRoot(rawCss, { viewportWidth, viewportHeight, extractFontFaces });
  globalCache.set(cacheKey, computed);
  if (globalCache.size > MAX_SCOPED_CSS_CACHE) {
    const oldest = globalCache.keys().next().value;
    if (oldest !== undefined) globalCache.delete(oldest);
  }
  session.scopedCss ??= new Map();
  session.scopedCss.set(cacheKey, computed);
  return computed;
}

/** Token overrides stay out of these layers, so that a token value wins over each sheet that sets the same property. */
const DOCUMENT_LAYER = 'blueprint-document';
const REUSABLE_LAYER = 'blueprint-reusable';
const SCREEN_LAYER = 'blueprint-screen';
/** A reduced-motion block of the base sheet must win over each reusable animation, and a sheet cannot use !important. */
const MOTION_LAYER = 'blueprint-motion';

/** Each document must check the asset values again, because documents declare different assets. */
interface PreparedSource {
  source: string;
  markup: string;
  assetValues: string[];
}

/**
 * An asset token stands in for each asset data URL until the document is complete, so the
 * expansion passes never scan or copy base64 text. The token holds the asset ref, so it does
 * not depend on compile order. U+FDD0 and U+FDD1 are noncharacters that sources must not hold.
 */
const ASSET_TOKEN_START = '\uFDD0';
const ASSET_TOKEN_END = '\uFDD1';
const ASSET_TOKEN_PATTERN = /\uFDD0([0-9a-f]+)\uFDD1/g;

/** Everything a nested compile did to its document, so a later identical compile can replay it. */
interface FragmentRecord {
  events: CompileEvent[];
  boundaryIds: Set<string>;
  assetRefs: Set<string>;
}

/** A fragment keeps its section tags, so a screen need not read its whole document again to find them. */
interface RenderedFragment {
  fragment: string;
  sections: SectionTag[];
}

interface CompiledFragment extends FragmentRecord, RenderedFragment {}

type CompileEvent =
  | { kind: 'styles'; styleRefs: string[] }
  | { kind: 'use'; use: ObservedPrototypeUse }
  | { kind: 'brand-mark'; mark: PlacedBrandMark };

interface ForwardedInvocationAttributes {
  className?: string;
  variant?: string;
  size?: string;
  href?: string;
  section?: string;
  label?: string;
  params?: Record<string, string>;
}

const SLOT_AUTHOR_ATTRIBUTE = 'data-blueprint-slot-author';

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

type CompileInput = Omit<CompilePrototypeDocumentOptions, 'bundle'> & { bundle: CanvasProjectBundle };

type AssetOutput =
  | { kind: 'tokens' }
  | { kind: 'inline' }
  | { kind: 'linked'; assetSource: string };

function prototypeContentSecurityPolicy(assetSource?: string): string {
  const assets = assetSource ? `data: ${assetSource}` : 'data:';
  return [
    "default-src 'none'",
    "script-src 'none'",
    "connect-src 'none'",
    `img-src ${assets}`,
    `font-src ${assets}`,
    "style-src 'unsafe-inline'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'"
  ].join('; ');
}

export const PROTOTYPE_CONTENT_SECURITY_POLICY = prototypeContentSecurityPolicy();

/**
 * Compiles a governed app-owned source graph into a complete no-script document.
 * With `assetOrigin`, each linked asset resolves to its review server URL and the
 * document policy admits that asset route; without it, every asset is a data URL.
 *
 * @throws {Error} When a source, state, reusable use, slot, asset, asset origin, or host policy is invalid.
 */
export function compilePrototypeDocument(
  options: CompilePrototypeDocumentOptions | CompileLinkedPrototypeDocumentOptions
): CompiledPrototypeDocument {
  const output: AssetOutput = 'assetOrigin' in options
    ? { kind: 'linked', assetSource: reviewServerAssetSource(options.assetOrigin) }
    : { kind: 'inline' };
  return compileDocument(options, createCompileSession(), output);
}

export function prototypeAssetUrl(asset: PrototypeAsset, assetOrigin: string): string {
  return 'sha256' in asset ? linkedAssetUrl(reviewServerAssetSource(assetOrigin), asset.sha256) : assetDataUrl(asset);
}

function reviewServerAssetSource(origin: string): string {
  let parsed: URL | undefined;
  try {
    parsed = new URL(origin);
  } catch {
    parsed = undefined;
  }
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== origin) {
    throw new Error(`Prototype asset origin "${origin}" must be an exact http or https origin, such as http://127.0.0.1:4173. Fix: pass an origin with no path, such as http://127.0.0.1:4173.`);
  }
  return `${origin}${PROTOTYPE_ASSET_PATH_PREFIX}`;
}

function linkedAssetUrl(assetSource: string, sha256: string): string {
  if (!SHA256_PATTERN.test(sha256)) {
    throw new Error(`Prototype asset hash "${sha256}" must be 64 lowercase hex characters. Fix: call the tool again, so that Blueprint reads the asset file and computes its hash.`);
  }
  return `${assetSource}${sha256}`;
}

function assetDataUrl(asset: { mediaType: string; base64: string }): string {
  return `data:${asset.mediaType};base64,${asset.base64}`;
}

/** Creates a shared compile cache reused across documents in one pass. */
export function createCompileSession(): CompileSession {
  return { fragments: new Map(), preparedSources: new Map() };
}

/** Compiles one screen or reusable target directly into Shadow-DOM CSS, tokens, fonts, and body markup. */
export function compilePrototypeShadow(options: CompilePrototypeShadowOptions): CompiledPrototypeShadow {
  const output: AssetOutput = options.assetOrigin !== undefined
    ? { kind: 'linked', assetSource: reviewServerAssetSource(options.assetOrigin) }
    : { kind: 'inline' };
  const session = options.session ?? createCompileSession();
  const boundaryKind = options.target.kind;
  const viewportWidth = options.viewportWidth ?? options.framePreset?.width ?? 1280;
  const viewportHeight = options.viewportHeight ?? options.framePreset?.height ?? (boundaryKind === 'screen' ? 800 : 0);
  const pruneHidden = options.pruneHidden !== false;
  const parts = compileDocumentParts(options, session, output, { pruneHidden, viewportWidth, viewportHeight });
  const scopedApp = scopeCssCached(session, parts.combinedAppCss, viewportWidth, viewportHeight, true);
  const scopedTokens = scopeCssCached(session, parts.safeTokenCss, viewportWidth, viewportHeight, false);

  return {
    css: resolveAssetTokens(parts.context, scopedApp.css, output),
    tokenCss: resolveAssetTokens(parts.context, scopedTokens.css, output),
    bodyHtml: resolveAssetTokens(parts.context, parts.body, output),
    fontFaces: scopedApp.fontFaces.map(face => resolveAssetTokens(parts.context, face, output)),
    targetBoundaryId: parts.targetBoundaryId,
    state: parts.state,
    observedUses: parts.context.observedUses,
    brandMarks: parts.context.brandMarks
  };
}

function compileDocument(options: CompileInput, session: CompileSession, output: AssetOutput): CompiledPrototypeDocument {
  return compileDocumentOutput(options, session, output).compiled;
}

function compileDocumentOutput(options: CompileInput, session: CompileSession, output: AssetOutput): { compiled: CompiledPrototypeDocument; sheets: string[]; body: string } {
  const parts = compileDocumentParts(options, session, output);
  const title = `${options.bundle.manifest.project.name} · ${parts.boundaryName}`;
  const html = [
    '<!doctype html>',
    `<html lang="en" data-blueprint-state="${escapeAttribute(parts.state)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(output.kind === 'linked' ? prototypeContentSecurityPolicy(output.assetSource) : PROTOTYPE_CONTENT_SECURITY_POLICY)}">`,
    `<title>${escapeHtml(title)}</title>`,
    `<style data-blueprint-app-styles>${parts.combinedAppCss}</style>`,
    `<style data-blueprint-token-overrides>${parts.safeTokenCss}</style>`,
    '</head>',
    `<body>${parts.body}</body>`,
    '</html>'
  ].join('');

  return {
    compiled: {
      html: resolveAssetTokens(parts.context, html, output),
      targetBoundaryId: parts.targetBoundaryId,
      state: parts.state,
      observedUses: parts.context.observedUses,
      brandMarks: parts.context.brandMarks
    },
    sheets: parts.sheets,
    body: parts.body
  };
}

function displayPruningIndexCached(
  bundle: CanvasProjectBundle,
  target: PrototypeCompileTarget,
  session: CompileSession,
  viewportWidth: number,
  viewportHeight: number
): DisplayPruningIndex {
  const key = `${target.kind}:${target.id}:${viewportWidth}x${viewportHeight}`;
  const map = (session.displayPruningIndices ??= new Map());
  let index = map.get(key);
  if (!index) {
    index = buildDisplayPruningIndex(bundle, target, viewportWidth, viewportHeight);
    map.set(key, index);
  }
  return index;
}

function compileDocumentParts(
  options: CompileInput,
  session: CompileSession,
  _output: AssetOutput,
  shadowOptions?: { readonly pruneHidden: boolean; readonly viewportWidth: number; readonly viewportHeight: number }
): {
  context: CompilerContext;
  boundaryName: string;
  targetBoundaryId: string;
  state: string;
  sheets: string[];
  combinedAppCss: string;
  safeTokenCss: string;
  body: string;
} {
  assertIsolatedHostPolicy(options.bundle);
  const boundary = resolveBoundary(options.bundle, options.target);
  const state = resolveState(boundary, options.state);
  const allowedAssetRefs = new Set(
    boundary.kind === 'screen'
      ? boundary.prototype.assetRefs ?? []
      : options.bundle.screens.screens.flatMap(screen => screen.prototype?.assetRefs ?? [])
  );
  const pruneHidden = shadowOptions?.pruneHidden === true;
  const pruningIndex = pruneHidden && shadowOptions
    ? displayPruningIndexCached(options.bundle, options.target, session, shadowOptions.viewportWidth, shadowOptions.viewportHeight)
    : undefined;
  const ancestorStack: ElementDescriptor[] = pruneHidden
    ? [
        {
          tag: 'html',
          classes: new Set(['bp-shadow-root']),
          attributes: new Map([['lang', 'en'], ['data-blueprint-state', state]]),
          anyCharacterRef: false
        },
        {
          tag: 'body',
          classes: new Set(['bp-shadow-body']),
          attributes: new Map(),
          anyCharacterRef: false
        }
      ]
    : [];
  const context: CompilerContext = {
    bundle: options.bundle,
    session,
    allowedAssetRefs,
    recorders: [],
    observedUses: [],
    activeObservedUsesBySource: new Map(),
    brandMarks: [],
    styleRefs: [],
    styleRefSet: new Set(),
    pruneHidden,
    pruningIndex,
    ancestorStack
  };
  const topLevelAxes = resolveTopLevelAxes(boundary, options.variant, options.size);
  const { fragment } = compileBoundaryFragment(context, boundary, state, '', [], topLevelAxes);
  const reusableSheetOrder = session.reusableSheetOrder ??= readReusableSheetOrder(options.bundle);
  const reusableStyleRefs = context.styleRefs.filter(styleRef => reusableSheetOrder.has(styleRef))
    .sort((left, right) => (reusableSheetOrder.get(left) ?? 0) - (reusableSheetOrder.get(right) ?? 0));
  const screenStyleRefs = context.styleRefs.filter(styleRef => !reusableSheetOrder.has(styleRef));
  const baseSheet = options.bundle.manifest.baseSheet ? splitReducedMotionBlocks(loadAndRewriteStyle(context, options.bundle.manifest.baseSheet)) : undefined;
  const documentSheets = baseSheet ? [`@layer ${DOCUMENT_LAYER}{\n${baseSheet.rest}\n}`] : [];
  const boundarySheets = [
    ...reusableStyleRefs.map(styleRef => `@layer ${REUSABLE_LAYER}{\n${loadAndRewriteStyle(context, styleRef)}\n}`),
    ...screenStyleRefs.map(styleRef => `@layer ${SCREEN_LAYER}{\n${loadAndRewriteStyle(context, styleRef)}\n}`)
  ];
  const motionSheets = baseSheet?.motion ? [`@layer ${MOTION_LAYER}{\n${baseSheet.motion}\n}`] : [];
  const canvasCss = baseSheet ? specimenCanvasCss(options.bundle, boundary, topLevelAxes.variant, false) : '';
  const canvasSheets = canvasCss ? [`@layer ${DOCUMENT_LAYER}{${canvasCss}}`] : [];
  const sheets = [...documentSheets, ...boundarySheets, ...motionSheets];
  const appCss = [...documentSheets, ...canvasSheets, ...boundarySheets, ...motionSheets].join('\n\n');
  const documentCss = baseSheet
    ? `${safeStyleText(concentricRadiusCss())}\n${safeStyleText(safeAreaCss(options.framePreset))}`
    : `${safeStyleText(baseDocumentCss())}\n${safeStyleText(concentricRadiusCss())}\n${safeStyleText(safeAreaCss(options.framePreset))}\n${safeStyleText(specimenCanvasCss(options.bundle, boundary, topLevelAxes.variant, true))}`;
  const tokenCss = session.tokenSource === options.bundle.tokens && session.tokenCss !== undefined
    ? session.tokenCss
    : (session.tokenSource = options.bundle.tokens, session.tokenCss = createTokenCss(options.bundle));
  const targetBoundaryId = boundaryId(options.bundle, boundary);
  const combinedAppCss = `@layer ${DOCUMENT_LAYER},${REUSABLE_LAYER},${SCREEN_LAYER};@layer ${DOCUMENT_LAYER}{${documentCss}}\n${safeStyleText(appCss)}`;

  return {
    context,
    boundaryName: boundary.name,
    targetBoundaryId,
    state,
    sheets,
    combinedAppCss,
    safeTokenCss: safeStyleText(tokenCss),
    body: fragment
  };
}

class CompilerRuleError extends Error {
  constructor(message: string, readonly ruleId: ValidationRuleId) {
    super(message);
  }
}

/**
 * Compiles every declared canonical boundary/state without a browser so validation,
 * readiness, the canvas, and MCP share one governed-source contract.
 */
export function inspectPrototypeSourceGraph(bundle: CanvasProjectBundle): PrototypeSourceGraphIssue[] {
  const targets = listPrototypeCompileTargets(bundle);
  const issues: PrototypeSourceGraphIssue[] = [];
  const session = createCompileSession();
  for (const candidate of targets) {
    try {
      compileDocument({ bundle, target: candidate.target, state: candidate.state }, session, { kind: 'tokens' });
    } catch (error) {
      const localBoundaryId = `${bundle.manifest.project.id}/${candidate.target.kind}/${candidate.target.id}`;
      const message = error instanceof Error ? error.message : String(error);
      issues.push({
        boundaryId: localBoundaryId,
        state: candidate.state,
        ruleId: error instanceof CompilerRuleError ? error.ruleId : 'prototype-source-graph',
        message: message.includes('Fix:') ? message : `${message}. Fix: correct each shape error that validate reports, then validate again.`
      });
    }
  }
  return issues;
}

/**
 * Compiles documents that share fragment work and keep their asset tokens. The output of a
 * target does not depend on compile order, so equal output means equal rendered source.
 */
export function createPrototypeOutputCompiler(bundle: CanvasProjectBundle): (target: PrototypeCompileTarget, state?: string) => string {
  const compile = createPrototypeDocumentCompiler(bundle);
  return (target, state) => compile({ target, state }).html;
}

/** A caller can compare the parts that can paint, because the whole document also holds what cannot. */
export interface PrototypeDocumentOutput {
  html: string;
  state: string;
  sheets: string[];
  body: string;
  /** A token holds the asset ref and not the bytes, so a caller must compare the bytes of each asset in this list. */
  assetRefs: string[];
}

/** Each snapshot needs its own compiler, because the fragment cache does not check the snapshot. */
export function createPrototypeDocumentCompiler(bundle: CanvasProjectBundle): (options: Omit<CompilePrototypeDocumentOptions, 'bundle'>) => PrototypeDocumentOutput {
  const session = createCompileSession();
  return options => {
    const { compiled, sheets, body } = compileDocumentOutput({ ...options, bundle }, session, { kind: 'tokens' });
    const assetRefs = new Set(Array.from(compiled.html.matchAll(ASSET_TOKEN_PATTERN), match => textFromHex(match[1])));
    return { html: compiled.html, state: compiled.state, sheets, body, assetRefs: [...assetRefs] };
  };
}

/** Every declared canonical boundary and state that a sidecar can compile. */
export function listPrototypeCompileTargets(bundle: CanvasProjectBundle): Array<{ target: PrototypeCompileTarget; state: string }> {
  const targets: Array<{ target: PrototypeCompileTarget; state: string }> = [];
  for (const primitive of bundle.primitives.primitives) {
    if (primitive.prototype) {
      for (const state of axisIds(primitive.states)) {
        targets.push({ target: { kind: 'primitive', id: primitive.id }, state });
      }
    }
  }
  for (const component of bundle.components.components) {
    for (const state of axisIds(component.states)) {
      targets.push({ target: { kind: 'component', id: component.id }, state });
    }
  }
  for (const screen of bundle.screens.screens) {
    if (screen.prototype) {
      const reviewStates = new Set(screen.prototype.reviewConditions.map(condition => condition.state));
      for (const state of new Set([...screen.prototype.states, ...reviewStates])) {
        targets.push({ target: { kind: 'screen', id: screen.id }, state });
      }
    }
  }
  return targets;
}

/**
 * Resolves URL-level state and viewport intent to one declared screen condition.
 *
 * @throws {Error} When the requested combination is not declared by the screen.
 */
export function selectPrototypeReviewCondition(
  screen: ScreenDefinition,
  request: PrototypeReviewSelectionRequest = {}
): SelectedPrototypeReviewCondition {
  if (!screen.prototype) {
    throw new Error(`Screen "${screen.id}" has no browser-native prototype review conditions. Fix: add prototype.reviewConditions to screen "${screen.id}" in screens.json.`);
  }
  const conditions = screen.prototype.reviewConditions;
  const requestedById = request.viewport
    ? conditions.find(condition => condition.id === request.viewport)
    : undefined;
  let selected: ReviewCondition | undefined;

  if (requestedById) {
    if (request.state && requestedById.state !== request.state) {
      throw new Error(
        `Screen "${screen.id}" review condition "${requestedById.id}" uses state "${requestedById.state}", not "${request.state}". Fix: pass state "${requestedById.state}" with this viewport, or pass another viewport.`
      );
    }
    selected = requestedById;
  } else if (request.state || request.viewport) {
    selected = conditions.find(condition =>
      (!request.state || condition.state === request.state) &&
      (!request.viewport || condition.framePresetId === request.viewport)
    );
  } else {
    const defaultState = screen.prototype.states[0];
    selected = conditions.find(condition => condition.framePresetId === screen.framePresetId && condition.state === defaultState)
      ?? conditions.find(condition => condition.framePresetId === screen.framePresetId)
      ?? conditions[0];
  }

  if (!selected) {
    const selection = [request.state ? `state="${request.state}"` : '', request.viewport ? `viewport="${request.viewport}"` : '']
      .filter(Boolean)
      .join(', ');
    throw new Error(`Screen "${screen.id}" does not declare a review condition for ${selection || 'its default frame'}. Fix: ${conditions.length > 0 ? `pass a state and viewport from this list: ${conditions.map(condition => `${condition.state} at ${condition.framePresetId}`).join(', ')}. Or add` : 'add'} the pair to prototype.reviewConditions of this screen.`);
  }
  return {
    conditionId: selected.id,
    framePresetId: selected.framePresetId,
    state: selected.state
  };
}

function resolveTopLevelAxes(boundary: SourceBoundary, variant: string | undefined, size: string | undefined): ForwardedInvocationAttributes {
  if (!boundary.reusable) {
    if (variant || size) {
      throw new Error(`${boundary.kind} "${boundary.id}" cannot receive a ${variant ? 'variant' : 'size'}; only primitives and components have them. Fix: remove variant and size from this call.`);
    }
    return {};
  }
  const declaredVariant = declaredAxisValue(boundary, 'variant', variant);
  const declaredSize = declaredAxisValue(boundary, 'size', size);
  return { ...(declaredVariant ? { variant: declaredVariant } : {}), ...(declaredSize ? { size: declaredSize } : {}) };
}

function declaredAxisValue(boundary: SourceBoundary, axis: 'variant' | 'size', value: string | undefined): string | undefined {
  if (value === undefined || !boundary.reusable) return value;
  const declared = axisIds(axis === 'variant' ? boundary.reusable.variants : boundary.reusable.sizes);
  if (axis === 'variant' && /\s/.test(value.trim())) {
    throw new CompilerRuleError(`${boundary.kind} "${boundary.id}" renders one variant in a specimen and a capture, and "${value}" is a list. Fix: pass one of ${declared.map(id => `"${id}"`).join(', ')}, and capture each variant in its own call.`, 'variant-list');
  }
  const match = declaredCopy(declared, value);
  if (match === undefined) {
    throw new Error(`${boundary.kind} "${boundary.id}" does not declare ${axis} "${value}"; ${declared.length > 0 ? `it declares ${declared.map(id => `"${id}"`).join(', ')}. Fix: pass one of those ids, or add` : 'it declares none. Fix: add'} "${value}" to ${axis}s.values of ${boundary.kind} "${boundary.id}".`);
  }
  return match;
}

function declaredVariantList(boundary: SourceBoundary, value: string | undefined): string | undefined {
  if (value === undefined || !boundary.reusable || !hasVariantSeparator(value)) return declaredAxisValue(boundary, 'variant', value);
  const declared = axisIds(boundary.reusable.variants);
  const issue = checkVariantList(value, declared);
  if (issue) {
    throw new CompilerRuleError(variantListMessage(issue, value, declared, { placed: `${boundary.kind} "${boundary.id}"`, written: list => `variant="${list}"` }), 'variant-list');
  }
  return variantListIds(value).map(id => declaredCopy(declared, id)).join(' ');
}

/**
 * Returns the contract's own copy of a value. A value parsed from markup is a
 * slice that keeps its whole source fragment in memory for as long as it lives.
 */
function declaredCopy(declared: readonly string[], value: string): string | undefined {
  return declared.find(candidate => candidate === value);
}

/** Every reusable root carries all three axes, so its CSS can select on each one. */
function resolveReusableAxes(boundary: SourceBoundary, state: string, attributes: ForwardedInvocationAttributes): ForwardedInvocationAttributes {
  const reusable = boundary.reusable;
  if (!reusable) return attributes;
  const variant = attributes.variant ?? reusable.variants.default;
  const size = attributes.size ?? reusable.sizes.default;
  const variants = typeof variant === 'string' ? variant.split(' ') : [];
  for (const combination of reusable.unsupported ?? []) {
    const matches = combination.axis === 'variant' ? variants.includes(combination.value) : combination.value === size;
    if (matches && combination.state === state) {
      throw new Error(`${boundary.kind} "${boundary.id}" does not support ${combination.axis} "${combination.value}" in state "${state}": ${combination.reason} Fix: pass another ${combination.axis} or state, or remove this pair from unsupported on ${boundary.kind} "${boundary.id}".`);
    }
  }
  return { ...attributes, variant, size };
}

/**
 * Reuses a nested compile with the same inputs from earlier in the session and
 * replays its effects in order. A document root is never reused.
 */
function compileBoundaryFragment(
  context: CompilerContext,
  boundary: SourceBoundary,
  state: string,
  invocationChildren: string,
  stack: string[],
  invocationAttributes: ForwardedInvocationAttributes
): RenderedFragment {
  if (stack.length === 0) {
    return compileFragmentSource(context, boundary, state, invocationChildren, stack, invocationAttributes);
  }
  const cache = context.pruneHidden
    ? (context.session.prunedFragments ??= new Map())
    : context.session.fragments;
  const ancestorSig = context.pruneHidden && context.pruningIndex
    ? ancestorCacheSignature(context.ancestorStack, context.pruningIndex)
    : '';
  const key = JSON.stringify([boundary.kind, boundary.id, state, invocationAttributes, invocationChildren, ancestorSig]);
  const cached = cache.get(key);
  if (cached && canReuseFragment(context, cached, stack)) {
    for (const outer of context.recorders) {
      for (const id of cached.boundaryIds) outer.boundaryIds.add(id);
      for (const ref of cached.assetRefs) outer.assetRefs.add(ref);
    }
    for (const event of cached.events) {
      emit(context, event);
    }
    return cached;
  }
  const record: FragmentRecord = { events: [], boundaryIds: new Set(), assetRefs: new Set() };
  context.recorders.push(record);
  let rendered: RenderedFragment;
  try {
    rendered = compileFragmentSource(context, boundary, state, invocationChildren, stack, invocationAttributes);
  } finally {
    context.recorders.pop();
  }
  cache.set(key, { ...record, ...rendered });
  return rendered;
}

/** A reused fragment must still fail where a fresh compile would: on a cycle through the stack or an asset this document does not declare. */
function canReuseFragment(context: CompilerContext, cached: CompiledFragment, stack: string[]): boolean {
  return !stack.some(id => cached.boundaryIds.has(id)) && [...cached.assetRefs].every(ref => context.allowedAssetRefs.has(ref));
}

function emit(context: CompilerContext, event: CompileEvent): void {
  if (event.kind === 'styles') {
    addStyleRefs(context, event.styleRefs);
  } else if (event.kind === 'use') {
    recordObservedUse(context, { ...event.use });
  } else {
    context.brandMarks.push({ ...event.mark });
  }
  for (const record of context.recorders) {
    record.events.push(event);
  }
}

function compileFragmentSource(
  context: CompilerContext,
  boundary: SourceBoundary,
  state: string,
  invocationChildren: string,
  stack: string[],
  invocationAttributes: ForwardedInvocationAttributes
): RenderedFragment {
  const currentBoundaryId = boundaryId(context.bundle, boundary);
  for (const record of context.recorders) {
    record.boundaryIds.add(currentBoundaryId);
  }
  if (stack.includes(currentBoundaryId)) {
    throw new Error(`Prototype composition cycle detected: ${[...stack, currentBoundaryId].join(' -> ')}. Fix: remove one <blueprint-use> in this chain, so that no boundary renders itself.`);
  }

  const ownObservedUseKeys = new Set<string>();
  context.activeObservedUsesBySource.set(currentBoundaryId, ownObservedUseKeys);
  try {
    emit(context, { kind: 'styles', styleRefs: boundary.prototype.styles });
    const axes = resolveReusableAxes(boundary, state, invocationAttributes);
    let fragment = resolveForwardedAxes(context.bundle, prepareSource(context, boundary, currentBoundaryId), boundary, { size: axes.size, state });
    const appliedSlots = applySlots(fragment, invocationChildren, boundary, currentBoundaryId);
    fragment = selectFragmentState(appliedSlots.fragment, state);
    fragment = applyInvocationAttributes(fragment, axes, boundary);
    fragment = applyParams(context.bundle, fragment, boundary, invocationAttributes.params);

    let ancestorByUseIndex: ReadonlyArray<readonly ElementDescriptor[]> | undefined;
    if (context.pruneHidden && context.pruningIndex) {
      const pruned = pruneHiddenSubtrees(fragment, context.pruningIndex, context.ancestorStack);
      fragment = pruned.fragment;
      ancestorByUseIndex = pruned.ancestorByUseIndex;
    }

    const nextStack = [...stack, currentBoundaryId];
    const ownSections = listSectionTags(fragment);
    const expansions: MarkupEdit[] = [];
    const nestedSections: SectionTag[][] = [];
    let useIndex = 0;
    for (const use of iterateUseElements(fragment)) {
      const prevAncestors = context.ancestorStack;
      if (ancestorByUseIndex?.[useIndex]) {
        context.ancestorStack = ancestorByUseIndex[useIndex] as ElementDescriptor[];
      }
      let rendered: RenderedFragment;
      try {
        rendered = expandUse(context, boundary, currentBoundaryId, use, nextStack);
      } finally {
        context.ancestorStack = prevAncestors;
      }
      useIndex += 1;
      expansions.push({ start: use.start, end: use.end, text: rendered.fragment });
      nestedSections.push(rendered.sections);
    }
    const sections = composeSections(ownSections, expansions, nestedSections);
    fragment = applyMarkupEdits(fragment, expansions);

    if (!context.pruneHidden) {
      const replacedSlotUseKeys = collectReplacedSlotUseKeys(context.bundle, boundary, appliedSlots.replacedDefaults);
      assertRenderedUses(boundary, ownObservedUseKeys, replacedSlotUseKeys);
    }
    const rendered = boundary.kind === 'screen'
      ? { fragment: applySectionMetadata(context.bundle, boundary, fragment, sections), sections: [] }
      : { fragment, sections };
    return applyBoundaryMetadata(rendered, boundary, currentBoundaryId, state);
  } finally {
    context.activeObservedUsesBySource.delete(currentBoundaryId);
  }
}

/** The passes that read only the source itself run once in a session, because each document repeats them on the same text. */
function prepareSource(context: CompilerContext, boundary: SourceBoundary, currentBoundaryId: string): string {
  const sourceRef = boundary.prototype.source;
  const author = `${boundary.kind}:${boundary.id}`;
  const prepared = context.session.preparedSources.get(author);
  if (prepared && prepared.source === context.bundle.prototypeSourceContents[sourceRef]) {
    for (const value of prepared.assetValues) {
      assetToken(context, sourceRef, value);
    }
    return prepared.markup;
  }
  const source = requireSource(context.bundle, sourceRef, `${currentBoundaryId} prototype source`);
  assertNoExecutableMarkup(source, sourceRef);
  assertAssetAttributesDeclared(source, sourceRef);
  if (source.includes(SLOT_AUTHOR_ATTRIBUTE)) {
    throw new Error(`Prototype source "${sourceRef}" cannot contain the reserved "${SLOT_AUTHOR_ATTRIBUTE}" attribute. Fix: remove ${SLOT_AUTHOR_ATTRIBUTE} from this source, because the compiler writes it.`);
  }
  const assetValues: string[] = [];
  let markup = rewriteHtmlAssetRefs(context, source, sourceRef, assetValues);
  markup = rewriteNavigationAttributes(markup, sourceRef);
  markup = markSlotAuthor(markup, author);
  context.session.preparedSources.set(author, { source, markup, assetValues });
  return markup;
}

const FORWARDED_AXES = [
  { name: 'size', key: 'sizes' },
  { name: 'state', key: 'states' }
] as const;

type ForwardedAxis = typeof FORWARDED_AXES[number];

function forwardedAxis(attribute: MarkupAttribute): ForwardedAxis | undefined {
  return attribute.quote ? FORWARDED_AXES.find(axis => attribute.name === axis.name && attribute.value === `@${axis.name}`) : undefined;
}

/** This runs before the slot content of the placer moves in, so that `@size` and `@state` read the axes of the source that wrote them. */
function resolveForwardedAxes(bundle: CanvasProjectBundle, markup: string, boundary: SourceBoundary, values: Record<ForwardedAxis['name'], string | undefined>): string {
  if (!markup.includes('@size') && !markup.includes('@state')) return markup;
  const edits: MarkupEdit[] = [];
  for (const tag of listOpenTags(markup)) {
    if (tag.name !== 'blueprint-use') continue;
    for (const attribute of tag.attributes) {
      const axis = forwardedAxis(attribute);
      if (!axis) continue;
      const value = values[axis.name];
      if (!boundary.reusable || value === undefined) {
        throw new CompilerRuleError(screenForwardingMessage(bundle, boundary, tag, axis), 'axis-forwarding');
      }
      edits.push({ start: attribute.valueStart, end: attribute.valueEnd, text: value });
    }
  }
  return applyMarkupEdits(markup, edits);
}

function screenForwardingMessage(bundle: CanvasProjectBundle, boundary: SourceBoundary, tag: OpenTag, axis: ForwardedAxis): string {
  const kind = quotedAttribute(tag, 'kind')?.value;
  const ref = quotedAttribute(tag, 'ref')?.value;
  const target = (kind === 'primitive' ? bundle.primitives.primitives : kind === 'component' ? bundle.components.components : []).find(candidate => candidate.id === ref);
  const placed = target ? `${kind} "${ref}"` : 'a reusable';
  const declared = target ? axisIds(target[axis.key]) : [];
  const values = declared.length > 0 ? `: ${declared.map(id => `"${id}"`).join(', ')}` : '';
  return `${boundary.kind} "${boundary.id}" places ${placed} with ${axis.name}="@${axis.name}", and only a primitive or a component can forward its ${axis.name}. Fix: set ${axis.name} on this <blueprint-use> in ${boundary.prototype.source} to a ${axis.name} that ${placed} declares${values}.`;
}

/** A tag inside a use moved into the fragment of that use, so only that fragment reports it. */
function composeSections(own: SectionTag[], expansions: MarkupEdit[], nested: SectionTag[][]): SectionTag[] {
  const sections: SectionTag[] = [];
  let shift = 0;
  let ownIndex = 0;
  const pushShifted = (tag: SectionTag, by: number): void => {
    sections.push({ start: tag.start + by, end: tag.end + by, id: tag.id });
  };
  expansions.forEach((expansion, index) => {
    for (; ownIndex < own.length && own[ownIndex].start < expansion.end; ownIndex += 1) {
      if (own[ownIndex].start < expansion.start) {
        pushShifted(own[ownIndex], shift);
      }
    }
    for (const tag of nested[index]) {
      pushShifted(tag, expansion.start + shift);
    }
    shift += expansion.text.length - (expansion.end - expansion.start);
  });
  for (; ownIndex < own.length; ownIndex += 1) {
    pushShifted(own[ownIndex], shift);
  }
  return sections;
}

function expandUse(
  context: CompilerContext,
  boundary: SourceBoundary,
  currentBoundaryId: string,
  use: UseElement,
  nextStack: string[]
): RenderedFragment {
  const useAttributes = parseUseAttributes(use.attributes, currentBoundaryId);
  const slotAuthor = useAttributes.get(SLOT_AUTHOR_ATTRIBUTE);
  useAttributes.delete(SLOT_AUTHOR_ATTRIBUTE);
  const kind = requiredParsedUseAttribute(useAttributes, 'kind', currentBoundaryId);
  if (kind === 'brand-mark') {
    const placedBy = slotAuthor ? `${context.bundle.manifest.project.id}/${slotAuthor.replace(':', '/')}` : currentBoundaryId;
    const fragment = renderBrandMark(context, useAttributes, use.children, placedBy);
    return { fragment, sections: listSectionTags(fragment) };
  }
  if (kind !== 'primitive' && kind !== 'component') {
    throw new Error(`${currentBoundaryId} uses unsupported reusable boundary kind "${kind}". Fix: set kind on this <blueprint-use> to "primitive", "component", or "brand-mark".`);
  }
  const id = requiredParsedUseAttribute(useAttributes, 'ref', currentBoundaryId);
  const owner = creditedBoundary(context.bundle, boundary, slotAuthor, { kind, id });
  const target = resolveBoundary(context.bundle, { kind, id });
  const targetState = resolveState(target, useAttributes.get('state'));
  const forwardedAttributes = resolveForwardedInvocationAttributes(useAttributes, target);
  const axes = resolveReusableAxes(target, targetState, forwardedAttributes);
  emit(context, {
    kind: 'use',
    use: {
      sourceBoundaryId: boundaryId(context.bundle, owner),
      targetBoundaryId: boundaryId(context.bundle, target),
      kind,
      id: target.id,
      variant: axes.variant ?? 'default',
      size: axes.size ?? 'default',
      state: targetState
    }
  });
  return compileBoundaryFragment(context, target, targetState, use.children, nextStack, forwardedAttributes);
}

function recordObservedUse(context: CompilerContext, use: ObservedPrototypeUse): void {
  context.observedUses.push(use);
  context.activeObservedUsesBySource.get(use.sourceBoundaryId)?.add(useKey(use));
}

function useKey(use: PrototypeUseDeclaration): string {
  return `${use.kind}:${use.id}`;
}

/**
 * Tags every `<blueprint-use>` nested inside another use with the boundary whose
 * source wrote it, so slot content keeps its author after it moves into a container.
 */
function markSlotAuthor(markup: string, author: string): string {
  const edits: MarkupEdit[] = [];
  const authorAttribute = ` ${SLOT_AUTHOR_ATTRIBUTE}="${escapeAttribute(author)}"`;
  for (const use of iterateUseElements(markup)) {
    if (!use.hasNestedUse) continue;
    const tokens = listMarkupTokens(markup);
    const open = tokens[use.openIndex] as OpenTag;
    edits.push({ start: open.start, end: open.end, text: `<blueprint-use${use.attributes}>` });
    for (let index = use.openIndex + 1; index < use.closeIndex; index += 1) {
      const token = tokens[index];
      if (token.kind === 'open' && token.name === 'blueprint-use') {
        const closing = token.selfClosing ? '</blueprint-use>' : '';
        edits.push({ start: token.start, end: token.end, text: `<blueprint-use${authorAttribute}${useTagAttributes(markup, token)}>${closing}` });
      } else if (token.kind === 'close' && token.name === 'blueprint-use') {
        edits.push({ start: token.start, end: token.end, text: '</blueprint-use>' });
      }
    }
    const close = tokens[use.closeIndex];
    edits.push({ start: close.start, end: close.end, text: '</blueprint-use>' });
  }
  return applyMarkupEdits(markup, edits);
}

/**
 * A container that declares a slotted reusable always renders it, so it keeps the
 * credit; otherwise the reusable belongs to the boundary that wrote the slot content.
 */
function creditedBoundary(
  bundle: CanvasProjectBundle,
  container: SourceBoundary,
  slotAuthor: string | undefined,
  use: PrototypeUseDeclaration
): SourceBoundary {
  if (!slotAuthor || declaresUse(container, use)) {
    assertDeclaredUse(container, use);
    return container;
  }
  const separator = slotAuthor.indexOf(':');
  const author = resolveBoundary(bundle, {
    kind: slotAuthor.slice(0, separator) as PrototypeCompileTarget['kind'],
    id: slotAuthor.slice(separator + 1)
  });
  if (!declaresUse(author, use)) {
    throw new Error(
      `${author.kind} "${author.id}" renders undeclared ${use.kind} "${use.id}" inside ${container.kind} "${container.id}". ` +
      `Declare it on ${author.kind} "${author.id}", or on ${container.kind} "${container.id}" if every instance contains it. Fix: ${declareUseFix(author, use)}`
    );
  }
  return author;
}

function applySectionMetadata(bundle: CanvasProjectBundle, boundary: SourceBoundary, fragment: string, sections: SectionTag[]): string {
  const sectionIds = new Set(bundle.screens.screens.find(screen => screen.id === boundary.id)?.sections.map(section => section.id) ?? []);
  const marked = new Set<string>();
  const edits: MarkupEdit[] = [];
  for (const { start, end, id: sectionId } of sections) {
    if (!sectionIds.has(sectionId)) {
      throw new Error(`screen "${boundary.id}" marks undeclared section "${sectionId}". Fix: add section "${sectionId}" to screen "${boundary.id}" in screens.json, or remove this data-blueprint-section marker from its source.`);
    }
    if (marked.has(sectionId)) {
      throw new Error(`screen "${boundary.id}" marks section "${sectionId}" more than once. Fix: keep one data-blueprint-section="${sectionId}" marker in the source of screen "${boundary.id}".`);
    }
    marked.add(sectionId);
    const sectionBoundaryId = `${bundle.manifest.project.id}/section/${boundary.id}/${sectionId}`;
    edits.push({ start, end, text: setRootAttribute(fragment.slice(start, end), 'data-blueprint-section-boundary-id', sectionBoundaryId) });
  }
  return applyMarkupEdits(fragment, edits);
}

function resolveBoundary(bundle: CanvasProjectBundle, target: PrototypeCompileTarget): SourceBoundary {
  if (target.kind === 'primitive') {
    const primitive = bundle.primitives.primitives.find(candidate => candidate.id === target.id);
    if (!primitive) {
      throw new Error(`Unknown prototype primitive "${target.id}". Fix: add "${target.id}" to primitives.json, or use the id of a primitive that it declares.`);
    }
    if (!primitive.prototype) {
      throw new Error(`Primitive "${target.id}" has no canonical prototype source. Fix: add prototype with source and styles to primitive "${target.id}" in primitives.json.`);
    }
    return primitiveBoundary(primitive);
  }
  if (target.kind === 'component') {
    const component = bundle.components.components.find(candidate => candidate.id === target.id);
    if (!component) {
      throw new Error(`Unknown prototype component "${target.id}". Fix: add "${target.id}" to components.json, or use the id of a component that it declares.`);
    }
    return componentBoundary(component);
  }
  const screen = bundle.screens.screens.find(candidate => candidate.id === target.id);
  if (!screen) {
    throw new Error(`Unknown prototype screen "${target.id}". Fix: add "${target.id}" to screens.json, or use the id of a screen that it declares.`);
  }
  if (!screen.prototype) {
    throw new Error(`Screen "${target.id}" has no browser-native prototype source. Fix: add prototype with source, styles, states, assetRefs, and reviewConditions to screen "${target.id}" in screens.json.`);
  }
  return screenBoundary(screen);
}

function primitiveBoundary(primitive: ReusableDefinition): SourceBoundary {
  if (!primitive.prototype) {
    throw new Error(`Primitive "${primitive.id}" is missing its canonical prototype source. Fix: add prototype with source and styles to primitive "${primitive.id}" in primitives.json.`);
  }
  return reusableBoundary('primitive', primitive);
}

function componentBoundary(component: ReusableDefinition): SourceBoundary {
  return reusableBoundary('component', component);
}

function reusableBoundary(kind: ReusableKind, reusable: ReusableDefinition): SourceBoundary {
  return {
    kind,
    id: reusable.id,
    name: reusable.name,
    prototype: reusable.prototype,
    renderedUses: (reusable.uses ?? []).map(use => ({ kind: use.kind, id: use.id })),
    states: axisIds(reusable.states),
    defaultState: reusable.states?.default,
    reusable
  };
}

function screenBoundary(screen: ScreenDefinition): SourceBoundary {
  if (!screen.prototype) {
    throw new Error(`Screen "${screen.id}" is missing its browser-native prototype source. Fix: add prototype with source, styles, states, assetRefs, and reviewConditions to screen "${screen.id}" in screens.json.`);
  }
  const uses = screen.sections.flatMap(section => section.uses);
  return {
    kind: 'screen',
    id: screen.id,
    name: screen.name,
    prototype: screen.prototype,
    renderedUses: screen.prototype.renderedUses ?? uses.flatMap(use => (
      use.kind === 'primitive' || use.kind === 'component' ? [{ kind: use.kind, id: use.id }] : []
    )),
    states: screen.prototype.states,
    defaultState: screen.prototype.states[0]
  };
}

function statesField(boundary: SourceBoundary): string {
  return boundary.reusable ? 'states.values' : 'prototype.states';
}

function resolveState(boundary: SourceBoundary, requestedState: string | undefined): string {
  const state = requestedState ?? boundary.defaultState;
  if (!state) {
    throw new Error(`${boundary.kind} "${boundary.id}" has no declared prototype state. Fix: add a state to ${statesField(boundary)} of ${boundary.kind} "${boundary.id}".`);
  }
  const declared = declaredCopy(boundary.states, state);
  if (declared === undefined) {
    throw new Error(`${boundary.kind} "${boundary.id}" does not declare prototype state "${state}". Fix: ${boundary.states.length > 0 ? `pass one of these states: ${boundary.states.join(', ')}. Or add` : 'add'} "${state}" to ${statesField(boundary)} of ${boundary.kind} "${boundary.id}".`);
  }
  return declared;
}

function assertIsolatedHostPolicy(bundle: CanvasProjectBundle): void {
  const policy = bundle.manifest.prototypeHost;
  if (!policy || policy.network !== 'deny' || policy.scripts !== 'none') {
    throw new Error('Canonical prototype compilation requires prototypeHost.network="deny" and prototypeHost.scripts="none". Fix: set prototypeHost.network to "deny" and prototypeHost.scripts to "none" in manifest.json.');
  }
}

/** A placer wins each tie over what it places only when its sheet comes later in every document, so this order comes from the declared uses of the whole sidecar. */
function readReusableSheetOrder(bundle: CanvasProjectBundle): Map<string, number> {
  const reusables = new Map<string, ReusableDefinition>([
    ...bundle.primitives.primitives.map(primitive => [`primitive:${primitive.id}`, primitive] as const),
    ...bundle.components.components.map(component => [`component:${component.id}`, component] as const)
  ]);
  const ranks = new Map<string, number>();
  const ranked = [...reusables.keys()].map((key, position) => ({ key, position, rank: reusableRank(key, reusables, ranks, new Set()) }));
  ranked.sort((left, right) => left.rank - right.rank || left.position - right.position);
  const order = new Map<string, number>();
  for (const { key } of ranked) {
    for (const styleRef of reusables.get(key)?.prototype?.styles ?? []) {
      if (!order.has(styleRef)) order.set(styleRef, order.size);
    }
  }
  return order;
}

function reusableRank(key: string, reusables: ReadonlyMap<string, ReusableDefinition>, ranks: Map<string, number>, path: Set<string>): number {
  const known = ranks.get(key);
  if (known !== undefined) return known;
  const reusable = reusables.get(key);
  if (!reusable || path.has(key)) return 0;
  path.add(key);
  const rank = Math.max(-1, ...(reusable.uses ?? []).map(use => reusableRank(`${use.kind}:${use.id}`, reusables, ranks, path))) + 1;
  path.delete(key);
  ranks.set(key, rank);
  return rank;
}

function addStyleRefs(context: CompilerContext, styleRefs: string[]): void {
  for (const styleRef of styleRefs) {
    if (!context.styleRefSet.has(styleRef)) {
      context.styleRefSet.add(styleRef);
      context.styleRefs.push(styleRef);
    }
  }
}

function loadAndRewriteStyle(context: CompilerContext, styleRef: string): string {
  const css = requireSource(context.bundle, styleRef, `prototype stylesheet ${styleRef}`);
  if (cssHasImport(css)) {
    throw new Error(`Prototype stylesheet "${styleRef}" cannot import external or undeclared stylesheets. Fix: remove each @import from this stylesheet, and add each imported file to prototype.styles.`);
  }
  return rewriteCssUrls(css, value => `url("${assetToken(context, styleRef, value)}")`);
}

function rewriteHtmlAssetRefs(context: CompilerContext, html: string, sourceRef: string, assetValues: string[]): string {
  for (const tag of listPossibleOpenTags(html)) {
    for (const attribute of tag.attributes.filter(isAssetAttribute)) {
      if (!attribute.quote) {
        throw new Error(`Prototype source "${sourceRef}" has an unquoted ${attribute.name} value "${attribute.value}". Fix: put double quotes around the value.`);
      }
      assetValues.push(attribute.value);
      assetToken(context, sourceRef, attribute.value);
    }
  }
  const edits: MarkupEdit[] = [];
  for (const tag of listOpenTags(html)) {
    for (const attribute of tag.attributes.filter(isAssetAttribute)) {
      edits.push({ start: attribute.valueStart, end: attribute.valueEnd, text: assetToken(context, sourceRef, attribute.value) });
    }
  }
  return applyMarkupEdits(html, edits);
}

function isAssetAttribute(attribute: MarkupAttribute): boolean {
  return attribute.hasValue && (attribute.name === 'src' || attribute.name === 'poster');
}

function rewriteNavigationAttributes(html: string, sourceRef: string): string {
  const realTagStarts = new Set(listOpenTags(html).map(tag => tag.start));
  for (const tag of listPossibleOpenTags(html)) {
    if (navigationHref(tag, sourceRef) && !realTagStarts.has(tag.start)) {
      throw new Error(`Prototype source "${sourceRef}" holds a navigation href in a comment, text, an attribute value, or a cut-off tag, where a browser can read a live link. Fix: delete that link from the source.`);
    }
  }
  const edits: MarkupEdit[] = [];
  for (const tag of listOpenTags(html)) {
    const href = navigationHref(tag, sourceRef);
    if (href) {
      edits.push({ start: href.nameEnd - 'href'.length, end: href.end, text: `data-blueprint-href="${escapeAttribute(href.value)}"` });
    }
  }
  return applyMarkupEdits(html, edits);
}

function navigationHref(tag: OpenTag, sourceRef: string): MarkupAttribute | undefined {
  if (tag.name !== 'a' && tag.name !== 'area') return undefined;
  const hrefs = tag.attributes.filter(attribute => (attribute.name === 'href' || attribute.name === 'xlink:href') && attribute.hasValue);
  if (hrefs.length === 0) return undefined;
  if (hrefs.length !== 1 || !hrefs[0].quote) {
    throw new Error(`Prototype source "${sourceRef}" contains malformed or duplicate navigation href markup. Fix: give each <${tag.name}> one href in double quotes.`);
  }
  if (!isSafePrototypeHref(hrefs[0].value)) {
    throw new Error(`Prototype source "${sourceRef}" contains unsafe href "${hrefs[0].value}". Fix: change this href to a value that starts with /, #, ./, or ../.`);
  }
  return hrefs[0];
}

function assetToken(context: CompilerContext, sourceRef: string, value: string): string {
  const assetRef = resolveRelativeRef(sourceRef, value);
  if (!context.allowedAssetRefs.has(assetRef)) {
    throw new Error(`Prototype resource "${value}" from "${sourceRef}" is not a declared controlled asset. Fix: add "${assetRef}" to prototype.assetRefs of the screen that renders it, and keep the file in a prototypeHost.assetRoots directory.`);
  }
  if (!context.bundle.prototypeAssetContents[assetRef]) {
    throw new Error(`Declared prototype asset "${assetRef}" is missing from the loaded bundle. Fix: add the file "${assetRef}" to the project, or remove it from prototype.assetRefs.`);
  }
  for (const record of context.recorders) {
    record.assetRefs.add(assetRef);
  }
  return `${ASSET_TOKEN_START}${hexFromText(assetRef)}${ASSET_TOKEN_END}`;
}

function hexFromText(text: string): string {
  return Array.from(new TextEncoder().encode(text), byte => byte.toString(16).padStart(2, '0')).join('');
}

function textFromHex(hex: string): string {
  return new TextDecoder().decode(Uint8Array.from(hex.match(/../g) ?? [], pair => Number.parseInt(pair, 16)));
}

function resolveAssetTokens(context: CompilerContext, html: string, output: AssetOutput): string {
  if (output.kind === 'tokens') return html;
  return html.replace(ASSET_TOKEN_PATTERN, (_token, hex: string) => {
    const assetRef = textFromHex(hex);
    const asset = context.bundle.prototypeAssetContents[assetRef];
    if ('base64' in asset) return assetDataUrl(asset);
    if (output.kind === 'linked') return linkedAssetUrl(output.assetSource, asset.sha256);
    throw new Error(`Prototype asset "${assetRef}" is a review server link, so a self-contained document cannot inline it. Fix: compile with linked output, or load the project from its files so that the asset holds its bytes.`);
  });
}

/** The canvas installs a project font only from a path that the compiler accepts. */
export function acceptedAssetRef(sourceRef: string, value: string): string | undefined {
  try {
    return resolveRelativeRef(sourceRef, value);
  } catch {
    return undefined;
  }
}

function resolveRelativeRef(sourceRef: string, value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.startsWith('#') ||
    trimmed.includes('://') ||
    /^[a-z][a-z\d+.-]*:/i.test(trimmed) ||
    /[?#]/.test(trimmed)
  ) {
    throw new Error(`Prototype resource URL "${value}" must be a controlled relative path without query or fragment parts. Fix: copy the file into a prototypeHost.assetRoots directory, and write its relative path with no query or fragment.`);
  }
  const normalizedInput = trimmed.replace(/\\/g, '/');
  let decodedInput: string;
  try {
    decodedInput = decodeURIComponent(normalizedInput);
  } catch {
    throw new Error(`Prototype resource URL "${value}" contains invalid escaping. Fix: rewrite "${value}" with valid percent escapes, or write the plain file path.`);
  }
  const parts = sourceRef.split('/').slice(0, -1);
  for (const segment of decodedInput.split('/')) {
    if (!segment || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (parts.length === 0) {
        throw new Error(`Prototype resource URL "${value}" escapes the app-owned sidecar root. Fix: copy the file into a prototypeHost.assetRoots directory, and remove the ".." segments that leave the project.`);
      }
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join('/');
}

/** The compiler reads a token value only in `createTokenCss`, so two bundles with equal output of this function compile to the same output apart from that sheet. */
export function tokensWithoutValues(tokens: TokenFile): TokenFile {
  return {
    ...tokens,
    tokenGroups: tokens.tokenGroups.map(group => ({
      ...group,
      tokens: group.tokens.map(token => ({ ...token, value: '', ...(token.media ? { media: token.media.map(entry => ({ ...entry, value: '' })) } : {}) }))
    }))
  };
}

const SURFACE_LEVELS = [2, 3, 4, 5, 6] as const;
const MAX_CONCENTRIC_DEPTH = 6;
const CONTAINER_MATCH = ':where([data-blueprint-surface],[data-blueprint-container])';

/** Emits zero-specificity depth-isolated CSS rules that couple nested container radii (`outer - padding`). */
export function concentricRadiusCss(): string {
  const rules: string[] = [];
  for (let depth = 1; depth <= MAX_CONCENTRIC_DEPTH; depth += 1) {
    const chain = Array.from({ length: depth }, () => CONTAINER_MATCH).join(' ');
    const excludeDeeper = `:not(:where(${chain} ${CONTAINER_MATCH}))`;
    const outerExpr = depth === 1
      ? 'var(--blueprint-default-radius, 0px)'
      : `max(0px, calc(var(--blueprint-depth-${depth - 1}-radius) - var(--blueprint-depth-${depth - 1}-padding)))`;
    rules.push(
      `${chain}${excludeDeeper} {\n` +
      `  --blueprint-container-radius: ${outerExpr};\n` +
      '  --blueprint-container-padding: 0px;\n' +
      '  --blueprint-radius-outer: var(--blueprint-container-radius);\n' +
      '  --blueprint-radius-inner: max(0px, calc(var(--blueprint-radius-outer) - var(--blueprint-container-padding)));\n' +
      `  --blueprint-depth-${depth}-radius: var(--blueprint-radius-outer);\n` +
      `  --blueprint-depth-${depth}-padding: var(--blueprint-container-padding);\n` +
      '}'
    );
  }
  return rules.join('\n');
}

export function createTokenCss(bundle: Pick<CanvasProjectBundle, 'tokens'>): string {
  const declarations: string[] = [];
  const media = new Map<string, string[]>();
  const seen = new Set<string>();
  const baseValues = new Map<string, string>();
  const mediaValues = new Map<string, Map<string, string>>();
  for (const group of bundle.tokens.tokenGroups) {
    for (const token of group.tokens) {
      if (!/^--[a-zA-Z0-9_-]+$/.test(token.styleRef)) {
        throw new Error(`Token "${group.id}.${token.id}" styleRef "${token.styleRef}" must be a CSS custom property. Fix: set styleRef of this token in tokens.json to a name such as "--${group.id}-${token.id}".`);
      }
      if (seen.has(token.styleRef)) {
        throw new Error(`Token CSS custom property "${token.styleRef}" is declared more than once. Fix: set styleRef of token "${group.id}.${token.id}" in tokens.json to a name that no other token uses.`);
      }
      if ([token.value, ...(token.media ?? []).flatMap(entry => [entry.query, entry.value])].some(text => /[;{}]|<\/style/i.test(text))) {
        throw new Error(`Token "${group.id}.${token.id}" contains an unsafe CSS value. Fix: remove each ";", "{", "}", and "</style" from the value and the media of this token in tokens.json.`);
      }
      seen.add(token.styleRef);
      baseValues.set(token.styleRef, token.value);
      declarations.push(`  ${token.styleRef}: ${token.value};`);
      for (const entry of token.media ?? []) {
        const query = entry.query.trim();
        media.set(query, [...(media.get(query) ?? []), `    ${token.styleRef}: ${entry.value};`]);
        let queryMap = mediaValues.get(query);
        if (!queryMap) {
          queryMap = new Map();
          mediaValues.set(query, queryMap);
        }
        queryMap.set(token.styleRef, entry.value);
      }
    }
  }
  const baseSurface = baseValues.get('--app-color-surface');
  if (baseSurface !== undefined) {
    const baseStep = baseValues.get('--app-surface-depth-step');
    const baseLookup = (name: string): string | undefined => baseValues.get(name);
    for (const level of SURFACE_LEVELS) {
      const ref = `--app-color-surface-${level}`;
      if (seen.has(ref)) continue;
      const derived = stepSurfaceOklch(baseSurface, level, baseStep, baseLookup);
      if (derived) declarations.push(`  ${ref}: ${derived.css};`);
    }
    for (const [query, queryMap] of mediaValues) {
      if (!queryMap.has('--app-color-surface') && !queryMap.has('--app-surface-depth-step')) continue;
      const surfaceVal = queryMap.get('--app-color-surface') ?? baseSurface;
      const stepVal = queryMap.get('--app-surface-depth-step') ?? baseStep;
      const queryLookup = (name: string): string | undefined => queryMap.get(name) ?? baseValues.get(name);
      const lines = media.get(query) ?? [];
      for (const level of SURFACE_LEVELS) {
        const ref = `--app-color-surface-${level}`;
        if (seen.has(ref)) continue;
        const derived = stepSurfaceOklch(surfaceVal, level, stepVal, queryLookup);
        if (derived) lines.push(`    ${ref}: ${derived.css};`);
      }
      media.set(query, lines);
    }
  }
  return [
    `:root {\n${declarations.join('\n')}\n}`,
    ...[...media].map(([query, lines]) => `@media ${query} {\n  :root {\n${lines.join('\n')}\n  }\n}`)
  ].join('\n');
}

interface ReplacedDefaultSlot {
  content: string;
  enclosingUse?: PrototypeUseDeclaration;
}

/** Replaces declared slots in a single pass so caller-supplied markup is never scanned as template placeholders, and records overridden fallback markup. */
function applySlots(
  template: string,
  invocationChildren: string,
  boundary: SourceBoundary,
  label: string
): { fragment: string; replacedDefaults: ReplacedDefaultSlot[] } {
  const slotContent = collectInvocationSlots(invocationChildren);
  const slots = boundary.reusable?.slots ?? [];
  const declaredSlots = slots.map(slot => slot.id);
  for (const [name, content] of slotContent) {
    const slot = slots.find(candidate => candidate.id === name);
    if (!slot) {
      if (name === 'default' && !boundary.reusable) continue;
      throw new Error(name === 'default'
        ? `${label} received content outside any named slot, but declares no "default" slot. Fix: ${declaredSlots.length > 0 ? `add slot="<id>" to the content, with one of these slot ids: ${declaredSlots.join(', ')}. Or add` : 'add'} a "default" slot to this boundary.`
        : `${label} received undeclared slot "${name}". Fix: ${declaredSlots.length > 0 ? `use one of these slot ids: ${declaredSlots.join(', ')}. Or add` : 'add'} "${name}" to the slots of this boundary.`);
    }
    const refused = slotContentAccepts(content).filter(accept => !slot.accepts.includes(accept));
    if (refused.length > 0) {
      throw new Error(
        `${label} slot "${name}" received ${refused.join(', ')}, which it does not accept; it accepts ${slot.accepts.join(', ')}. Fix: replace that content with what the slot accepts, or add ${refused.join(', ')} to the accepts list of slot "${name}".`
      );
    }
  }

  const substituted = substituteSlotPlaceholders(template, slotContent, declaredSlots);
  if (slotContent.get('default') && !substituted.hadDefaultPlaceholder) {
    throw new Error(`${label} received default slot content but declares no default slot placeholder. Fix: add a <slot> element to the source of this boundary, or remove the content from this <blueprint-use>.`);
  }
  return { fragment: substituted.fragment, replacedDefaults: substituted.replacedDefaults };
}

function substituteSlotPlaceholders(
  template: string,
  slotContent: ReadonlyMap<string, string>,
  declaredSlots: readonly string[]
): { fragment: string; replacedDefaults: ReplacedDefaultSlot[]; hadDefaultPlaceholder: boolean } {
  const declaredNamedSlots = new Set(declaredSlots.filter(id => id !== 'default'));
  const defaultContent = slotContent.get('default');
  const tokens = listMarkupTokens(template);
  const edits: MarkupEdit[] = [];
  const replacedDefaults: ReplacedDefaultSlot[] = [];
  const enclosingUseStack: Array<PrototypeUseDeclaration | undefined> = [];
  let hadDefaultPlaceholder = false;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === 'close') {
      if (token.name === 'blueprint-use') enclosingUseStack.pop();
      continue;
    }
    if (token.kind !== 'open') continue;

    if (token.name === 'slot') {
      const slotName = quotedAttribute(token, 'name')?.value;
      if (slotName && declaredNamedSlots.has(slotName)) {
        index = editSlotElement(template, tokens, index, token, slotContent.get(slotName), enclosingUseStack[enclosingUseStack.length - 1], edits, replacedDefaults);
      } else if (isDefaultSlot(token)) {
        hadDefaultPlaceholder = true;
        index = editSlotElement(template, tokens, index, token, defaultContent, enclosingUseStack[enclosingUseStack.length - 1], edits, replacedDefaults);
      }
      continue;
    }

    const dataSlotName = quotedAttribute(token, 'data-blueprint-slot')?.value;
    if (dataSlotName && declaredNamedSlots.has(dataSlotName)) {
      const content = slotContent.get(dataSlotName);
      if (content !== undefined) {
        const replacedIndex = editDataSlotElement(template, tokens, index, token, content, enclosingUseStack[enclosingUseStack.length - 1], edits, replacedDefaults);
        if (replacedIndex !== undefined) {
          index = replacedIndex;
          continue;
        }
      }
    }

    if (token.name === 'blueprint-use' && !token.selfClosing) {
      enclosingUseStack.push(parseUseDeclarationFromTag(token));
    }
  }

  edits.sort((left, right) => left.start - right.start);
  return { fragment: applyMarkupEdits(template, edits), replacedDefaults, hadDefaultPlaceholder };
}

function editSlotElement(
  template: string,
  tokens: readonly MarkupToken[],
  index: number,
  tag: OpenTag,
  content: string | undefined,
  enclosingUse: PrototypeUseDeclaration | undefined,
  edits: MarkupEdit[],
  replacedDefaults: ReplacedDefaultSlot[]
): number {
  if (tag.selfClosing) {
    edits.push({ start: tag.start, end: tag.end, text: content ?? '' });
    return index;
  }
  const closeIndex = elementCloseIndex(tokens, index);
  if (closeIndex === -1) return index;
  const close = tokens[closeIndex];
  if (content !== undefined) {
    replacedDefaults.push({ content: template.slice(tag.end, close.start), enclosingUse });
    edits.push({ start: tag.start, end: close.end, text: content });
    return closeIndex;
  }
  edits.push({ start: tag.start, end: tag.end, text: '' }, { start: close.start, end: close.end, text: '' });
  return index;
}

function editDataSlotElement(
  template: string,
  tokens: readonly MarkupToken[],
  index: number,
  tag: OpenTag,
  content: string,
  enclosingUse: PrototypeUseDeclaration | undefined,
  edits: MarkupEdit[],
  replacedDefaults: ReplacedDefaultSlot[]
): number | undefined {
  const closeIndex = elementCloseIndex(tokens, index);
  if (closeIndex !== -1) {
    replacedDefaults.push({ content: template.slice(tag.end, tokens[closeIndex].start), enclosingUse });
    edits.push({ start: tag.end, end: tokens[closeIndex].start, text: content });
    return closeIndex;
  }
  if (tag.selfClosing) {
    edits.push({ start: tag.start, end: tag.end, text: content });
    return index;
  }
  return undefined;
}

function parseUseDeclarationFromTag(tag: OpenTag): PrototypeUseDeclaration | undefined {
  const kind = quotedAttribute(tag, 'kind')?.value;
  const id = quotedAttribute(tag, 'ref')?.value;
  return (kind === 'primitive' || kind === 'component') && id ? { kind, id } : undefined;
}

function findReusableBoundary(bundle: CanvasProjectBundle, target: PrototypeUseDeclaration): SourceBoundary | undefined {
  if (target.kind === 'primitive') {
    const primitive = bundle.primitives.primitives.find(candidate => candidate.id === target.id);
    return primitive?.prototype ? primitiveBoundary(primitive) : undefined;
  }
  const component = bundle.components.components.find(candidate => candidate.id === target.id);
  return component ? componentBoundary(component) : undefined;
}

/** Collects declared dependencies present inside fallback slot markup that caller overrides replaced. */
function collectReplacedSlotUseKeys(
  bundle: CanvasProjectBundle,
  boundary: SourceBoundary,
  replacedDefaults: readonly ReplacedDefaultSlot[]
): Set<string> {
  const keys = new Set<string>();
  const selfAuthor = `${boundary.kind}:${boundary.id}`;
  const label = `${boundary.kind} "${boundary.id}"`;

  const collect = (markup: string, enclosingContainer: SourceBoundary | undefined): void => {
    for (const use of iterateUseElements(markup)) {
      const attributes = parseUseAttributes(use.attributes, label);
      const slotAuthor = attributes.get(SLOT_AUTHOR_ATTRIBUTE);
      const kind = attributes.get('kind');
      const id = attributes.get('ref');
      if ((kind !== 'primitive' && kind !== 'component') || !id) continue;
      const declaration: PrototypeUseDeclaration = { kind, id };
      if (!slotAuthor) {
        if (declaresUse(boundary, declaration)) keys.add(useKey(declaration));
      } else if (slotAuthor === selfAuthor) {
        if (!(enclosingContainer && declaresUse(enclosingContainer, declaration)) && declaresUse(boundary, declaration)) {
          keys.add(useKey(declaration));
        }
      }
      if (use.hasNestedUse) {
        collect(use.children, findReusableBoundary(bundle, declaration));
      }
    }
  };

  for (const entry of replacedDefaults) {
    collect(entry.content, entry.enclosingUse ? findReusableBoundary(bundle, entry.enclosingUse) : undefined);
  }
  return keys;
}

function requiredParsedUseAttribute(attributes: Map<string, string>, name: string, boundary: string): string {
  const value = attributes.get(name);
  if (!value) {
    throw new Error(`${boundary} contains <blueprint-use> without required "${name}". Fix: add ${name}="<value>" to this <blueprint-use>.`);
  }
  return value;
}

function resolveForwardedInvocationAttributes(
  attributes: Map<string, string>,
  target: SourceBoundary
): ForwardedInvocationAttributes {
  const allowed = new Set(['kind', 'ref', 'state', 'class', 'variant', 'size', 'href', 'data-blueprint-section', ...(isLabelledDrawing(target) ? ['role', 'aria-label'] : [])]);
  for (const name of attributes.keys()) {
    if ((!allowed.has(name) && !name.startsWith(PARAM_ATTRIBUTE_PREFIX)) || name.startsWith('on') || name === 'style') {
      throw new Error(`${target.kind} "${target.id}" received unsupported <blueprint-use> attribute "${name}". Fix: remove "${name}" from this <blueprint-use>. It takes ${[...allowed, `${PARAM_ATTRIBUTE_PREFIX}<id>`].join(', ')}.`);
    }
  }
  const className = attributes.get('class');
  if (className && !/^[a-zA-Z0-9_-]+(?:\s+[a-zA-Z0-9_-]+)*$/.test(className)) {
    throw new Error(`${target.kind} "${target.id}" received an unsafe class invocation attribute. Fix: write class as names of letters, digits, hyphens, and underscores, with spaces between them.`);
  }
  const variant = declaredVariantList(target, attributes.get('variant'));
  const size = declaredAxisValue(target, 'size', attributes.get('size'));
  const href = attributes.get('href');
  if (href && !isSafePrototypeHref(href)) {
    throw new Error(`${target.kind} "${target.id}" received unsafe href "${href}". Fix: change this href to a value that starts with /, #, ./, or ../.`);
  }
  const section = attributes.get('data-blueprint-section');
  const label = drawingLabel(attributes, target);
  const params = resolveParams(attributes, target);
  return {
    ...(className ? { className } : {}),
    ...(variant ? { variant } : {}),
    ...(size ? { size } : {}),
    ...(href ? { href } : {}),
    ...(section ? { section } : {}),
    ...(label ? { label } : {}),
    ...(params ? { params } : {})
  };
}

function isLabelledDrawing(target: SourceBoundary): boolean {
  return target.kind === 'primitive' && target.id === 'icon';
}

/** A drawing that carries meaning needs both, because a label alone on a span is not read out and an image role alone has no name. */
function drawingLabel(attributes: Map<string, string>, target: SourceBoundary): string | undefined {
  const role = attributes.get('role');
  const label = attributes.get('aria-label');
  if (role === undefined && label === undefined) return undefined;
  const placed = `${target.kind} "${target.id}"`;
  const decorative = 'when the drawing is decorative';
  if (role !== undefined && role !== 'img') {
    throw new CompilerRuleError(`${placed} receives role="${role}". Fix: set role="img" on this <blueprint-use>, with an aria-label that names the drawing, or remove role and aria-label ${decorative}.`, 'icon-label');
  }
  if (label === undefined) {
    throw new CompilerRuleError(`${placed} receives role="img" with no aria-label. Fix: add aria-label="<name of the drawing>" to this <blueprint-use>, or remove role ${decorative}.`, 'icon-label');
  }
  if (!label.trim()) {
    throw new CompilerRuleError(`${placed} receives an empty aria-label. Fix: write the name of the drawing in aria-label, as aria-label="Upload complete", or remove role and aria-label ${decorative}.`, 'icon-label');
  }
  if (role === undefined) {
    throw new CompilerRuleError(`${placed} receives aria-label="${label}" with no role. Fix: add role="img" to this <blueprint-use>, or remove aria-label ${decorative}.`, 'icon-label');
  }
  return label;
}

const PARAM_EXAMPLES = { length: 'a length, such as "12px"', percentage: 'a percentage, such as "40%"', number: 'a number, such as "3"', angle: 'an angle, such as "45deg"' } as const;

function resolveParams(attributes: Map<string, string>, target: SourceBoundary): Record<string, string> | undefined {
  const declared = target.reusable?.params ?? [];
  const params: Record<string, string> = {};
  for (const [name, value] of attributes) {
    if (!name.startsWith(PARAM_ATTRIBUTE_PREFIX)) continue;
    const id = name.slice(PARAM_ATTRIBUTE_PREFIX.length);
    const param = declared.find(candidate => candidate.id === id);
    if (!param) {
      throw new CompilerRuleError(`${target.kind} "${target.id}" received ${name}, which it does not declare. Fix: add { "id": "${id}", "name", "description", "type" } to params of ${target.kind} "${target.id}", or remove ${name} from this <blueprint-use>.`, 'param-value');
    }
    if (param.type !== 'color' && !isCssParamValue(param.type, value)) {
      const form = PARAM_EXAMPLES[param.type];
      throw new CompilerRuleError(`${target.kind} "${target.id}" received ${name}="${value}", which is not ${form.slice(0, form.indexOf(','))}. Fix: set ${name} to ${form}.`, 'param-value');
    }
    params[id] = value.trim();
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/** A param that a placement omits holds initial, so that the root does not take the value of an outer instance. */
function applyParams(bundle: CanvasProjectBundle, fragment: string, boundary: SourceBoundary, params: Record<string, string> | undefined): string {
  const declared = boundary.reusable?.params ?? [];
  const rootTag = declared.length > 0 ? firstOpenTag(fragment) : undefined;
  if (!rootTag) return fragment;
  const style = declared.map(param => `--param-${param.id}:${paramCssValue(bundle, boundary, param, params?.[param.id])}`).join(';');
  return replaceOpenTag(fragment, rootTag, setRootAttribute(fragment.slice(rootTag.start, rootTag.end), 'style', style));
}

function paramCssValue(bundle: CanvasProjectBundle, boundary: SourceBoundary, param: ReusableParam, value: string | undefined): string {
  if (value === undefined) return 'initial';
  if (param.type !== 'color') return value;
  const separator = value.indexOf('.');
  const token = bundle.tokens.tokenGroups.find(group => group.id === value.slice(0, separator))?.tokens.find(candidate => candidate.id === value.slice(separator + 1));
  if (separator < 0 || token?.type !== 'color') {
    throw new CompilerRuleError(`${boundary.kind} "${boundary.id}" received param-${param.id}="${value}", which names no color token. Fix: set param-${param.id} to the id of a color token, such as "color.surface".`, 'param-value');
  }
  return `var(${token.styleRef})`;
}

const BRAND_MARK_USE_ATTRIBUTES = new Set(['kind', 'ref', 'variant', 'class', 'aria-label', 'aria-hidden']);

/**
 * Inlines the brand.json mark source so every placement redraws when the mark or
 * its variant tokens change; variants recolor through `color` and `--brand-accent`.
 */
function renderBrandMark(
  context: CompilerContext,
  attributes: Map<string, string>,
  children: string,
  placedBy: string
): string {
  const id = requiredParsedUseAttribute(attributes, 'ref', placedBy);
  const brand = context.bundle.brand;
  const mark = brand?.marks.find(candidate => candidate.id === id);
  if (!brand || !mark) {
    throw new Error(`${placedBy} places brand mark "${id}", which brand.json does not declare. Fix: add mark "${id}" to brand.json, or set ref to a mark that it declares${brand?.marks.length ? `: ${brand.marks.map(candidate => candidate.id).join(', ')}` : ''}.`);
  }
  for (const name of attributes.keys()) {
    if (!BRAND_MARK_USE_ATTRIBUTES.has(name)) {
      throw new Error(`Brand mark "${id}" received unsupported <blueprint-use> attribute "${name}". Fix: remove "${name}" from this <blueprint-use>. It takes ${[...BRAND_MARK_USE_ATTRIBUTES].join(', ')}.`);
    }
  }
  if (children.trim()) {
    throw new Error(`Brand mark "${id}" cannot receive slot content; it always draws its brand.json source. Fix: remove the content inside this <blueprint-use>.`);
  }
  const className = attributes.get('class');
  if (className && !/^[a-zA-Z0-9_-]+(?:\s+[a-zA-Z0-9_-]+)*$/.test(className)) {
    throw new Error(`Brand mark "${id}" received an unsafe class invocation attribute. Fix: write class as names of letters, digits, hyphens, and underscores, with spaces between them.`);
  }
  const hidden = attributes.get('aria-hidden');
  if (hidden !== undefined && hidden !== 'true') {
    throw new Error(`Brand mark "${id}" accepts only aria-hidden="true". Fix: set aria-hidden to "true", or remove it.`);
  }
  const variantId = attributes.get('variant');
  const variant = variantId === undefined ? undefined : mark.variants.find(candidate => candidate.id === variantId);
  if (variantId !== undefined && !variant) {
    throw new Error(`Brand mark "${id}" does not declare variant "${variantId}". Fix: set variant to one of ${mark.variants.map(candidate => candidate.id).join(', ')}. Or add "${variantId}" to this mark in brand.json.`);
  }

  const source = requireSource(context.bundle, mark.source, `Brand mark "${id}" source`);
  const issue = brandMarkSourceIssues(source)[0];
  if (issue) {
    throw new Error(`Brand mark "${id}" source "${mark.source}" ${issue}`);
  }
  const svg = scopeSvgIds(outerSvgMarkup(source), `bp-brand-${id}-`);
  if (!svg) {
    throw new Error(`Brand mark "${id}" source "${mark.source}" has no <svg> element. Fix: write "${mark.source}" as one <svg> element with a viewBox.`);
  }
  emit(context, { kind: 'brand-mark', mark: { sourceBoundaryId: placedBy, id: mark.id, ...(variant ? { variant: variant.id } : {}) } });

  const rootTag = firstOpenTag(svg) as OpenTag;
  let root = withoutRootSize(`<svg${svg.slice(rootTag.nameEnd, rootTag.end)}`);
  const existingClass = quotedAttribute(firstOpenTag(root) as OpenTag, 'class')?.value ?? '';
  const classes = [...new Set(`${existingClass} ${className ?? ''}`.trim().split(/\s+/).filter(Boolean))].join(' ');
  if (classes) {
    root = setRootAttribute(root, 'class', classes);
  }
  root = setRootAttribute(root, 'height', '1em');
  root = setRootAttribute(root, 'data-blueprint-brand-mark', id);
  if (variant) {
    root = setRootAttribute(root, 'data-blueprint-brand-variant', variant.id);
    const accent = variant.accent ? `var(${colorTokenStyleRef(context.bundle, variant.accent, id)})` : 'currentColor';
    const existingStyle = quotedAttribute(firstOpenTag(root) as OpenTag, 'style')?.value;
    const declarations = `color:var(${colorTokenStyleRef(context.bundle, variant.foreground, id)});--brand-accent:${accent}`;
    root = setRootAttribute(root, 'style', existingStyle ? `${existingStyle.replace(/;?\s*$/, ';')}${declarations}` : declarations);
  }
  if (hidden) {
    root = setRootAttribute(root, 'aria-hidden', 'true');
  } else {
    root = setRootAttribute(root, 'role', 'img');
    root = setRootAttribute(root, 'aria-label', attributes.get('aria-label') ?? brand.name);
  }
  return `${root}${svg.slice(rootTag.end)}`;
}

/** A placed mark sizes from `1em`, so the width and height of its source must not apply. */
function withoutRootSize(root: string): string {
  const edits: MarkupEdit[] = [];
  for (const attribute of (firstOpenTag(root) as OpenTag).attributes) {
    if ((attribute.name === 'width' || attribute.name === 'height') && attribute.quote && root[attribute.nameStart - 1].trim() === '') {
      edits.push({ start: attribute.nameStart - 1, end: attribute.end, text: '' });
    }
  }
  return applyMarkupEdits(root, edits);
}

function colorTokenStyleRef(bundle: CanvasProjectBundle, ref: string, markId: string): string {
  const separator = ref.indexOf('.');
  const token = bundle.tokens.tokenGroups
    .find(group => group.id === ref.slice(0, separator))
    ?.tokens.find(candidate => candidate.id === ref.slice(separator + 1));
  if (!token) {
    throw new Error(`Brand mark "${markId}" variant references undeclared color token "${ref}". Fix: add "${ref}" to tokens.json, or set this variant in brand.json to a declared color token.`);
  }
  return token.styleRef;
}

/** Prefixes a mark's internal IDs so two inlined marks never resolve each other's clip paths or gradients. */
function scopeSvgIds(svg: string, prefix: string): string {
  const attributes = listOpenTags(svg).flatMap(tag => tag.attributes).filter(attribute => attribute.quote);
  const ids = new Set(attributes.filter(attribute => attribute.name === 'id').map(attribute => attribute.value));
  if (ids.size === 0) {
    return svg;
  }
  const scoped = (id: string): string => (ids.has(id) ? `${prefix}${id}` : id);
  const edits: MarkupEdit[] = [];
  for (const attribute of attributes) {
    if (attribute.name === 'id') {
      edits.push({ start: attribute.valueStart, end: attribute.valueEnd, text: scoped(attribute.value) });
    } else if ((attribute.name === 'href' || attribute.name === 'xlink:href') && attribute.value.startsWith('#')) {
      edits.push({ start: attribute.valueStart + 1, end: attribute.valueEnd, text: scoped(attribute.value.slice(1)) });
    }
  }
  return applyMarkupEdits(svg, edits)
    .replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/gi, (_match, quote: string, id: string) => `url(${quote}#${scoped(id)}${quote})`);
}

function applyInvocationAttributes(
  fragment: string,
  attributes: ForwardedInvocationAttributes,
  boundary: SourceBoundary
): string {
  if (!attributes.className && !attributes.variant && !attributes.size && !attributes.href && !attributes.section && !attributes.label) {
    return fragment;
  }
  const rootTag = firstOpenTag(fragment);
  if (!rootTag) {
    throw new Error(`${boundary.kind} "${boundary.id}" prototype source has no root element for invocation attributes. Fix: put the source of ${boundary.kind} "${boundary.id}" inside one root element.`);
  }
  let root = fragment.slice(rootTag.start, rootTag.end);
  if (attributes.className) {
    const existingClass = quotedAttribute(rootTag, 'class')?.value;
    const merged = existingClass === undefined
      ? attributes.className
      : [...new Set(`${existingClass} ${attributes.className}`.trim().split(/\s+/))].join(' ');
    root = setRootAttribute(root, 'class', merged);
  }
  if (attributes.variant) {
    root = setRootAttribute(root, 'data-blueprint-variant', attributes.variant);
  }
  if (attributes.size) {
    root = setRootAttribute(root, 'data-blueprint-size', attributes.size);
  }
  if (attributes.href) {
    if (rootTag.name !== 'a') {
      throw new Error(`${boundary.kind} "${boundary.id}" cannot receive href because its root element is <${fragment.slice(rootTag.start + 1, rootTag.nameEnd)}>. Fix: make <a> the root element of this source, or remove href from this <blueprint-use>.`);
    }
    root = setRootAttribute(root, 'data-blueprint-href', attributes.href);
  }
  if (attributes.section) {
    root = setRootAttribute(root, 'data-blueprint-section', attributes.section);
  }
  if (attributes.label) {
    root = removeRootAttribute(root, 'aria-hidden');
    root = setRootAttribute(root, 'role', 'img');
    root = setRootAttribute(root, 'aria-label', attributes.label);
  }
  return replaceOpenTag(fragment, rootTag, root);
}

function removeRootAttribute(openTag: string, name: string): string {
  const attribute = firstOpenTag(openTag)?.attributes.find(candidate => candidate.name === name);
  return attribute ? `${openTag.slice(0, attributeRemovalStart(openTag, attribute))}${openTag.slice(attribute.end)}` : openTag;
}

function replaceOpenTag(fragment: string, tag: OpenTag, openTag: string): string {
  return `${fragment.slice(0, tag.start)}${openTag}${fragment.slice(tag.end)}`;
}

function setRootAttribute(openTag: string, name: string, value: string): string {
  return setTagAttribute(openTag, name, `${name}="${escapeAttribute(value)}"`);
}

function isSafePrototypeHref(href: string): boolean {
  return (
    href.length > 0 &&
    !/[\u0000-\u001f\u007f\\]/.test(href) &&
    !href.startsWith('//') &&
    !/^[a-z][a-z\d+.-]*:/i.test(href) &&
    (href.startsWith('/') || href.startsWith('#') || href.startsWith('./') || href.startsWith('../'))
  );
}

function declaresUse(boundary: SourceBoundary, use: PrototypeUseDeclaration): boolean {
  return boundary.renderedUses.some(dependency => dependency.kind === use.kind && dependency.id === use.id);
}

function declareUseFix(boundary: SourceBoundary, use: PrototypeUseDeclaration): string {
  const entry = `{ "kind": "${use.kind}", "id": "${use.id}", "reason": "<why>" }`;
  return boundary.kind === 'screen'
    ? `add ${entry} to the uses of a section on screen "${boundary.id}". If the screen has prototype.renderedUses, add the use there too.`
    : `add ${entry} to the uses of ${boundary.kind} "${boundary.id}".`;
}

function assertDeclaredUse(boundary: SourceBoundary, use: PrototypeUseDeclaration): void {
  if (!declaresUse(boundary, use)) {
    throw new Error(`${boundary.kind} "${boundary.id}" renders undeclared ${use.kind} "${use.id}". Fix: ${declareUseFix(boundary, use)}`);
  }
}

function assertRenderedUses(
  boundary: SourceBoundary,
  observedKeys: ReadonlySet<string> | undefined,
  replacedSlotKeys: ReadonlySet<string> = new Set()
): void {
  const declaredKeys = new Set(boundary.renderedUses.map(useKey));
  const effectiveKeys = new Set<string>(observedKeys);
  for (const key of replacedSlotKeys) effectiveKeys.add(key);
  const matches = effectiveKeys.size === declaredKeys.size && [...declaredKeys].every(key => effectiveKeys.has(key));
  if (!matches) {
    const rendered = [...effectiveKeys].sort().join(', ');
    throw new Error(
      `${boundary.kind} "${boundary.id}" rendered uses do not match its declared reusable dependencies. Fix: ${rendered ? `make the uses of this ${boundary.kind} list exactly what its source renders: ${rendered}` : `remove each entry from the uses of this ${boundary.kind}, because its source renders no reusable`}.`
    );
  }
}

function applyBoundaryMetadata(
  { fragment, sections }: RenderedFragment,
  boundary: SourceBoundary,
  currentBoundaryId: string,
  state: string
): RenderedFragment {
  const rootTag = firstOpenTag(fragment);
  if (!rootTag) {
    throw new Error(`${boundary.kind} "${boundary.id}" prototype source has no root element for boundary metadata. Fix: put the source of ${boundary.kind} "${boundary.id}" inside one root element.`);
  }
  let root = fragment.slice(rootTag.start, rootTag.end);
  root = setRootAttribute(root, 'data-blueprint-boundary-id', currentBoundaryId);
  root = setRootAttribute(root, 'data-blueprint-boundary-kind', boundary.kind);
  root = setRootAttribute(root, 'data-blueprint-boundary-local-id', boundary.id);
  root = setRootAttribute(root, 'data-blueprint-boundary-state', state);
  const growth = root.length - (rootTag.end - rootTag.start);
  return {
    fragment: replaceOpenTag(fragment, rootTag, root),
    sections: sections.map(tag => ({
      start: tag.start > rootTag.start ? tag.start + growth : tag.start,
      end: tag.end + growth,
      id: tag.id
    }))
  };
}

function selectFragmentState(fragment: string, state: string): string {
  const rootTag = firstOpenTag(fragment, tag => tag.name !== 'blueprint-use');
  if (!rootTag) {
    return fragment;
  }
  return replaceOpenTag(fragment, rootTag, setRootAttribute(fragment.slice(rootTag.start, rootTag.end), 'data-blueprint-state', state));
}

const EXECUTABLE_ELEMENTS = new Set(['script', 'iframe', 'object', 'embed', 'meta', 'base', 'link']);
const FORM_TARGET_ATTRIBUTES = new Set(['action', 'formaction']);
const EVENT_HANDLER_NAME = /^on[a-z]+$/;
const MEDIA_ELEMENTS = new Set(['video', 'audio']);
const SVG_RESOURCE_ELEMENTS = new Set(['image', 'feimage', 'use', 'mpath', 'tref']);

function bypassingAssetAttribute(tag: OpenTag): MarkupAttribute | undefined {
  return tag.attributes.find(attribute => attribute.hasValue && (
    attribute.name === 'srcset'
    || attribute.name === 'imagesrcset'
    || attribute.name === 'background'
    || ((attribute.name === 'href' || attribute.name === 'xlink:href') && SVG_RESOURCE_ELEMENTS.has(tag.name) && !attribute.value.startsWith('#'))
  ));
}

function assertAssetAttributesDeclared(source: string, sourceRef: string): void {
  for (const tag of listPossibleOpenTags(source)) {
    const attribute = bypassingAssetAttribute(tag);
    if (attribute) {
      throw new CompilerRuleError(`Prototype source "${sourceRef}" has ${attribute.name}="${attribute.value}" on <${tag.name}>, which loads a file without an asset declaration. Fix: delete ${attribute.name} from this tag, and show the file through src on an <img> with the file in prototype.assetRefs.`, 'asset-attribute');
    }
  }
}

function assertNoExecutableMarkup(source: string, sourceRef: string): void {
  const tags = listPossibleOpenTags(source);
  const isExecutable = (tag: OpenTag): boolean => EXECUTABLE_ELEMENTS.has(tag.name) || tag.attributes.some(attribute => (
    attribute.hasValue && (EVENT_HANDLER_NAME.test(attribute.name) || FORM_TARGET_ATTRIBUTES.has(attribute.name))
  ));
  if (tags.some(isExecutable)) {
    throw new Error(`Prototype source "${sourceRef}" contains executable, navigation, form, or nested browsing content. Fix: remove these tags, or their on* and form action attributes: ${[...new Set(tags.filter(isExecutable).map(tag => `<${tag.name}>`))].join(', ')}.`);
  }
  // Media elements compile fine but the CSP (default-src 'none', no media-src) blocks
  // playback at runtime; reject them here so authors get a clear compile error instead
  // of a silently dead element. <picture> stays allowed: it renders static imagery.
  if (tags.some(tag => MEDIA_ELEMENTS.has(tag.name))) {
    throw new Error(
      `Prototype source "${sourceRef}" contains media content (<video>/<audio>) that the isolated prototype host cannot play; use static imagery or SMIL-animated SVG assets instead. Fix: replace each <video> and <audio> in this source with an <img> or an SVG asset.`
    );
  }
}

function requireSource(bundle: CanvasProjectBundle, sourceRef: string, label: string): string {
  const source = bundle.prototypeSourceContents[sourceRef];
  if (source === undefined) {
    throw new Error(`${label} "${sourceRef}" is missing from the loaded bundle. Fix: add the file "${sourceRef}" to the project, or remove the ref that names it.`);
  }
  if (source.includes(ASSET_TOKEN_START) || source.includes(ASSET_TOKEN_END)) {
    throw new Error(`${label} "${sourceRef}" contains a reserved noncharacter, U+FDD0 or U+FDD1. Fix: delete that character from the source.`);
  }
  return source;
}

function boundaryId(bundle: CanvasProjectBundle, boundary: Pick<SourceBoundary, 'kind' | 'id'>): string {
  return `${bundle.manifest.project.id}/${boundary.kind}/${boundary.id}`;
}

function safeAreaCss(preset: FramePreset | undefined): string {
  const insets = { top: 0, right: 0, bottom: 0, left: 0, ...preset?.safeArea };
  const declarations = (['top', 'right', 'bottom', 'left'] as const).map(side => {
    const inset = insets[side];
    if (!Number.isFinite(inset) || inset < 0) {
      throw new Error(`Frame preset "${preset?.id}" safe-area ${side} must be a non-negative number. Fix: set safeArea.${side} of this preset in manifest.json to 0 or a higher number.`);
    }
    return `--blueprint-safe-area-${side}:${inset}px;`;
  });
  return `:root{${declarations.join('')}}`;
}

function baseDocumentCss(): string {
  return 'html,body{margin:0;min-width:100%;min-height:100%;}body{min-height:100vh;}';
}

/**
 * Primitive specimens review on the app's own canvas color so the board stage
 * and the compiled document paint one seamless surface; screens paint their own.
 */
function specimenCanvasCss(bundle: CanvasProjectBundle, boundary: SourceBoundary, variant: string | undefined, inheritsText: boolean): string {
  if (boundary.kind !== 'primitive' && boundary.kind !== 'component') {
    return '';
  }
  const canvas = variantCanvasToken(bundle, boundary, variant) ?? bundle.tokens.tokenGroups
    .find(group => group.id === 'color')
    ?.tokens.find(token => token.id === 'background');
  if (!canvas) return '';
  const styleRefs = new Set(inheritsText ? bundle.tokens.tokenGroups.flatMap(group => group.tokens.map(token => token.styleRef)) : []);
  // Specimens render outside any screen, so they take the text color and face a screen body would give them.
  const inherited = [
    styleRefs.has('--app-color-foreground') ? 'color:var(--app-color-foreground);' : '',
    styleRefs.has('--app-font-body')
      ? 'font-family:var(--app-font-body);'
      : styleRefs.has('--app-font-sans')
        ? 'font-family:var(--app-font-sans);'
        : ''
  ].join('');
  // Padding keeps overflowing decorations (slider thumbs, focus halos, glows)
  // from clipping against the measured cell edge.
  return `html,body{background:var(${canvas.styleRef});}body{box-sizing:border-box;padding:12px;${inherited}}`;
}

function variantCanvasToken(bundle: CanvasProjectBundle, boundary: SourceBoundary, variant: string | undefined): { styleRef: string } | undefined {
  const variants = boundary.reusable?.variants;
  const ids = (variant ?? variants?.default ?? '').split(' ');
  const ref = variants?.values.find(value => ids.includes(value.id) && value.canvas)?.canvas;
  if (!ref) return undefined;
  const separator = ref.indexOf('.');
  const token = bundle.tokens.tokenGroups.find(group => group.id === ref.slice(0, separator))?.tokens.find(candidate => candidate.id === ref.slice(separator + 1));
  return token?.type === 'color' ? token : undefined;
}

function safeStyleText(css: string): string {
  if (css.includes('</') && css.toLowerCase().includes('</style')) {
    throw new Error('Prototype stylesheet contains an unsafe closing style tag. Fix: remove "</style" from the stylesheet.');
  }
  return css;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

