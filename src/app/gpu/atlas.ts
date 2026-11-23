import { Shelves } from './shelves';

export interface AtlasSlot {
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  generation: number;
  shared?: boolean;
}

interface AtlasLayer {
  shelves: Shelves;
  generation: number;
  lastUsed: number;
  lastAllocated: number;
  lastRecycled: number;
}

const ATLAS_PADDING = 1;

/**
 * Multi-layer WebGPU `2d-array` texture atlas with LRU layer recycling, GPU-to-GPU spare-layer
 * rescue for active snapshots/Before textures, and Layer 0 thumbnail compaction.
 */
export class Atlas {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly size: number;
  readonly layerCount: number;
  private readonly layers: AtlasLayer[];
  private spare: number;
  private pinnedLayer = 0;
  private frame = 0;

  constructor(
    private readonly device: GPUDevice,
    size: number,
    layerCount: number,
    private readonly keep: () => Iterable<AtlasSlot | null>,
    private readonly keepPinned?: () => Iterable<AtlasSlot | null>
  ) {
    this.size = size;
    this.layerCount = Math.max(3, layerCount);
    const usageFlags = typeof GPUTextureUsage !== 'undefined'
      ? GPUTextureUsage
      : { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };
    this.texture = device.createTexture({
      label: 'blueprint gpu atlas',
      size: [size, size, this.layerCount],
      format: 'rgba8unorm',
      usage:
        usageFlags.TEXTURE_BINDING
        | usageFlags.COPY_SRC
        | usageFlags.COPY_DST
        | usageFlags.RENDER_ATTACHMENT
    });
    this.view = this.texture.createView({ dimension: '2d-array' });
    this.layers = Array.from({ length: this.layerCount }, () => ({
      shelves: new Shelves(size, size, 1.5),
      generation: 0,
      lastUsed: -1,
      lastAllocated: -1,
      lastRecycled: -1
    }));
    this.spare = this.layerCount - 1;
  }

  get pinned(): number {
    return this.pinnedLayer;
  }

  get usedLayers(): number {
    return this.layers.filter((layer, index) => index !== this.spare && layer.shelves.filled > 0).length;
  }

  get pinnedFill(): number {
    return this.layers[this.pinnedLayer].shelves.filled / this.size;
  }

  nextFrame(): void {
    this.frame += 1;
  }

  touch(layer: number): void {
    const entry = this.layers[layer];
    if (entry) entry.lastUsed = this.frame;
  }

  isValid(slot: AtlasSlot | null | undefined): slot is AtlasSlot {
    if (!slot) return false;
    const entry = this.layers[slot.layer];
    return entry !== undefined && entry.generation === slot.generation;
  }

  isPinned(slot: AtlasSlot | null | undefined): boolean {
    return slot !== null && slot !== undefined && slot.layer === this.pinnedLayer;
  }

  allocate(width: number, height: number): AtlasSlot | null {
    const w = Math.ceil(width) + ATLAS_PADDING;
    const h = Math.ceil(height) + ATLAS_PADDING;
    if (w > this.size || h > this.size) return null;
    for (let index = 0; index < this.layers.length; index += 1) {
      if (index === this.spare || index === this.pinnedLayer) continue;
      const slot = this.allocateIn(index, w, h);
      if (slot) return slot;
    }

    let stalest = -1;
    for (let index = 0; index < this.layers.length; index += 1) {
      const layer = this.layers[index];
      if (index === this.spare || index === this.pinnedLayer || layer.lastAllocated === this.frame || layer.lastRecycled === this.frame) {
        continue;
      }
      if (layer.lastUsed >= this.frame) continue;
      if (stalest < 0 || layer.lastUsed < this.layers[stalest].lastUsed) stalest = index;
    }
    if (stalest < 0) {
      for (let index = 0; index < this.layers.length; index += 1) {
        const layer = this.layers[index];
        if (index === this.spare || index === this.pinnedLayer || layer.lastAllocated === this.frame || layer.lastRecycled === this.frame) {
          continue;
        }
        if (stalest < 0 || layer.lastUsed < this.layers[stalest].lastUsed) stalest = index;
      }
    }
    if (stalest < 0) return null;
    const target = this.recycle(stalest);
    return this.allocateIn(target, w, h);
  }

