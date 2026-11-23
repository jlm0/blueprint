import type { Atlas, AtlasSlot } from './atlas';
import type { GpuPage, GpuPages, GpuScreenNode } from './pages';
import { type GpuRect, intersectRects, rectContains, rectsIntersect } from './spatial-grid';

export const THUMBNAIL_SCALE = 1 / 16;
const DISCRETE_TIERS = [THUMBNAIL_SCALE, 1 / 4, 1 / 2, 1, 2] as const;
const MAX_RASTER_SCALE = 2;
const MAX_DETAIL_SCALE = 64;
const TILE_PIXELS = 512;
const MAX_OVERSAMPLING = 4;

const NEED_MISSING = 0;
const NEED_DIRTY = 1;
const NEED_BLURRY = 2;
const NEED_OVERSAMPLED = 3;

export interface TileJob {
  readonly node: GpuScreenNode;
  readonly rect: GpuRect;
  readonly scale: number;
  readonly column: number;
  readonly row: number;
  readonly priority: number;
}

export interface PagePlan {
  readonly page: GpuPage;
  readonly nodes: GpuScreenNode[];
  readonly beforeNodes: GpuScreenNode[];
  readonly previews: GpuScreenNode[];
  readonly tiles: TileJob[];
  priority: number;
}

export interface RasterBudget {
  readonly calls: number;
  readonly pixels: number;
  readonly ms: number;
}

export interface RasterizeStats {
  readonly pending: number;
  readonly rasterized: number;
  readonly calls: number;
  readonly hadDrawFailure: boolean;
}

/** Picks the smallest discrete resolution tier (1/16, 1/4, 1x, 2x) covering `deviceScale`. */
export function selectTierScale(deviceScale: number): number {
  for (const tier of DISCRETE_TIERS) {
    if (tier >= deviceScale * 0.9) return tier;
  }
  return MAX_RASTER_SCALE;
}

function texelExtent(cssLength: number, scale: number): number {
  return Math.max(1, Math.ceil(cssLength * scale));
}

function centerDistance(rect: GpuRect, view: GpuRect): number {
  const rx = rect.x + rect.width * 0.5;
  const ry = rect.y + rect.height * 0.5;
  const vx = view.x + view.width * 0.5;
  const vy = view.y + view.height * 0.5;
  return Math.hypot(rx - vx, ry - vy);
}

export function isCurrentTile(tile: { readonly scale: number }, detailScale: number): boolean {
  return Math.abs(tile.scale - detailScale) <= detailScale * 0.05;
}

/** Plans per-frame GPU snapshot upgrades, 512px solo deep-zoom tiles, Before comparison slots, and LRU retention. */
export class Planner {
  detailScale = 1;
  view: GpuRect = { x: 0, y: 0, width: 0, height: 0 };
  readonly visible: GpuScreenNode[] = [];
  readonly allNodes = new Set<GpuScreenNode>();
  readonly plans = new Map<GpuPage, PagePlan>();
  ordered: PagePlan[] = [];
  needs = [0, 0, 0, 0];

  constructor(
    private readonly atlas: Atlas,
    private readonly lift: (node: GpuScreenNode) => void
  ) {}

