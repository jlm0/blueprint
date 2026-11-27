import { inflateSync } from 'node:zlib';

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;

/**
 * Computes the PNG Paeth predictor from left (`a`), above (`b`), and upper-left (`c`) bytes.
 */
export function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  const best = Math.min(pa, pb, pc);
  if (best === pa) return a;
  if (best === pb) return b;
  return c;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function chunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function unfilterScanline(
  filterType: number,
  scanline: Uint8Array,
  prev: Uint8Array,
  curr: Uint8Array,
  bpp: number
): void {
  switch (filterType) {
    case 0:
      curr.set(scanline);
      return;
    case 1:
      for (const [i, value] of scanline.entries()) {
        const a = i >= bpp ? curr[i - bpp] : 0;
        curr[i] = (value + a) & 0xff;
      }
      return;
    case 2:
      for (const [i, value] of scanline.entries()) {
        curr[i] = (value + prev[i]) & 0xff;
      }
      return;
    case 3:
      for (const [i, value] of scanline.entries()) {
        const a = i >= bpp ? curr[i - bpp] : 0;
        curr[i] = (value + ((a + prev[i]) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (const [i, value] of scanline.entries()) {
        const a = i >= bpp ? curr[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        curr[i] = (value + paethPredictor(a, b, c)) & 0xff;
      }
      return;
    default:
      throw new Error(`Unsupported PNG scanline filter type ${filterType}. Fix: pass an 8-bit RGB or RGBA PNG encoded with standard filter types 0-4.`);
  }
}

/**
 * Decodes a standard non-interlaced 8-bit RGB (color type 2) or RGBA (color type 6) PNG
 * byte buffer into raw RGBA pixels (`width * height * 4`).
 */
export function decodePng(bytes: Uint8Array): DecodedPng {
  if (bytes.length < PNG_SIGNATURE.length) {
    throw new Error('PNG buffer is shorter than the 8-byte PNG signature. Fix: pass a complete PNG image buffer.');
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature bytes. Fix: pass a valid PNG file buffer.');
    }
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let seenIhdr = false;
  let seenIend = false;
  const idatChunks: Uint8Array[] = [];

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new Error('Truncated PNG chunk header. Fix: pass an uncorrupted PNG buffer.');
    }
    const length = readUint32BE(bytes, offset);
    const type = chunkType(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Truncated PNG "${type}" chunk. Fix: pass an uncorrupted PNG buffer.`);
    }
    const data = bytes.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      if (seenIhdr) {
        throw new Error('Duplicate PNG IHDR chunk. Fix: pass a valid single-image PNG buffer.');
      }
      if (data.length !== 13) {
        throw new Error(`Invalid PNG IHDR length ${data.length}. Fix: pass a standard PNG with a 13-byte IHDR chunk.`);
      }
      width = readUint32BE(data, 0);
      height = readUint32BE(data, 4);
      const bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filterMethod = data[11];
      const interlace = data[12];
      if (width === 0 || height === 0) {
        throw new Error(`PNG dimensions ${width}x${height} must be positive. Fix: pass a non-empty PNG image.`);
      }
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
        throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}). Fix: encode the PNG as 8-bit RGB (colorType=2) or RGBA (colorType=6).`);
      }
      if (compression !== 0 || filterMethod !== 0 || interlace !== 0) {
        throw new Error(`Unsupported PNG header flags (compression=${compression}, filter=${filterMethod}, interlace=${interlace}). Fix: encode the PNG as non-interlaced standard deflate PNG.`);
      }
      seenIhdr = true;
    } else if (type === 'IDAT') {
      if (!seenIhdr) {
        throw new Error('PNG IDAT chunk appeared before IHDR. Fix: pass a valid PNG with IHDR first.');
      }
      idatChunks.push(data);
    } else if (type === 'IEND') {
      seenIend = true;
      break;
    }
  }

  if (!seenIhdr || !seenIend || idatChunks.length === 0) {
    throw new Error('Incomplete PNG stream (missing IHDR, IDAT, or IEND). Fix: pass a complete PNG image buffer.');
  }

  let total = 0;
  for (const chunk of idatChunks) total += chunk.length;
  const compressed = new Uint8Array(total);
  let pos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos);
    pos += chunk.length;
  }

  let inflated: Uint8Array;
  try {
    inflated = inflateSync(compressed);
  } catch {
    throw new Error('PNG IDAT zlib decompression failed. Fix: pass an uncorrupted PNG buffer with valid zlib IDAT data.');
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const expectedLength = height * (1 + stride);
  if (inflated.length !== expectedLength) {
    throw new Error(`Decompressed PNG payload length ${inflated.length} does not match expected ${expectedLength}. Fix: pass an uncorrupted PNG buffer.`);
  }

  const rgba = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let curr = new Uint8Array(stride);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (1 + stride);
    const filterType = inflated[rowOffset];
    const scanline = inflated.subarray(rowOffset + 1, rowOffset + 1 + stride);
    unfilterScanline(filterType, scanline, prev, curr, bpp);

    const outOffset = y * width * 4;
    if (bpp === 4) {
      rgba.set(curr, outOffset);
    } else {
      for (let x = 0; x !== width; x += 1) {
        const src = x * 3;
        const dst = outOffset + x * 4;
        rgba[dst] = curr[src];
        rgba[dst + 1] = curr[src + 1];
        rgba[dst + 2] = curr[src + 2];
        rgba[dst + 3] = 255;
      }
    }
    const nextPrev = curr;
    curr = prev;
    prev = nextPrev;
  }

  return { width, height, rgba };
}
