import {
  type CssAttributeMatch,
  type CssCompound,
  type CssSelector,
  type CssViewportRule,
  listCssRulesForViewport
} from '../core/css';
import {
  type MarkupEdit,
  type MarkupToken,
  type OpenTag,
  applyMarkupEdits,
  elementCloseIndex,
  listMarkupTokens
} from '../core/markup';
import type { CanvasProjectBundle, ReusableDefinition } from '../core/types';

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'
]);

const SUPPORTED_COMBINATORS = new Set([' ', '>']);

export interface ElementDescriptor {
  readonly tag: string;
  readonly classes: ReadonlySet<string>;
  readonly id?: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly anyCharacterRef: boolean;
}

interface IndexedRule {
  readonly selector: CssSelector;
  readonly conditional: boolean;
}

/** Pre-indexed stylesheet `display` rules for conservative static `display: none` pruning at a viewport size. */
export interface DisplayPruningIndex {
  readonly unsafe: boolean;
  readonly hideById: Map<string, IndexedRule[]>;
  readonly hideByClass: Map<string, IndexedRule[]>;
  readonly hideByAttr: Map<string, IndexedRule[]>;
  readonly hideByTag: Map<string, IndexedRule[]>;
  readonly hideUniversal: IndexedRule[];
  readonly showById: Map<string, IndexedRule[]>;
  readonly showByClass: Map<string, IndexedRule[]>;
  readonly showByAttr: Map<string, IndexedRule[]>;
  readonly showByTag: Map<string, IndexedRule[]>;
  readonly showUniversal: IndexedRule[];
  readonly relevantAncestorAttrs: ReadonlySet<string>;
  readonly relevantAncestorClasses: ReadonlySet<string>;
  readonly relevantAncestorTags: ReadonlySet<string>;
  readonly relevantAncestorIds: ReadonlySet<string>;
}

interface ShowHideBucket {
  byId: Map<string, IndexedRule[]>;
  byClass: Map<string, IndexedRule[]>;
  byAttr: Map<string, IndexedRule[]>;
  byTag: Map<string, IndexedRule[]>;
  universal: IndexedRule[];
}

function emptyBuckets(): ShowHideBucket {
  return {
    byId: new Map(),
    byClass: new Map(),
    byAttr: new Map(),
    byTag: new Map(),
    universal: []
  };
}

function pushBucket(map: Map<string, IndexedRule[]>, key: string, rule: IndexedRule): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(rule);
}

function indexRule(bucket: ShowHideBucket, rule: IndexedRule): void {
  const { compounds } = rule.selector;
  const rightmost = compounds.length > 0 ? compounds[compounds.length - 1] : undefined;
  if (!rightmost) {
    bucket.universal.push(rule);
    return;
  }
  if (rightmost.ids.length > 0) {
    pushBucket(bucket.byId, rightmost.ids[0], rule);
    return;
  }
  if (rightmost.classes.length > 0) {
    pushBucket(bucket.byClass, rightmost.classes[0], rule);
    return;
  }
  if (rightmost.attributes.length > 0) {
    pushBucket(bucket.byAttr, rightmost.attributes[0].name, rule);
    return;
  }
  const tag = rightmost.elements.find(name => name !== '*');
  if (tag) {
    pushBucket(bucket.byTag, tag.toLowerCase(), rule);
    return;
  }
  bucket.universal.push(rule);
}

function collectRuleDisplayEffects(rule: CssViewportRule): {
  effectiveDisplay: string | undefined;
  touchesAll: boolean;
  touchesDisplay: boolean;
} {
  let effectiveDisplay: string | undefined;
  let touchesAll = false;
  let touchesDisplay = false;
  for (const decl of rule.declarations) {
    if (decl.property === 'all') {
      touchesAll = true;
    } else if (decl.property === 'display') {
      touchesDisplay = true;
      let val = decl.value.trim().toLowerCase();
      if (decl.important) {
        const bang = val.lastIndexOf('!');
        if (bang >= 0) val = val.slice(0, bang).trim();
      }
      effectiveDisplay = val;
    }
  }
  return { effectiveDisplay, touchesAll, touchesDisplay };
}

