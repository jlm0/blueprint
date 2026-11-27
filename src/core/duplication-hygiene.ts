import { boundaryId } from './address';
import { attributeWithValue, elementCloseIndex, isVoidHtmlTag, listMarkupTokens } from './markup';

const MIN_TOTAL_NODES = 6;
const MIN_DEPTH = 3;
const MIN_RAW_HTML_NODES = 4;
const MIN_SCREEN_FAMILIES = 3;

export interface DuplicationHygieneScreen {
  id: string;
  name: string;
  page?: string;
  framePresetId: string;
  prototype: { source: string };
}

export interface DuplicationHygieneBundle {
  manifest: { project: { id: string } };
  screens: { screens: readonly DuplicationHygieneScreen[] };
  prototypeSourceContents: Readonly<Record<string, string>>;
}

export interface DuplicationHygieneAdvisory {
  boundaryId: string;
  kind: 'screen';
  localId: string;
  rule: 'repeated-screen-markup';
  location: string;
  subject: string;
  count: number;
  total: number;
  message: string;
}

interface MarkupNode {
  tagName: string;
  signature: string;
  totalNodes: number;
  depth: number;
  rawHtmlNodes: number;
  children: MarkupNode[];
}

interface SubtreeOccurrence {
  screen: DuplicationHygieneScreen;
  sourceRef: string;
  familyId: number;
  node: MarkupNode;
}

/**
 * Flags structurally identical raw-HTML subtrees repeated across 3+ distinct canonical
 * screen families so recurring layout blocks can be promoted into components.
 */
export function collectDuplicationHygiene(bundle: DuplicationHygieneBundle): DuplicationHygieneAdvisory[] {
  const screens = bundle.screens.screens;
  const projectId = bundle.manifest.project.id;
  const sources = bundle.prototypeSourceContents;
  const familyIds = assignScreenFamilies(screens);
  const bySignature = new Map<string, SubtreeOccurrence[]>();

  screens.forEach((screen, index) => {
    const sourceRef = screen.prototype.source;
    const html = sources[sourceRef];
    if (!html) return;
    for (const root of parseMarkupTree(html)) {
      collectCandidates(root, true, screen, sourceRef, familyIds[index], bySignature);
    }
  });

  const repeated = [...bySignature.entries()]
    .sort(([, left], [, right]) => (
      right[0].node.totalNodes - left[0].node.totalNodes ||
      left[0].node.signature.localeCompare(right[0].node.signature)
    ));

  const covered = new Set<MarkupNode>();
  const advisories: DuplicationHygieneAdvisory[] = [];

  for (const [, occurrences] of repeated) {
    const active = occurrences.filter(occurrence => !covered.has(occurrence.node));
    const familyCount = countDistinctFamilies(active);
    if (familyCount < MIN_SCREEN_FAMILIES) continue;

    const first = active[0];
    const screenIds = [...new Set(active.map(occurrence => occurrence.screen.id))];
    advisories.push({
      boundaryId: boundaryId(projectId, 'screen', first.screen.id),
      kind: 'screen',
      localId: first.screen.id,
      rule: 'repeated-screen-markup',
      location: first.sourceRef,
      subject: `<${first.node.tagName}> (${first.node.totalNodes} nodes)`,
      count: familyCount,
      total: first.node.totalNodes,
      message:
        `Markup block <${first.node.tagName}> (${first.node.totalNodes} nodes) repeats across ${familyCount} screen families (${screenIds.join(', ')}). ` +
        `Extract the repeated structure into a reusable component in components.json and place it with <blueprint-use>.`
    });
    for (const occurrence of active) {
      markCoveredSubtree(occurrence.node, covered);
    }
  }

  return advisories;
}

function assignScreenFamilies(screens: readonly DuplicationHygieneScreen[]): number[] {
  const parent = screens.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };

  const normalized = screens.map(screen => ({
    page: (screen.page ?? '').trim().toLowerCase(),
    name: screen.name.trim().toLowerCase(),
    framePresetId: screen.framePresetId.trim().toLowerCase()
  }));

  for (const [i, left] of normalized.entries()) {
    for (let j = i + 1; j < normalized.length; j += 1) {
      const right = normalized[j];
      if (left.page !== right.page) continue;
      if (left.name === right.name || (left.page !== '' && left.framePresetId !== right.framePresetId)) {
        parent[find(j)] = find(i);
      }
    }
  }

  return screens.map((_, index) => find(index));
}

