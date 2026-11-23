import type { AtlasSlot } from './atlas';
import { Shelves } from './shelves';
import type { GpuRect } from './spatial-grid';

const PAGE_NODE_GAP = 4;

export interface GpuTile {
  readonly slot: AtlasSlot;
  readonly rect: GpuRect;
  readonly scale: number;
  readonly column: number;
  readonly row: number;
  stale: boolean;
}

export interface GpuScreenNode {
  readonly id: string;
  readonly frameType: 'mobile' | 'desktop';
  readonly host: HTMLElement;
  readonly surfaceElement: HTMLElement;
  rect: GpuRect;
  cornerRadius: number;
  page: GpuPage;
  pageX: number;
  pageY: number;
  solo: boolean;
  drawableDirty: boolean;
  wholeStale: boolean;
  targetScale: number;
  slotScale: number;
  slot: AtlasSlot | null;
  thumb: AtlasSlot | null;
  thumbAt: number;
  wholeDrawnAt: number;
  changedAt: number;
  priority: number;
  preview: AtlasSlot | null;
  previewRect: GpuRect | null;
  previewScale: number;
  previewTarget: GpuRect | null;
  previewTargetScale: number;
  tiles: GpuTile[];
  beforeSurfaceElement: HTMLElement | null;
  beforePage: GpuPage | null;
  beforePageX: number;
  beforePageY: number;
  beforeSlot: AtlasSlot | null;
  beforeDirty: boolean;
  compareMode: 'none' | 'before' | 'after' | 'wipe' | 'reveal';
  wipeRatio: number;
}

/** One `2048x2048` macro container inside `<canvas content="drawable">` parked via `content-visibility: hidden` when idle. */
export class GpuPage {
  readonly element: HTMLDivElement;
  readonly width: number;
  readonly height: number;
  drawable = false;
  promotedFrame = -1;
  wholeSlot: AtlasSlot | null = null;
  private readonly shelves: Shelves;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.shelves = new Shelves(width + PAGE_NODE_GAP, height + PAGE_NODE_GAP, 1.25);
    this.element = document.createElement('div');
    this.element.dataset.blueprintGpuPage = '';
    Object.assign(this.element.style, {
      position: 'relative',
      width: `${width}px`,
      height: `${height}px`,
      marginBottom: `${-height}px`,
      contain: 'strict',
      overflow: 'hidden',
      contentVisibility: 'hidden',
      pointerEvents: 'none'
    });
  }

  place(width: number, height: number): { page: GpuPage; x: number; y: number } | null {
    const at = this.shelves.place(Math.ceil(width) + PAGE_NODE_GAP, Math.ceil(height) + PAGE_NODE_GAP);
    return at ? { page: this, x: at.x, y: at.y } : null;
  }

  setDrawable(drawable: boolean, frame: number): void {
    if (this.drawable === drawable) return;
    this.drawable = drawable;
    if (drawable) {
      this.promotedFrame = frame;
      this.element.style.contentVisibility = '';
      this.element.setAttribute('drawable', '');
    } else {
      this.element.removeAttribute('drawable');
      this.element.style.contentVisibility = 'hidden';
    }
  }
}

/** Packs screen Shadow DOM hosts into macro-pages and lifts zoomed screens into solo pages cleanly. */
export class GpuPages {
  private readonly members = new Map<GpuPage, Set<GpuScreenNode>>();
  private open: GpuPage | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly pageSize: number
  ) {}

  get size(): number {
    return this.members.size;
  }

  all(): IterableIterator<GpuPage> {
    return this.members.keys();
  }

  has(page: GpuPage): boolean {
    return this.members.has(page);
  }

  nodesOf(page: GpuPage): Set<GpuScreenNode> {
    return this.members.get(page) ?? new Set();
  }

  placeElement(element: HTMLElement, width: number, height: number): { page: GpuPage; x: number; y: number } {
    let slot = this.open?.place(width, height) ?? null;
    if (!slot) {
      const page = this.newPage(Math.max(this.pageSize, Math.ceil(width)), Math.max(this.pageSize, Math.ceil(height)));
      if (page.width === this.pageSize && page.height === this.pageSize) {
        this.open = page;
      }
      slot = page.place(width, height)!;
    }
    Object.assign(element.style, {
      position: 'absolute',
      left: `${slot.x}px`,
      top: `${slot.y}px`,
      width: `${width}px`,
      height: `${height}px`
    });
    slot.page.element.append(element);
    return slot;
  }

  join(node: GpuScreenNode): void {
    this.members.get(node.page)?.add(node);
  }

  releaseBefore(node: GpuScreenNode): void {
    if (node.beforeSurfaceElement) {
      node.beforeSurfaceElement.remove();
      node.beforeSurfaceElement = null;
    }
    if (node.beforePage) {
      const beforeMembers = this.members.get(node.beforePage);
      if (beforeMembers && beforeMembers.size === 0 && node.beforePage !== this.open) {
        this.dropPage(node.beforePage);
      }
      node.beforePage = null;
    }
    node.beforeSlot = null;
  }

  release(node: GpuScreenNode): void {
    const members = this.members.get(node.page);
    if (members) {
      members.delete(node);
      if (members.size === 0 && node.page !== this.open) {
        this.dropPage(node.page);
      }
    }
    this.releaseBefore(node);
  }

  lift(node: GpuScreenNode): GpuPage {
    const previous = node.page;
    const page = this.newPage(Math.ceil(node.rect.width), Math.ceil(node.rect.height));
    page.place(node.rect.width, node.rect.height);
    const parent = page.element as HTMLElement & { moveBefore?: (child: Node, ref: Node | null) => void };
    if (typeof parent.moveBefore === 'function') {
      parent.moveBefore(node.surfaceElement, null);
    } else {
      parent.append(node.surfaceElement);
    }
    node.surfaceElement.style.left = '0px';
    node.surfaceElement.style.top = '0px';
    this.members.get(previous)?.delete(node);
    node.page = page;
    node.pageX = 0;
    node.pageY = 0;
    node.solo = true;
    this.join(node);
    if ((this.members.get(previous)?.size ?? 0) === 0 && previous !== this.open) {
      this.dropPage(previous);
    }
    return previous;
  }

  private newPage(width: number, height: number): GpuPage {
    const page = new GpuPage(width, height);
    this.members.set(page, new Set());
    this.canvas.append(page.element);
    return page;
  }

  private dropPage(page: GpuPage): void {
    this.members.delete(page);
    page.element.remove();
    if (this.open === page) this.open = null;
  }
}
