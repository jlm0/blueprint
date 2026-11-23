/** Shelf packer allocating non-overlapping rectangular regions inside fixed 2D layers and pages. */
export class Shelves {
  private shelves: Array<{ x: number; y: number; height: number }> = [];
  filled = 0;

  constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly tolerance: number
  ) {}

  /** Reserves the top-left corner of a `w` x `h` box, or returns null when full. */
  place(w: number, h: number): { x: number; y: number } | null {
    if (w <= 0 || h <= 0 || w > this.width || h > this.height) return null;
    let shelf = this.shelves.find(
      candidate =>
        candidate.height >= h
        && candidate.height <= h * this.tolerance
        && candidate.x + w <= this.width
    );
    if (!shelf) {
      if (this.filled + h > this.height) return null;
      shelf = { x: 0, y: this.filled, height: h };
      this.shelves.push(shelf);
      this.filled += h;
    }
    const at = { x: shelf.x, y: shelf.y };
    shelf.x += w;
    return at;
  }

  clear(): void {
    this.shelves = [];
    this.filled = 0;
  }
}