function parseMarkupTree(html: string): MarkupNode[] {
  const tokens = listMarkupTokens(html);
  const stack: Array<{ tagName: string; children: MarkupNode[] }> = [];
  const roots: MarkupNode[] = [];

  const attach = (node: MarkupNode): void => {
    const current = stack.at(-1);
    if (current) current.children.push(node);
    else roots.push(node);
  };

  const closeFrame = (frame: { tagName: string; children: MarkupNode[] }): void => {
    const { children } = frame;
    const totalNodes = 1 + children.reduce((sum, child) => sum + child.totalNodes, 0);
    const depth = 1 + children.reduce((max, child) => Math.max(max, child.depth), 0);
    const rawHtmlNodes = 1 + children.reduce((sum, child) => sum + child.rawHtmlNodes, 0);
    const signature = children.length === 0 ? frame.tagName : `${frame.tagName}(${children.map(child => child.signature).join(',')})`;
    attach({ tagName: frame.tagName, signature, totalNodes, depth, rawHtmlNodes, children });
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    switch (token.kind) {
      case 'open': {
        if (token.name === 'blueprint-use') {
          const kind = attributeWithValue(token, 'kind')?.value ?? '';
          const ref = attributeWithValue(token, 'ref')?.value ?? '';
          attach({ tagName: token.name, signature: `use:${kind}:${ref}`, totalNodes: 1, depth: 1, rawHtmlNodes: 0, children: [] });
          const closeIndex = elementCloseIndex(tokens, index);
          if (closeIndex !== -1) index = closeIndex;
          break;
        }
        if (token.name === 'svg') {
          attach({ tagName: token.name, signature: 'svg', totalNodes: 1, depth: 1, rawHtmlNodes: 0, children: [] });
          const closeIndex = elementCloseIndex(tokens, index);
          if (closeIndex !== -1) index = closeIndex;
          break;
        }
        if (token.selfClosing || isVoidHtmlTag(token.name)) {
          attach({ tagName: token.name, signature: token.name, totalNodes: 1, depth: 1, rawHtmlNodes: 1, children: [] });
          break;
        }
        stack.push({ tagName: token.name, children: [] });
        break;
      }
      case 'close': {
        let matchIndex = -1;
        for (let cursor = stack.length - 1; cursor >= 0; cursor -= 1) {
          if (stack[cursor].tagName === token.name) {
            matchIndex = cursor;
            break;
          }
        }
        if (matchIndex !== -1) {
          while (stack.length > matchIndex) {
            closeFrame(stack.pop()!);
          }
        }
        break;
      }
    }
  }

  while (stack.length > 0) {
    closeFrame(stack.pop()!);
  }
  return roots;
}

function collectCandidates(
  node: MarkupNode,
  isRoot: boolean,
  screen: DuplicationHygieneScreen,
  sourceRef: string,
  familyId: number,
  bySignature: Map<string, SubtreeOccurrence[]>
): void {
  if (
    !isRoot &&
    node.totalNodes >= MIN_TOTAL_NODES &&
    node.depth >= MIN_DEPTH &&
    node.rawHtmlNodes >= MIN_RAW_HTML_NODES &&
    !node.children.every(child => child.signature === node.children[0].signature)
  ) {
    const list = bySignature.get(node.signature) ?? [];
    list.push({ screen, sourceRef, familyId, node });
    bySignature.set(node.signature, list);
  }
  for (const child of node.children) {
    collectCandidates(child, false, screen, sourceRef, familyId, bySignature);
  }
}

function countDistinctFamilies(occurrences: readonly SubtreeOccurrence[]): number {
  return new Set(occurrences.map(occurrence => occurrence.familyId)).size;
}

function markCoveredSubtree(node: MarkupNode, covered: Set<MarkupNode>): void {
  covered.add(node);
  for (const child of node.children) {
    markCoveredSubtree(child, covered);
  }
}