  plan(nodes: Iterable<GpuScreenNode>, view: GpuRect, zoom: number, dpr: number, moving: boolean): void {
    const atlasSize = this.atlas.size;
    const deviceScale = Math.max(THUMBNAIL_SCALE, zoom * dpr);
    const desiredTier = selectTierScale(deviceScale);
    this.detailScale = Math.min(deviceScale, MAX_DETAIL_SCALE);
    this.view = view;
    this.visible.length = 0;
    this.allNodes.clear();
    this.plans.clear();
    this.needs = [0, 0, 0, 0];

    for (const node of nodes) {
      this.allNodes.add(node);
      if (!rectsIntersect(node.rect, view)) continue;
      this.visible.push(node);

      const scale = Math.min(
        desiredTier,
        MAX_RASTER_SCALE,
        (atlasSize - 2) / Math.max(1, node.rect.width),
        (atlasSize - 2) / Math.max(1, node.rect.height)
      );
      const thumbnailEnough = scale <= THUMBNAIL_SCALE;
      if (thumbnailEnough && this.atlas.isValid(node.thumb) && !node.drawableDirty && !node.wholeStale) {
        node.slot = node.thumb;
        node.slotScale = THUMBNAIL_SCALE;
      }

      const deep = deviceScale > MAX_RASTER_SCALE && deviceScale > scale;
      if (deep && !node.solo) this.lift(node);
      const jobs = deep ? this.planDetail(node, view, moving) : [];
      if (!deep) {
        node.preview = null;
        node.tiles.length = 0;
      }

      const valid = this.atlas.isValid(node.slot);
      let need = -1;
      if (!valid) {
        need = this.atlas.isValid(node.thumb) ? NEED_DIRTY : NEED_MISSING;
      } else if (deep) {
        need = node.slotScale < scale / (moving ? 4 : 2) ? NEED_BLURRY : -1;
      } else if (node.drawableDirty || node.wholeStale) {
        need = NEED_DIRTY;
      } else if (node.slotScale < (moving ? scale * 0.25 : scale)) {
        need = NEED_BLURRY;
      } else if (!moving && node.slotScale > scale * MAX_OVERSAMPLING) {
        need = NEED_OVERSAMPLED;
      }

      const needsBefore =
        node.beforeSurfaceElement !== null
        && node.beforePage !== null
        && node.compareMode !== 'none'
        && (node.beforeDirty || !this.atlas.isValid(node.beforeSlot));

      if (need >= 0) this.needs[need] += 1;
      if (need >= 0 || node.previewTarget || jobs.length > 0) {
        node.targetScale = thumbnailEnough ? THUMBNAIL_SCALE : scale;
        node.priority = (need < 0 ? NEED_BLURRY : need) * 1e12 + centerDistance(node.rect, view);
        const pagePlan = this.ensurePlan(node.page, node.priority);
        if (need >= 0) pagePlan.nodes.push(node);
        if (node.previewTarget) pagePlan.previews.push(node);
        pagePlan.tiles.push(...jobs);
      }

      if (needsBefore && node.beforePage) {
        node.targetScale = Math.min(scale, 1);
        const beforePlan = this.ensurePlan(node.beforePage, centerDistance(node.rect, view));
        beforePlan.beforeNodes.push(node);
      }
    }

    for (const plan of this.plans.values()) {
      plan.tiles.sort((left, right) => left.priority - right.priority);
    }
    this.ordered = [...this.plans.values()].sort((left, right) => left.priority - right.priority);
  }

  private ensurePlan(page: GpuPage, priority: number): PagePlan {
    let plan = this.plans.get(page);
    if (!plan) {
      plan = { page, nodes: [], beforeNodes: [], previews: [], tiles: [], priority };
      this.plans.set(page, plan);
    } else {
      plan.priority = Math.min(plan.priority, priority);
    }
    return plan;
  }

  private planDetail(node: GpuScreenNode, view: GpuRect, moving: boolean): TileJob[] {
    const shown = intersectRects(node.rect, view);
    if (!shown) return [];
    node.previewTarget = null;
    node.tiles = node.tiles.filter(tile => this.atlas.isValid(tile.slot));
    if (node.drawableDirty) {
      for (const tile of node.tiles) tile.stale = true;
    }
    if (!this.atlas.isValid(node.preview)) node.preview = null;

    if (moving) {
      const previewScale = Math.max(1, this.detailScale * 0.5);
      const stale = !node.preview
        || node.drawableDirty
        || Math.abs(node.previewScale - previewScale) > previewScale * 0.2
        || !node.previewRect
        || !rectContains(node.previewRect, shown);
      if (stale) {
        const limit = (this.atlas.size - 2) / previewScale;
        const w = Math.min(shown.width, limit);
        const h = Math.min(shown.height, limit);
        node.previewTarget = {
          x: shown.x + (shown.width - w) * 0.5,
          y: shown.y + (shown.height - h) * 0.5,
          width: w,
          height: h
        };
        node.previewTargetScale = previewScale;
      }
      return [];
    }

    const current = node.tiles.filter(tile => isCurrentTile(tile, this.detailScale));
    const size = Math.max(1, Math.floor(TILE_PIXELS / this.detailScale));
    const jobs: TileJob[] = [];
    const firstCol = Math.floor((shown.x - node.rect.x) / size);
    const lastCol = Math.floor((shown.x + shown.width - 1e-6 - node.rect.x) / size);
    const firstRow = Math.floor((shown.y - node.rect.y) / size);
    const lastRow = Math.floor((shown.y + shown.height - 1e-6 - node.rect.y) / size);

    for (let row = firstRow; row <= lastRow; row += 1) {
      for (let col = firstCol; col <= lastCol; col += 1) {
        if (current.some(tile => tile.column === col && tile.row === row)) continue;
        const tileRect = intersectRects(node.rect, {
          x: node.rect.x + col * size,
          y: node.rect.y + row * size,
          width: size,
          height: size
        });
        if (!tileRect) continue;
        jobs.push({
          node,
          rect: tileRect,
          scale: this.detailScale,
          column: col,
          row,
          priority: centerDistance(tileRect, view)
        });
      }
    }
    if (jobs.length === 0) {
      node.tiles = current;
      node.preview = null;
    }
    return jobs;
  }

