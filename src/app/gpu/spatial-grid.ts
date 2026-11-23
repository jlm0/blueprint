export interface GpuRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function rectsIntersect(left: GpuRect, right: GpuRect): boolean {
  return (
    left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y
  );
}

export function intersectRects(left: GpuRect, right: GpuRect): GpuRect | undefined {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const rightEdge = Math.min(left.x + left.width, right.x + right.width);
  const bottomEdge = Math.min(left.y + left.height, right.y + right.height);
  if (rightEdge <= x || bottomEdge <= y) return undefined;
  return { x, y, width: rightEdge - x, height: bottomEdge - y };
}

export function rectContains(outer: GpuRect, inner: GpuRect): boolean {
  return (
    outer.x <= inner.x
    && outer.y <= inner.y
    && outer.x + outer.width >= inner.x + inner.width
    && outer.y + outer.height >= inner.y + inner.height
  );
}

/** Uniform world-space spatial hash enabling O(1) visible culling across thousands of screens. */
export class SpatialGrid<T extends { readonly rect: GpuRect }> {
  private readonly cellSize: number;
  private readonly cells = new Map<string, Set<T>>();
  private readonly itemCells = new Map<T, string[]>();

  constructor(cellSize = 2048) {
    this.cellSize = Math.max(64, cellSize);
  }

  private keysForRect(rect: GpuRect): string[] {
    const x0 = Math.floor(rect.x / this.cellSize);
    const y0 = Math.floor(rect.y / this.cellSize);
    const x1 = Math.floor((rect.x + Math.max(0, rect.width - 1e-3)) / this.cellSize);
    const y1 = Math.floor((rect.y + Math.max(0, rect.height - 1e-3)) / this.cellSize);
    const keys: string[] = [];
    for (let cy = y0; cy <= y1; cy += 1) {
      for (let cx = x0; cx <= x1; cx += 1) {
        keys.push(`${cx},${cy}`);
      }
    }
    return keys;
  }

  insert(item: T): void {
    this.remove(item);
    const keys = this.keysForRect(item.rect);
    this.itemCells.set(item, keys);
    for (const key of keys) {
      let bucket = this.cells.get(key);
      if (!bucket) {
        bucket = new Set();
        this.cells.set(key, bucket);
      }
      bucket.add(item);
    }
  }

  remove(item: T): void {
    const existing = this.itemCells.get(item);
    if (!existing) return;
    for (const key of existing) {
      const bucket = this.cells.get(key);
      if (!bucket) continue;
      bucket.delete(item);
      if (bucket.size === 0) this.cells.delete(key);
    }
    this.itemCells.delete(item);
  }

  clear(): void {
    this.cells.clear();
    this.itemCells.clear();
  }

  /** Returns all items overlapping `area` without duplicates. */
  query(area: GpuRect): T[] {
    const keys = this.keysForRect(area);
    const seen = new Set<T>();
    const results: T[] = [];
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (!bucket) continue;
      for (const item of bucket) {
        if (seen.has(item)) continue;
        seen.add(item);
        if (rectsIntersect(item.rect, area)) {
          results.push(item);
        }
      }
    }
    return results;
  }

  /** Returns items whose bounds contain world `(x, y)` in reverse insertion order (topmost first). */
  hitTest(x: number, y: number): T[] {
    const key = `${Math.floor(x / this.cellSize)},${Math.floor(y / this.cellSize)}`;
    const bucket = this.cells.get(key);
    if (!bucket) return [];
    const hits: T[] = [];
    for (const item of bucket) {
      const { rect } = item;
      if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) {
        hits.push(item);
      }
    }
    hits.reverse();
    return hits;
  }
}