function collectCompoundAncestorKeys(
  compound: CssCompound,
  isSubject: boolean,
  attrs: Set<string>,
  classes: Set<string>,
  tags: Set<string>,
  ids: Set<string>
): void {
  if (!isSubject) {
    for (const attr of compound.attributes) attrs.add(attr.name);
    for (const cls of compound.classes) classes.add(cls);
    for (const tag of compound.elements) {
      if (tag !== '*') tags.add(tag.toLowerCase());
    }
    for (const id of compound.ids) ids.add(id);
  }
  for (const branches of compound.alternatives) {
    for (const branch of branches) collectSelectorAncestorKeys(branch, !isSubject, attrs, classes, tags, ids);
  }
  for (const cond of compound.conditions) {
    for (const branch of cond.selectors) collectSelectorAncestorKeys(branch, !isSubject, attrs, classes, tags, ids);
  }
}

function collectSelectorAncestorKeys(
  selector: CssSelector,
  includeRightmost: boolean,
  attrs: Set<string>,
  classes: Set<string>,
  tags: Set<string>,
  ids: Set<string>
): void {
  const last = selector.compounds.length - 1;
  for (let i = 0; i <= last; i += 1) {
    collectCompoundAncestorKeys(selector.compounds[i], !includeRightmost && i === last, attrs, classes, tags, ids);
  }
}

function collectTargetStyleRefs(
  bundle: CanvasProjectBundle,
  target: { readonly kind: 'primitive' | 'component' | 'screen'; readonly id: string }
): string[] {
  const refs = new Set<string>();
  if (bundle.manifest.baseSheet) refs.add(bundle.manifest.baseSheet);
  const primitives = new Map(bundle.primitives.primitives.map(p => [p.id, p]));
  const components = new Map(bundle.components.components.map(c => [c.id, c]));
  const visited = new Set<string>();

  const visitReusable = (kind: 'primitive' | 'component', id: string): void => {
    const key = `${kind}:${id}`;
    if (visited.has(key)) return;
    visited.add(key);
    const def: ReusableDefinition | undefined = kind === 'primitive' ? primitives.get(id) : components.get(id);
    if (!def) return;
    for (const styleRef of def.prototype?.styles ?? []) refs.add(styleRef);
    for (const use of def.uses ?? []) visitReusable(use.kind, use.id);
  };

  if (target.kind === 'screen') {
    const screen = bundle.screens.screens.find(s => s.id === target.id);
    if (screen?.prototype) {
      for (const styleRef of screen.prototype.styles) refs.add(styleRef);
      const uses = screen.prototype.renderedUses ?? screen.sections.flatMap(section => section.uses);
      for (const use of uses) {
        if (use.kind === 'primitive' || use.kind === 'component') visitReusable(use.kind, use.id);
      }
    }
  } else {
    visitReusable(target.kind, target.id);
  }
  return [...refs];
}

function hasOnlySimpleHideCombinators(selector: CssSelector): boolean {
  return selector.compounds.length > 0 && selector.combinators.every(c => SUPPORTED_COMBINATORS.has(c));
}