  *keep(): Iterable<AtlasSlot | null> {
    for (const node of this.visible) {
      yield node.slot;
      if (node.compareMode !== 'none') yield node.beforeSlot;
    }
    for (const node of this.visible) {
      for (const tile of node.tiles) {
        if (isCurrentTile(tile, this.detailScale) && rectsIntersect(tile.rect, this.view)) {
          yield tile.slot;
        }
      }
    }
    for (const node of this.visible) {
      yield node.preview;
      for (const tile of node.tiles) {
        if (rectsIntersect(tile.rect, this.view)) yield tile.slot;
      }
    }
  }

  *keepThumbs(): Iterable<AtlasSlot | null> {
    for (const node of this.allNodes) {
      yield node.thumb;
    }
  }
}

function candidateScales(targetScale: number): number[] {
  const scales = [targetScale];
  for (let i = DISCRETE_TIERS.length - 1; i >= 0; i -= 1) {
    const tier = DISCRETE_TIERS[i];
    if (tier < targetScale - 1e-6) scales.push(tier);
  }
  return scales;
}

/** Rasterizes planned screen pages and regions into the WebGPU texture atlas within per-frame budget. */
export class Rasterizer {
  constructor(
    private readonly device: GPUDevice,
    private readonly atlas: Atlas,
    private readonly budget: RasterBudget
  ) {}

