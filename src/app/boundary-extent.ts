export interface BoundaryExtent {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface BoundaryHit {
  boundaryId: string;
  instance: number;
  extent?: BoundaryExtent;
}

export interface BoundaryRegion {
  readonly boundaryId: string;
  readonly kind: 'primitive' | 'component' | 'screen';
  readonly localId: string;
  readonly label: string;
  readonly instance: number;
  readonly extent: BoundaryExtent;
  readonly depth: number;
  readonly parentBoundaryId?: string;
}

export type BoundaryRoot = Document | ShadowRoot;

interface CoordinateSpace {
  readonly originX: number;
  readonly originY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly stopAt: Element | null;
  readonly initialClip: BoundaryExtent;
}

const boundaryAttributes = ['data-blueprint-boundary-id', 'data-blueprint-section-boundary-id'] as const;

function isShadowRoot(root: BoundaryRoot): root is ShadowRoot {
  return !('defaultView' in root);
}

function boundaryView(root: BoundaryRoot): Window | null {
  if (isShadowRoot(root)) {
    return root.host.ownerDocument?.defaultView ?? null;
  }
  return root.defaultView;
}

function coordinateSpaceForRoot(root: BoundaryRoot, view: Window): CoordinateSpace {
  if (!isShadowRoot(root)) {
    return {
      originX: 0,
      originY: 0,
      scaleX: 1,
      scaleY: 1,
      stopAt: null,
      initialClip: viewportExtent(view)
    };
  }
  const container = root.querySelector<HTMLElement>('.bp-shadow-root') ?? root.host;
  const rect = container.getBoundingClientRect();
  const logicalWidth = container instanceof HTMLElement && container.offsetWidth > 0 ? container.offsetWidth : rect.width;
  const logicalHeight = container instanceof HTMLElement && container.offsetHeight > 0 ? container.offsetHeight : rect.height;
  const scaleX = logicalWidth > 0 && rect.width > 0 ? rect.width / logicalWidth : 1;
  const scaleY = logicalHeight > 0 && rect.height > 0 ? rect.height / logicalHeight : scaleX;
  return {
    originX: rect.left,
    originY: rect.top,
    scaleX,
    scaleY,
    stopAt: container.parentElement,
    initialClip: { left: 0, top: 0, right: Math.max(logicalWidth, 1), bottom: Math.max(logicalHeight, 1) }
  };
}

export function measureBoundaryExtents(root: BoundaryRoot, boundaryIds: ReadonlySet<string>): BoundaryExtent[] {
  const view = boundaryView(root);
  if (!view) return [];
  const space = coordinateSpaceForRoot(root, view);
  return boundaryElements(root)
    .filter(element => boundaryAttributes.some(attribute => boundaryIds.has(element.getAttribute(attribute) ?? '')))
    .map(element => measureElementExtentWithSpace(element, view, space))
    .filter((extent): extent is BoundaryExtent => extent !== undefined);
}

export function boundaryHitsAtPoint(root: BoundaryRoot, x: number, y: number): BoundaryHit[] {
  const view = boundaryView(root);
  if (!view) return [];
  if (isShadowRoot(root)) {
    const regions = hitTestBoundaryRegions(extractBoundaryRegions(root), x, y);
    return regions.map(region => ({ boundaryId: region.boundaryId, instance: region.instance, extent: region.extent }));
  }
  const hits: BoundaryHit[] = [];
  for (let element = root.elementFromPoint(x, y); element; element = element.parentElement) {
    for (const attribute of boundaryAttributes) {
      const boundaryId = element.getAttribute(attribute);
      if (!boundaryId) continue;
      hits.push({
        boundaryId,
        instance: boundaryInstances(root, boundaryId).indexOf(element),
        extent: measureElementExtent(element, view)
      });
    }
  }
  return hits;
}

export function measureBoundaryInstance(root: BoundaryRoot, boundaryId: string, instance: number): BoundaryExtent | undefined {
  const view = boundaryView(root);
  const element = boundaryInstances(root, boundaryId)[instance];
  if (!view || !element) return undefined;
  return measureElementExtentWithSpace(element, view, coordinateSpaceForRoot(root, view));
}

function boundaryInstances(root: BoundaryRoot, boundaryId: string): Element[] {
  return boundaryElements(root)
    .filter(element => boundaryAttributes.some(attribute => element.getAttribute(attribute) === boundaryId));
}

function boundaryElements(root: BoundaryRoot): Element[] {
  return [...root.querySelectorAll(boundaryAttributes.map(attribute => `[${attribute}]`).join(', '))];
}

function parseBoundaryDescriptor(boundaryId: string): { kind: 'primitive' | 'component' | 'screen'; localId: string } {
  const parts = boundaryId.split('/');
  const kind = parts[1];
  const localId = parts.slice(2).join('/');
  if ((kind === 'primitive' || kind === 'component' || kind === 'screen') && localId) {
    return { kind, localId };
  }
  return { kind: 'component', localId: localId || boundaryId };
}

/** Extracts unscaled frame-local boundary regions with hierarchy depth and instance counts from a Shadow DOM root. */
export function extractBoundaryRegions(shadow: ShadowRoot): BoundaryRegion[] {
  const view = boundaryView(shadow);
  if (!view) return [];
  const space = coordinateSpaceForRoot(shadow, view);
  const elements = boundaryElements(shadow);
  const instanceCounts = new Map<string, number>();
  const depthByElement = new Map<Element, { id: string; depth: number }>();
  const regions: BoundaryRegion[] = [];

  for (const element of elements) {
    let parentBoundaryId: string | undefined;
    let depth = 0;
    for (let cursor = element.parentElement; cursor && cursor !== space.stopAt; cursor = cursor.parentElement) {
      const known = depthByElement.get(cursor);
      if (known) {
        parentBoundaryId = known.id;
        depth = known.depth + 1;
        break;
      }
      const ancestorAttr = cursor.getAttribute('data-blueprint-boundary-id') ?? cursor.getAttribute('data-blueprint-section-boundary-id');
      if (ancestorAttr) {
        parentBoundaryId = ancestorAttr;
        depth += 1;
      }
    }
    const extent = measureElementExtentWithSpace(element, view, space);
    for (const attribute of boundaryAttributes) {
      const boundaryId = element.getAttribute(attribute);
      if (!boundaryId) continue;
      const instance = instanceCounts.get(boundaryId) ?? 0;
      instanceCounts.set(boundaryId, instance + 1);
      depthByElement.set(element, { id: boundaryId, depth });
      if (!extent) continue;
      const { kind, localId } = parseBoundaryDescriptor(boundaryId);
      const label = element.getAttribute('data-blueprint-boundary-label') ?? localId;
      regions.push({
        boundaryId,
        kind,
        localId,
        label,
        instance,
        extent,
        depth,
        ...(parentBoundaryId ? { parentBoundaryId } : {})
      });
    }
  }
  return regions;
}

/** Returns matching boundary regions at frame-local `(x, y)`, ordered deepest-first with smallest-area tie-breaking. */
export function hitTestBoundaryRegions(regions: readonly BoundaryRegion[], x: number, y: number): BoundaryRegion[] {
  const matches = regions.filter(
    region => x >= region.extent.left && x <= region.extent.right && y >= region.extent.top && y <= region.extent.bottom
  );
  matches.sort((left, right) => {
    if (left.depth !== right.depth) return right.depth - left.depth;
    const leftArea = (left.extent.right - left.extent.left) * (left.extent.bottom - left.extent.top);
    const rightArea = (right.extent.right - right.extent.left) * (right.extent.bottom - right.extent.top);
    return leftArea - rightArea;
  });
  return matches;
}

/** A positioned element escapes each clipper below its containing block, so each frame keeps what a positioned descendant needs to find that block. */
interface ClipFrame {
  childClip: BoundaryExtent | undefined;
  style?: CSSStyleDeclaration;
  parent?: ClipFrame;
  holdsFixed?: boolean;
}

const FIXED_CONTAINER_PROPERTIES = ['transform', 'translate', 'rotate', 'scale', 'perspective', 'filter', 'backdropFilter'] as const;
const FIXED_CONTAINER_CONTAIN = ['layout', 'paint', 'strict', 'content'];
const FIXED_CONTAINER_WILL_CHANGE = ['transform', 'translate', 'rotate', 'scale', 'perspective', 'filter', 'backdrop-filter', 'contain'];

function viewportExtent(view: Window): BoundaryExtent {
  return { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight };
}

function boxOf(element: Element, space: CoordinateSpace): BoundaryExtent {
  const rect = element.getBoundingClientRect();
  return {
    left: (rect.left - space.originX) / space.scaleX,
    top: (rect.top - space.originY) / space.scaleY,
    right: (rect.right - space.originX) / space.scaleX,
    bottom: (rect.bottom - space.originY) / space.scaleY
  };
}

function holdsFixedDescendants(style: CSSStyleDeclaration): boolean {
  return FIXED_CONTAINER_PROPERTIES.some(property => style[property] !== 'none')
    || style.contain.split(' ').some(value => FIXED_CONTAINER_CONTAIN.includes(value))
    || style.willChange.split(/,\s*/).some(value => FIXED_CONTAINER_WILL_CHANGE.includes(value))
    || style.contentVisibility !== 'visible'
    || style.transformStyle === 'preserve-3d';
}

/** The viewport frame has no style and holds every positioned element that no ancestor holds. */
function holdsPositioned(frame: ClipFrame, position: string): boolean {
  if (!frame.style) return true;
  if (position === 'absolute' && frame.style.position !== 'static') return true;
  frame.holdsFixed ??= holdsFixedDescendants(frame.style);
  return frame.holdsFixed;
}

function clipOf(style: CSSStyleDeclaration, frame: ClipFrame): BoundaryExtent | undefined {
  const { position } = style;
  if (position !== 'absolute' && position !== 'fixed') return frame.childClip;
  let container = frame;
  while (container.parent && !holdsPositioned(container, position)) container = container.parent;
  return container.childClip;
}

function clipToOverflow(clip: BoundaryExtent, style: CSSStyleDeclaration, readBox: () => BoundaryExtent): BoundaryExtent | undefined {
  const clipsX = style.overflowX !== 'visible';
  const clipsY = style.overflowY !== 'visible';
  if (!clipsX && !clipsY) return clip;
  const box = readBox();
  return nonEmpty({
    left: clipsX ? Math.max(box.left, clip.left) : clip.left,
    top: clipsY ? Math.max(box.top, clip.top) : clip.top,
    right: clipsX ? Math.min(box.right, clip.right) : clip.right,
    bottom: clipsY ? Math.min(box.bottom, clip.bottom) : clip.bottom
  });
}

function frameForChildren(style: CSSStyleDeclaration, clip: BoundaryExtent | undefined, frame: ClipFrame, readBox: () => BoundaryExtent): ClipFrame {
  if (style.display === 'contents') return frame;
  return { childClip: clip && clipToOverflow(clip, style, readBox), style, parent: frame };
}

/** Each ancestor clips by the rule that `extentWithin` applies to descendants, so a boundary measures what its parent measures for it. */
export function measureElementExtent(element: Element, view: Window, shadowRoot?: ShadowRoot): BoundaryExtent | undefined {
  const space: CoordinateSpace = shadowRoot
    ? coordinateSpaceForRoot(shadowRoot, view)
    : { originX: 0, originY: 0, scaleX: 1, scaleY: 1, stopAt: null, initialClip: viewportExtent(view) };
  return measureElementExtentWithSpace(element, view, space);
}

function measureElementExtentWithSpace(element: Element, view: Window, space: CoordinateSpace): BoundaryExtent | undefined {
  const ancestors: Element[] = [];
  for (let ancestor = element.parentElement; ancestor && ancestor !== space.stopAt; ancestor = ancestor.parentElement) {
    ancestors.unshift(ancestor);
  }
  let frame: ClipFrame = { childClip: space.initialClip };
  for (const ancestor of ancestors) {
    const style = view.getComputedStyle(ancestor);
    frame = frameForChildren(style, clipOf(style, frame), frame, () => boxOf(ancestor, space));
  }
  return extentWithin(element, view, frame, space);
}

function extentWithin(element: Element, view: Window, frame: ClipFrame, space: CoordinateSpace): BoundaryExtent | undefined {
  const style = view.getComputedStyle(element);
  if (style.display === 'none') return undefined;
  const box = boxOf(element, space);
  const clip = clipOf(style, frame);
  const generatesBox = style.display !== 'contents' && box.right > box.left && box.bottom > box.top;
  let extent = clip && generatesBox && style.visibility !== 'hidden' ? intersectExtents(box, clip) : undefined;
  const childFrame = frameForChildren(style, clip, frame, () => box);
  for (const child of element.children) {
    extent = unionExtents(extent, extentWithin(child, view, childFrame, space));
  }
  return extent;
}

function intersectExtents(extent: BoundaryExtent, clip: BoundaryExtent): BoundaryExtent | undefined {
  return nonEmpty({
    left: Math.max(extent.left, clip.left),
    top: Math.max(extent.top, clip.top),
    right: Math.min(extent.right, clip.right),
    bottom: Math.min(extent.bottom, clip.bottom)
  });
}

function nonEmpty(extent: BoundaryExtent): BoundaryExtent | undefined {
  return extent.right > extent.left && extent.bottom > extent.top ? extent : undefined;
}

function unionExtents(left: BoundaryExtent | undefined, right: BoundaryExtent | undefined): BoundaryExtent | undefined {
  if (!left) return right;
  if (!right) return left;
  return {
    left: Math.min(left.left, right.left),
    top: Math.min(left.top, right.top),
    right: Math.max(left.right, right.right),
    bottom: Math.max(left.bottom, right.bottom)
  };
}