/** Builds a target-scoped display pruning index for a fixed `(viewportWidth, viewportHeight)`. */
export function buildDisplayPruningIndex(
  bundle: CanvasProjectBundle,
  target: { readonly kind: 'primitive' | 'component' | 'screen'; readonly id: string },
  viewportWidth: number,
  viewportHeight: number
): DisplayPruningIndex {
  const hide = emptyBuckets();
  const show = emptyBuckets();
  const relevantAncestorAttrs = new Set<string>();
  const relevantAncestorClasses = new Set<string>();
  const relevantAncestorTags = new Set<string>();
  const relevantAncestorIds = new Set<string>();

  for (const styleRef of collectTargetStyleRefs(bundle, target)) {
    const css = bundle.prototypeSourceContents[styleRef];
    if (css === undefined) continue;
    const rules = listCssRulesForViewport(css, viewportWidth, viewportHeight);
    if (!rules) {
      return {
        unsafe: true,
        hideById: hide.byId,
        hideByClass: hide.byClass,
        hideByAttr: hide.byAttr,
        hideByTag: hide.byTag,
        hideUniversal: hide.universal,
        showById: show.byId,
        showByClass: show.byClass,
        showByAttr: show.byAttr,
        showByTag: show.byTag,
        showUniversal: show.universal,
        relevantAncestorAttrs,
        relevantAncestorClasses,
        relevantAncestorTags,
        relevantAncestorIds
      };
    }

    for (const rule of rules) {
      const { effectiveDisplay, touchesAll, touchesDisplay } = collectRuleDisplayEffects(rule);
      if (!touchesAll && !touchesDisplay) continue;

      const isPureHide = !rule.conditional && !touchesAll && effectiveDisplay === 'none';
      const couldShow = touchesAll || (touchesDisplay && effectiveDisplay !== 'none');

      for (const selector of rule.selectors) {
        if (isPureHide && hasOnlySimpleHideCombinators(selector)) {
          indexRule(hide, { selector, conditional: false });
          collectSelectorAncestorKeys(
            selector,
            false,
            relevantAncestorAttrs,
            relevantAncestorClasses,
            relevantAncestorTags,
            relevantAncestorIds
          );
        }
        if (couldShow) {
          indexRule(show, { selector, conditional: rule.conditional });
          collectSelectorAncestorKeys(
            selector,
            false,
            relevantAncestorAttrs,
            relevantAncestorClasses,
            relevantAncestorTags,
            relevantAncestorIds
          );
        }
      }
    }
  }

  return {
    unsafe: false,
    hideById: hide.byId,
    hideByClass: hide.byClass,
    hideByAttr: hide.byAttr,
    hideByTag: hide.byTag,
    hideUniversal: hide.universal,
    showById: show.byId,
    showByClass: show.byClass,
    showByAttr: show.byAttr,
    showByTag: show.byTag,
    showUniversal: show.universal,
    relevantAncestorAttrs,
    relevantAncestorClasses,
    relevantAncestorTags,
    relevantAncestorIds
  };
}

/** Builds a compact cache signature capturing ancestor traits referenced by non-rightmost CSS compounds. */
export function ancestorCacheSignature(
  ancestorStack: readonly ElementDescriptor[],
  index: DisplayPruningIndex
): string {
  if (index.unsafe || ancestorStack.length === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < ancestorStack.length; i += 1) {
    const el = ancestorStack[i];
    const isDirectParent = i === ancestorStack.length - 1;
    const matched: string[] = [];
    if (isDirectParent || index.relevantAncestorTags.has(el.tag)) matched.push(el.tag);
    if (el.id && (isDirectParent || index.relevantAncestorIds.has(el.id))) matched.push(`#${el.id}`);
    const cls: string[] = [];
    for (const c of el.classes) {
      if (isDirectParent || index.relevantAncestorClasses.has(c)) cls.push(c);
    }
    if (cls.length > 0) matched.push(`.${cls.sort().join('.')}`);
    const attrs: string[] = [];
    for (const [k, v] of el.attributes) {
      if (isDirectParent || index.relevantAncestorAttrs.has(k)) attrs.push(`${k}=${v}`);
    }
    if (attrs.length > 0) matched.push(`[${attrs.sort().join(',')}]`);
    if (matched.length > 0) parts.push(`${isDirectParent ? '>' : '^'}${matched.join('')}`);
  }
  return parts.join('|');
}