  rasterize(
    ordered: readonly PagePlan[],
    frameNumber: number,
    start: number,
    options?: { skipThumbs?: boolean; maxMs?: number; pages?: GpuPages }
  ): RasterizeStats {
    let calls = 0;
    let pixels = 0;
    let rasterized = 0;
    let pending = 0;
    let hadDrawFailure = false;
    const limitMs = options?.maxMs ?? this.budget.ms;
    const skipThumbs = options?.skipThumbs ?? false;
    const pages = options?.pages;

    const overBudget = (): boolean => (
      calls > 0
      && (calls >= this.budget.calls || pixels >= this.budget.pixels || performance.now() - start >= limitMs)
    );

    for (const plan of ordered) {
      const { page } = plan;
      if (!page.drawable || page.promotedFrame >= frameNumber || overBudget()) {
        pending += plan.nodes.length + plan.beforeNodes.length + plan.previews.length + plan.tiles.length;
        continue;
      }

      const members = pages?.nodesOf(page);
      const scale = plan.nodes.reduce((max, node) => Math.max(max, node.targetScale), 0);
      const neededArea = plan.nodes.reduce((sum, node) => sum + node.rect.width * node.rect.height, 0);
      const wholeFits = Boolean(
        members &&
        members.size > 1 &&
        scale > 0 &&
        page.width * scale <= this.atlas.size / 2 &&
        page.height * scale <= this.atlas.size / 2
      );
      const whole = wholeFits && (plan.nodes.length >= 2 || neededArea >= 0.25 * page.width * page.height);
      const wholeSlot = whole
        ? this.slotFor(
            page.wholeSlot,
            texelExtent(page.width, scale),
            texelExtent(page.height, scale),
            scale === THUMBNAIL_SCALE
          )
        : null;
      if (wholeSlot) page.wholeSlot = wholeSlot;
      if (wholeSlot && !this.draw(page.element, null, wholeSlot)) {
        hadDrawFailure = true;
        pending += plan.nodes.length + plan.beforeNodes.length + plan.previews.length + plan.tiles.length;
        continue;
      }

      if (wholeSlot && members) {
        calls += 1;
        pixels += wholeSlot.width * wholeSlot.height;
        for (const member of members) {
          const part: AtlasSlot = {
            layer: wholeSlot.layer,
            generation: wholeSlot.generation,
            x: wholeSlot.x + member.pageX * scale,
            y: wholeSlot.y + member.pageY * scale,
            width: member.rect.width * scale,
            height: member.rect.height * scale,
            shared: true
          };
          member.slot = part;
          member.slotScale = scale;
          member.drawableDirty = false;
          member.wholeStale = false;
          member.wholeDrawnAt = start;
          if (scale === THUMBNAIL_SCALE) {
            member.thumb = part;
            member.thumbAt = start;
          }
        }
        rasterized += members.size;
      } else {
        for (const node of plan.nodes) {
          if (overBudget()) {
            pending += 1;
            continue;
          }
          const sourceRect: GpuRect = {
            x: node.pageX,
            y: node.pageY,
            width: node.rect.width,
            height: node.rect.height
          };
          for (const nodeScale of candidateScales(node.targetScale)) {
            const isThumb = nodeScale === THUMBNAIL_SCALE;
            const width = texelExtent(node.rect.width, nodeScale);
            const height = texelExtent(node.rect.height, nodeScale);
            const previous = isThumb ? node.thumb : node.slot;
            const slot = this.slotFor(previous, width, height, isThumb);
            if (!slot) continue;
            if (slot === previous && !node.drawableDirty && !node.wholeStale && this.atlas.isValid(slot)) {
              node.slot = slot;
              node.slotScale = nodeScale;
              break;
            }
            if (!this.draw(page.element, sourceRect, slot)) {
              hadDrawFailure = true;
              pending += 1;
              break;
            }
            calls += 1;
            pixels += slot.width * slot.height;
            rasterized += 1;
            node.slot = slot;
            node.slotScale = nodeScale;
            node.drawableDirty = false;
            node.wholeStale = false;
            node.wholeDrawnAt = start;
            if (isThumb) {
              node.thumb = slot;
              node.thumbAt = start;
            } else if (!skipThumbs && !this.atlas.isValid(node.thumb) && !overBudget()) {
              const thumbWidth = texelExtent(node.rect.width, THUMBNAIL_SCALE);
              const thumbHeight = texelExtent(node.rect.height, THUMBNAIL_SCALE);
              const thumbSlot = this.slotFor(node.thumb, thumbWidth, thumbHeight, true);
              if (thumbSlot && this.draw(page.element, sourceRect, thumbSlot)) {
                calls += 1;
                node.thumb = thumbSlot;
                node.thumbAt = start;
              }
            }
            break;
          }
        }
      }

      if (!skipThumbs && members && members.size > 1 && !overBudget()) {
        let missingThumb = false;
        for (const member of members) {
          if (!member.drawableDirty && !this.atlas.isValid(member.thumb)) {
            missingThumb = true;
            break;
          }
        }
        if (missingThumb) {
          const thumbW = texelExtent(page.width, THUMBNAIL_SCALE);
          const thumbH = texelExtent(page.height, THUMBNAIL_SCALE);
          const pageThumbSlot = this.atlas.allocatePinned(thumbW, thumbH);
          if (pageThumbSlot && this.draw(page.element, null, pageThumbSlot)) {
            calls += 1;
            for (const member of members) {
              if (member.drawableDirty || this.atlas.isValid(member.thumb)) continue;
              member.thumb = {
                layer: pageThumbSlot.layer,
                generation: pageThumbSlot.generation,
                x: pageThumbSlot.x + member.pageX * THUMBNAIL_SCALE,
                y: pageThumbSlot.y + member.pageY * THUMBNAIL_SCALE,
                width: member.rect.width * THUMBNAIL_SCALE,
                height: member.rect.height * THUMBNAIL_SCALE,
                shared: true
              };
              member.thumbAt = start;
            }
          }
        }
      }

      for (const node of plan.beforeNodes) {
        if (overBudget()) {
          pending += 1;
          continue;
        }
        const width = texelExtent(node.rect.width, node.targetScale);
        const height = texelExtent(node.rect.height, node.targetScale);
        const slot = this.slotFor(node.beforeSlot, width, height, false);
        if (!slot) continue;
        const sourceRect: GpuRect = {
          x: node.beforePageX,
          y: node.beforePageY,
          width: node.rect.width,
          height: node.rect.height
        };
        if (!this.draw(page.element, sourceRect, slot)) {
          hadDrawFailure = true;
          pending += 1;
          continue;
        }
        calls += 1;
        pixels += slot.width * slot.height;
        rasterized += 1;
        node.beforeSlot = slot;
        node.beforeDirty = false;
      }

      const warm = new Set<number>();
      const drawCrop = (node: GpuScreenNode, worldRect: GpuRect, scale: number, prev: AtlasSlot | null): AtlasSlot | null => {
        if (!warm.has(scale) && overBudget()) return null;
        const slot = this.slotFor(prev, texelExtent(worldRect.width, scale), texelExtent(worldRect.height, scale), false);
        const sourceRect: GpuRect = {
          x: node.pageX + worldRect.x - node.rect.x,
          y: node.pageY + worldRect.y - node.rect.y,
          width: worldRect.width,
          height: worldRect.height
        };
        if (!slot || !this.draw(page.element, sourceRect, slot)) {
          hadDrawFailure = true;
          return null;
        }
        calls += 1;
        warm.add(scale);
        pixels += slot.width * slot.height;
        rasterized += 1;
        return slot;
      };

      for (const node of plan.previews) {
        if (!node.previewTarget) continue;
        const slot = drawCrop(node, node.previewTarget, node.previewTargetScale, node.preview);
        if (!slot) {
          pending += 1;
          continue;
        }
        node.preview = slot;
        node.previewRect = node.previewTarget;
        node.previewScale = node.previewTargetScale;
        node.previewTarget = null;
      }

      let tilesLeft = 0;
      for (const job of plan.tiles) {
        const { node, column, row, scale } = job;
        const oldIdx = node.tiles.findIndex(tile => tile.stale && tile.scale === scale && tile.column === column && tile.row === row);
        const prevSlot = oldIdx >= 0 ? node.tiles[oldIdx].slot : null;
        const slot = node.drawableDirty ? null : drawCrop(node, job.rect, scale, prevSlot);
        if (!slot) {
          tilesLeft += 1;
          continue;
        }
        if (oldIdx >= 0) node.tiles.splice(oldIdx, 1);
        node.tiles.push({ slot, rect: job.rect, scale, column, row, stale: false });
      }
      pending += tilesLeft;

      const done =
        plan.nodes.every(node => !node.drawableDirty && this.atlas.isValid(node.slot))
        && plan.beforeNodes.every(node => !node.beforeDirty && this.atlas.isValid(node.beforeSlot))
        && plan.previews.every(node => node.previewTarget === null)
        && tilesLeft === 0;
      if (done) {
        page.setDrawable(false, frameNumber);
      }
    }

    return { pending, rasterized, calls, hadDrawFailure };
  }

  private slotFor(previous: AtlasSlot | null, width: number, height: number, thumbnail: boolean): AtlasSlot | null {
    if (
      this.atlas.isValid(previous)
      && !previous.shared
      && Number.isInteger(previous.x)
      && Number.isInteger(previous.y)
      && this.atlas.isPinned(previous) === thumbnail
      && previous.width === width
      && previous.height === height
    ) {
      return previous;
    }
    return thumbnail ? this.atlas.allocatePinned(width, height) : this.atlas.allocate(width, height);
  }

  private draw(element: Element, source: GpuRect | null, slot: AtlasSlot): boolean {
    const queue = this.device.queue;
    if (typeof queue.drawElementImageToTexture !== 'function') return false;
    try {
      queue.drawElementImageToTexture(
        source
          ? {
              source: element,
              sourceX: source.x,
              sourceY: source.y,
              sourceWidth: source.width,
              sourceHeight: source.height
            }
          : { source: element },
        {
          texture: this.atlas.texture,
          origin: { x: slot.x, y: slot.y, z: slot.layer },
          size: { width: slot.width, height: slot.height },
          premultipliedAlpha: true
        }
      );
      return true;
    } catch {
      return false;
    }
  }
}