  allocatePinned(width: number, height: number): AtlasSlot | null {
    const w = Math.ceil(width) + ATLAS_PADDING;
    const h = Math.ceil(height) + ATLAS_PADDING;
    if (w > this.size || h > this.size) return null;
    const direct = this.allocateIn(this.pinnedLayer, w, h);
    if (direct) return direct;
    if (!this.compactPinned()) return null;
    return this.allocateIn(this.pinnedLayer, w, h);
  }

  /** Compacts live thumbnails from `pinnedLayer` into `spare` via GPU copy so long sessions never wedge Layer 0. */
  compactPinned(): boolean {
    const activeThumbs = this.keepPinned?.();
    if (!activeThumbs) return false;
    const fromIndex = this.pinnedLayer;
    const fromLayer = this.layers[fromIndex];
    const targetIndex = this.spare;
    this.evict(targetIndex);
    const encoder = this.device.createCommandEncoder({ label: 'blueprint pinned compact' });
    let copies = 0;
    const seen = new Set<AtlasSlot>();
    for (const slot of activeThumbs) {
      if (!slot || seen.has(slot) || slot.layer !== fromIndex || slot.generation !== fromLayer.generation) {
        continue;
      }
      seen.add(slot);
      const x0 = Math.floor(slot.x);
      const y0 = Math.floor(slot.y);
      const x1 = Math.min(this.size, Math.ceil(slot.x + slot.width));
      const y1 = Math.min(this.size, Math.ceil(slot.y + slot.height));
      const moved = this.allocateIn(targetIndex, x1 - x0 + ATLAS_PADDING, y1 - y0 + ATLAS_PADDING);
      if (!moved) break;
      encoder.copyTextureToTexture(
        { texture: this.texture, origin: { x: x0, y: y0, z: fromIndex } },
        { texture: this.texture, origin: { x: moved.x, y: moved.y, z: targetIndex } },
        [x1 - x0, y1 - y0, 1]
      );
      copies += 1;
      slot.layer = targetIndex;
      slot.x = moved.x + (slot.x - x0);
      slot.y = moved.y + (slot.y - y0);
      slot.generation = moved.generation;
    }
    if (copies > 0) this.device.queue.submit([encoder.finish()]);
    this.evict(fromIndex);
    this.pinnedLayer = targetIndex;
    this.spare = fromIndex;
    return true;
  }

  private recycle(index: number): number {
    const target = this.spare;
    const from = this.layers[index];
    this.evict(target);
    const encoder = this.device.createCommandEncoder({ label: 'blueprint atlas rescue' });
    let copies = 0;
    const seen = new Set<AtlasSlot>();
    for (const slot of this.keep()) {
      if (!slot || seen.has(slot) || slot.layer !== index || slot.generation !== from.generation) {
        continue;
      }
      seen.add(slot);
      const x0 = Math.floor(slot.x);
      const y0 = Math.floor(slot.y);
      const x1 = Math.min(this.size, Math.ceil(slot.x + slot.width));
      const y1 = Math.min(this.size, Math.ceil(slot.y + slot.height));
      const moved = this.allocateIn(target, x1 - x0 + ATLAS_PADDING, y1 - y0 + ATLAS_PADDING);
      if (!moved) break;
      encoder.copyTextureToTexture(
        { texture: this.texture, origin: { x: x0, y: y0, z: index } },
        { texture: this.texture, origin: { x: moved.x, y: moved.y, z: target } },
        [x1 - x0, y1 - y0, 1]
      );
      copies += 1;
      slot.layer = target;
      slot.x = moved.x + (slot.x - x0);
      slot.y = moved.y + (slot.y - y0);
      slot.generation = moved.generation;
    }
    if (copies > 0) this.device.queue.submit([encoder.finish()]);
    this.evict(index);
    from.lastRecycled = this.frame;
    this.layers[target].lastRecycled = this.frame;
    this.spare = index;
    return target;
  }

  private allocateIn(index: number, w: number, h: number): AtlasSlot | null {
    const layer = this.layers[index];
    const at = layer.shelves.place(w, h);
    if (!at) return null;
    const slot: AtlasSlot = {
      layer: index,
      x: at.x,
      y: at.y,
      width: w - ATLAS_PADDING,
      height: h - ATLAS_PADDING,
      generation: layer.generation
    };
    layer.lastUsed = this.frame;
    layer.lastAllocated = this.frame;
    return slot;
  }

  private evict(index: number): void {
    const layer = this.layers[index];
    layer.shelves.clear();
    layer.generation += 1;
  }

  destroy(): void {
    this.texture.destroy();
  }
}