export function descriptorFromTag(tag: OpenTag): ElementDescriptor {
  let id: string | undefined;
  let classValue = '';
  let anyCharacterRef = false;
  const attributes = new Map<string, string>();
  for (const attr of tag.attributes) {
    if (attr.value.includes('&')) anyCharacterRef = true;
    attributes.set(attr.name, attr.value);
    if (attr.name === 'id') id = attr.value;
    else if (attr.name === 'class') classValue = attr.value;
  }
  const classes = new Set(classValue ? classValue.split(/\s+/).filter(Boolean) : []);
  return { tag: tag.name, classes, id, attributes, anyCharacterRef };
}

function unquoteCssAttr(raw: string): string {
  if (raw.length >= 2) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    if ((first === '"' || first === "'") && last === first) {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

function matchesAttributeStrict(el: ElementDescriptor, attr: CssAttributeMatch): boolean {
  const actual = el.attributes.get(attr.name);
  if (actual === undefined) return false;
  if (attr.operator === undefined || attr.value === undefined) return true;
  if (el.anyCharacterRef) return false;
  const target = unquoteCssAttr(attr.value);
  switch (attr.operator) {
    case '=':
      return actual === target;
    case '~=':
      return target !== '' && !/\s/.test(target) && actual.split(/\s+/).includes(target);
    case '|=':
      return actual === target || actual.startsWith(`${target}-`);
    case '^=':
      return target !== '' && actual.startsWith(target);
    case '$=':
      return target !== '' && actual.endsWith(target);
    case '*=':
      return target !== '' && actual.includes(target);
    default:
      return false;
  }
}

function couldMatchAttribute(el: ElementDescriptor, attr: CssAttributeMatch): boolean {
  const actual = el.attributes.get(attr.name);
  if (actual === undefined) return false;
  if (el.anyCharacterRef) return true;
  if (attr.operator === undefined || attr.value === undefined) return true;
  return matchesAttributeStrict(el, attr);
}

/** True ONLY when `compound` definitely matches `stack[idx]` in static DOM. */
function matchesCompoundStrict(compound: CssCompound, stack: readonly ElementDescriptor[], idx: number): boolean {
  if (compound.pseudoElements.length > 0 || compound.pseudoClasses.length > 0) return false;
  const el = stack[idx];
  for (const tag of compound.elements) {
    if (tag !== '*' && tag.toLowerCase() !== el.tag) return false;
  }
  for (const id of compound.ids) {
    if (el.id !== id) return false;
  }
  if (el.anyCharacterRef && compound.classes.length > 0) return false;
  for (const cls of compound.classes) {
    if (!el.classes.has(cls)) return false;
  }
  for (const attr of compound.attributes) {
    if (!matchesAttributeStrict(el, attr)) return false;
  }
  for (const branches of compound.alternatives) {
    if (!branches.some(branch => matchesSelectorAtStrict(branch, stack, idx))) return false;
  }
  for (const cond of compound.conditions) {
    if (cond.pseudo !== ':not') return false;
    if (cond.selectors.some(sel => couldMatchSelectorAt(sel, stack, idx))) return false;
  }
  return true;
}

/** True ONLY when `selector` definitely matches `stack[idx]` (with only `' '` and `'>'` combinators). */
function matchesSelectorAtStrict(selector: CssSelector, stack: readonly ElementDescriptor[], idx: number): boolean {
  const { compounds, combinators } = selector;
  if (compounds.length === 0 || !combinators.every(c => SUPPORTED_COMBINATORS.has(c))) return false;

  const walk = (compoundIdx: number, stackIdx: number): boolean => {
    if (stackIdx < 0) return false;
    if (!matchesCompoundStrict(compounds[compoundIdx], stack, stackIdx)) return false;
    if (compoundIdx === 0) return true;
    const combinator = combinators[compoundIdx - 1];
    if (combinator === '>') return walk(compoundIdx - 1, stackIdx - 1);
    for (let anc = stackIdx - 1; anc >= 0; anc -= 1) {
      if (walk(compoundIdx - 1, anc)) return true;
    }
    return false;
  };

  return walk(compounds.length - 1, idx);
}

/** Conservatively true whenever `compound` MIGHT match `stack[idx]`. */
function couldMatchCompound(compound: CssCompound, stack: readonly ElementDescriptor[], idx: number): boolean {
  const el = stack[idx];
  for (const tag of compound.elements) {
    if (tag !== '*' && tag.toLowerCase() !== el.tag) return false;
  }
  for (const id of compound.ids) {
    if (el.id !== id) return false;
  }
  if (!el.anyCharacterRef) {
    for (const cls of compound.classes) {
      if (!el.classes.has(cls)) return false;
    }
  }
  for (const attr of compound.attributes) {
    if (!couldMatchAttribute(el, attr)) return false;
  }
  for (const branches of compound.alternatives) {
    if (!branches.some(branch => couldMatchSelectorAt(branch, stack, idx))) return false;
  }
  for (const cond of compound.conditions) {
    if (cond.pseudo === ':has') continue;
    if (cond.pseudo === ':not') {
      if (cond.selectors.every(sel => matchesSelectorAtStrict(sel, stack, idx))) return false;
    }
  }
  return true;
}

/** Conservatively true whenever `selector` MIGHT match `stack[idx]` in any DOM/pseudo state. */
function couldMatchSelectorAt(selector: CssSelector, stack: readonly ElementDescriptor[], idx: number): boolean {
  const { compounds, combinators } = selector;
  if (compounds.length === 0) return true;

  const walk = (compoundIdx: number, stackIdx: number): boolean => {
    if (stackIdx < 0) return false;
    if (!couldMatchCompound(compounds[compoundIdx], stack, stackIdx)) return false;
    if (compoundIdx === 0) return true;
    const combinator = combinators[compoundIdx - 1];
    if (combinator === '>') return walk(compoundIdx - 1, stackIdx - 1);
    if (combinator === '+') {
      // Previous sibling could be any sibling at depth `stackIdx`; conservatively assume sibling matches.
      return true;
    }
    if (combinator === '~') {
      return true;
    }
    for (let anc = stackIdx - 1; anc >= 0; anc -= 1) {
      if (walk(compoundIdx - 1, anc)) return true;
    }
    return false;
  };

  return walk(compounds.length - 1, idx);
}

function collectCandidateRules(el: ElementDescriptor, bucket: ShowHideBucket): IndexedRule[] {
  const out: IndexedRule[] = [...bucket.universal];
  if (el.id) {
    const list = bucket.byId.get(el.id);
    if (list) out.push(...list);
  }
  if (el.anyCharacterRef) {
    for (const list of bucket.byClass.values()) out.push(...list);
  } else {
    for (const cls of el.classes) {
      const list = bucket.byClass.get(cls);
      if (list) out.push(...list);
    }
  }
  for (const attr of el.attributes.keys()) {
    const list = bucket.byAttr.get(attr);
    if (list) out.push(...list);
  }
  const tagList = bucket.byTag.get(el.tag);
  if (tagList) out.push(...tagList);
  return out;
}

function hasInlineDisplayOrAll(el: ElementDescriptor): boolean {
  const style = el.attributes.get('style');
  if (!style) return false;
  const lower = style.toLowerCase();
  return lower.includes('display') || lower.includes('all');
}

function isProvablyHidden(stack: readonly ElementDescriptor[], index: DisplayPruningIndex): boolean {
  const idx = stack.length - 1;
  const el = stack[idx];
  if (hasInlineDisplayOrAll(el) || el.anyCharacterRef) return false;

  const hideCandidates = collectCandidateRules(el, {
    byId: index.hideById,
    byClass: index.hideByClass,
    byAttr: index.hideByAttr,
    byTag: index.hideByTag,
    universal: index.hideUniversal
  });
  let strictlyHidden = false;
  for (const rule of hideCandidates) {
    if (matchesSelectorAtStrict(rule.selector, stack, idx)) {
      strictlyHidden = true;
      break;
    }
  }
  if (!strictlyHidden) return false;

  const showCandidates = collectCandidateRules(el, {
    byId: index.showById,
    byClass: index.showByClass,
    byAttr: index.showByAttr,
    byTag: index.showByTag,
    universal: index.showUniversal
  });
  for (const rule of showCandidates) {
    if (couldMatchSelectorAt(rule.selector, stack, idx)) {
      return false;
    }
  }
  return true;
}

function isVoidOrSelfClosing(tag: OpenTag): boolean {
  return tag.selfClosing || VOID_ELEMENTS.has(tag.name);
}

function subtreeContainsSection(tokens: readonly MarkupToken[], openIdx: number, closeIdx: number): boolean {
  for (let k = openIdx; k < closeIdx; k += 1) {
    const inner = tokens[k];
    if (inner.kind === 'open' && inner.attributes.some(attr => attr.name === 'data-blueprint-section')) {
      return true;
    }
  }
  return false;
}

/** Removes subtrees provably forced to `display: none` under `ancestorStack`. */
export function pruneHiddenSubtrees(
  fragment: string,
  index: DisplayPruningIndex,
  ancestorStack: readonly ElementDescriptor[]
): { fragment: string; ancestorByUseIndex: ReadonlyArray<readonly ElementDescriptor[]> } {
  const ancestorByUseIndex: Array<readonly ElementDescriptor[]> = [];
  if (index.unsafe) {
    const tokens = listMarkupTokens(fragment);
    const stack: ElementDescriptor[] = [...ancestorStack];
    const baseLength = ancestorStack.length;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.kind === 'close') {
        for (let pos = stack.length - 1; pos >= baseLength; pos -= 1) {
          if (stack[pos].tag === token.name) {
            stack.length = pos;
            break;
          }
        }
        continue;
      }
      if (token.kind !== 'open') continue;
      if (token.name === 'blueprint-use') {
        ancestorByUseIndex.push(stack.slice());
        const closeIdx = elementCloseIndex(tokens, i);
        if (closeIdx !== -1) i = closeIdx;
        continue;
      }
      if (!isVoidOrSelfClosing(token)) stack.push(descriptorFromTag(token));
    }
    return { fragment, ancestorByUseIndex };
  }

  const tokens: readonly MarkupToken[] = listMarkupTokens(fragment);
  const stack: ElementDescriptor[] = [...ancestorStack];
  const baseLength = ancestorStack.length;
  const edits: MarkupEdit[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === 'close') {
      for (let pos = stack.length - 1; pos >= baseLength; pos -= 1) {
        if (stack[pos].tag === token.name) {
          stack.length = pos;
          break;
        }
      }
      continue;
    }
    if (token.kind !== 'open') continue;

    if (token.name === 'blueprint-use') {
      ancestorByUseIndex.push(stack.slice());
      const closeIdx = elementCloseIndex(tokens, i);
      if (closeIdx !== -1) i = closeIdx;
      continue;
    }

    const descriptor = descriptorFromTag(token);
    const isRootOfFragment = stack.length === baseLength;
    const isVoid = isVoidOrSelfClosing(token);

    if (!isRootOfFragment && !isVoid) {
      stack.push(descriptor);
      if (isProvablyHidden(stack, index)) {
        const closeIdx = elementCloseIndex(tokens, i);
        if (closeIdx !== -1 && !subtreeContainsSection(tokens, i, closeIdx)) {
          edits.push({ start: token.start, end: tokens[closeIdx].end, text: '' });
          stack.pop();
          i = closeIdx;
          continue;
        }
      }
      stack.pop();
    }

    if (!isVoid) {
      stack.push(descriptor);
    }
  }

  if (edits.length === 0) return { fragment, ancestorByUseIndex };
  return { fragment: applyMarkupEdits(fragment, edits), ancestorByUseIndex };
}
