import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { decodePng, paethPredictor } from '../../src/core/png-decode';

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  out.writeUInt32BE(crc32(crcInput), 8 + data.length);
  return out;
}

function makeIhdr(
  width: number,
  height: number,
  colorType: number,
  options: { bitDepth?: number; compression?: number; filter?: number; interlace?: number } = {}
): Buffer {
  const buf = Buffer.alloc(13);
  buf.writeUInt32BE(width, 0);
  buf.writeUInt32BE(height, 4);
  buf[8] = options.bitDepth ?? 8;
  buf[9] = colorType;
  buf[10] = options.compression ?? 0;
  buf[11] = options.filter ?? 0;
  buf[12] = options.interlace ?? 0;
  return buf;
}

function filterRows(rawPixels: Uint8Array, width: number, height: number, bpp: number, filters: number[]): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const filter = filters[y % filters.length];
    const rowOut = y * (1 + stride);
    out[rowOut] = filter;
    for (let i = 0; i < stride; i += 1) {
      const x = rawPixels[y * stride + i];
      const a = i >= bpp ? rawPixels[y * stride + i - bpp] : 0;
      const b = y > 0 ? rawPixels[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= bpp ? rawPixels[(y - 1) * stride + i - bpp] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) pred = paethPredictor(a, b, c);
      out[rowOut + 1 + i] = (x - pred) & 0xff;
    }
  }
  return out;
}

function encodeTestPng(
  width: number,
  height: number,
  colorType: 2 | 6,
  pixels: Uint8Array,
  filters: number[],
  splitIdat = false
): Buffer {
  const bpp = colorType === 6 ? 4 : 3;
  const filtered = filterRows(pixels, width, height, bpp, filters);
  const compressed = deflateSync(filtered);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = makeChunk('IHDR', makeIhdr(width, height, colorType));
  const text = makeChunk('tEXt', Buffer.from('Software\0Test', 'ascii'));
  const idatChunks = splitIdat
    ? [
        makeChunk('IDAT', compressed.subarray(0, Math.floor(compressed.length / 2))),
        makeChunk('IDAT', compressed.subarray(Math.floor(compressed.length / 2)))
      ]
    : [makeChunk('IDAT', compressed)];
  const iend = makeChunk('IEND', Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, text, ...idatChunks, iend]);
}

describe('paethPredictor', () => {
  it('handles left, above, and upper-left tie breakers per PNG spec', () => {
    assert.equal(paethPredictor(10, 20, 15), 15);
    assert.equal(paethPredictor(10, 10, 10), 10);
    assert.equal(paethPredictor(10, 30, 50), 10);
    assert.equal(paethPredictor(1, 4, 3), 1);
    assert.equal(paethPredictor(4, 1, 3), 1);
    assert.equal(paethPredictor(50, 10, 30), 30);
    assert.equal(paethPredictor(20, 10, 5), 20);
    assert.equal(paethPredictor(0, 10, 0), 10);
    assert.equal(paethPredictor(100, 10, 10), 100);
  });
});

describe('decodePng', () => {
  it('decodes 8-bit RGBA (color type 6) across all filter types 0-4 and split IDAT chunks', () => {
    const width = 4;
    const height = 5;
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < pixels.length; i += 1) {
      pixels[i] = (i * 37 + 13) & 0xff;
    }
    const png = encodeTestPng(width, height, 6, pixels, [0, 1, 2, 3, 4], true);
    const decoded = decodePng(png);
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    assert.deepEqual(decoded.rgba, pixels);
  });

  it('decodes 8-bit RGB (color type 2) with filter types 1-4 and sets opaque alpha=255', () => {
    const width = 3;
    const height = 4;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < rgb.length; i += 1) {
      rgb[i] = (i * 53 + 7) & 0xff;
    }
    const png = encodeTestPng(width, height, 2, rgb, [4, 3, 2, 1]);
    const decoded = decodePng(png);
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    for (let i = 0; i < width * height; i += 1) {
      assert.equal(decoded.rgba[i * 4], rgb[i * 3]);
      assert.equal(decoded.rgba[i * 4 + 1], rgb[i * 3 + 1]);
      assert.equal(decoded.rgba[i * 4 + 2], rgb[i * 3 + 2]);
      assert.equal(decoded.rgba[i * 4 + 3], 255);
    }
  });

  it('rejects malformed, truncated, and unsupported PNG streams with Fix: clauses', () => {
    assert.throws(() => decodePng(new Uint8Array([137, 80, 78, 71, 13, 10, 26])), /shorter than[\s\S]*Fix:/);
    assert.throws(() => decodePng(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])), /Incomplete PNG stream[\s\S]*Fix:/);

    const badSig = encodeTestPng(1, 1, 6, new Uint8Array([1, 2, 3, 4]), [0]);
    badSig[7] = 0;
    assert.throws(() => decodePng(badSig), /Invalid PNG signature[\s\S]*Fix:/);

    const sigOnly = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1]);
    assert.throws(() => decodePng(sigOnly), /Truncated PNG chunk header[\s\S]*Fix:/);

    const truncatedChunk = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)).subarray(0, 15)
    ]);
    assert.throws(() => decodePng(truncatedChunk), /Truncated PNG "IHDR" chunk[\s\S]*Fix:/);

    const truncatedCrc = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)).subarray(0, 22)
    ]);
    assert.throws(() => decodePng(truncatedCrc), /Truncated PNG "IHDR" chunk[\s\S]*Fix:/);

    const dupIhdr = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)),
      makeChunk('IHDR', makeIhdr(1, 1, 6)),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(dupIhdr), /Duplicate PNG IHDR[\s\S]*Fix:/);

    const badIhdrLen = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', Buffer.alloc(12)),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(badIhdrLen), /Invalid PNG IHDR length[\s\S]*Fix:/);

    const zeroDim = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(0, 1, 6)),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(zeroDim), /must be positive[\s\S]*Fix:/);

    const zeroHeight = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 0, 6)),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(zeroHeight), /must be positive[\s\S]*Fix:/);

    const badDepth = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6, { bitDepth: 16 })),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(badDepth), /Unsupported PNG format[\s\S]*Fix:/);

    const badColor = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 3)),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(badColor), /Unsupported PNG format[\s\S]*Fix:/);

    for (const flags of [{ compression: 1 }, { filter: 1 }, { interlace: 1 }]) {
      const badFlags = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        makeChunk('IHDR', makeIhdr(1, 1, 6, flags)),
        makeChunk('IEND', Buffer.alloc(0))
      ]);
      assert.throws(() => decodePng(badFlags), /Unsupported PNG header flags[\s\S]*Fix:/);
    }

    const idatFirst = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IDAT', Buffer.from([1, 2, 3]))
    ]);
    assert.throws(() => decodePng(idatFirst), /IDAT chunk appeared before IHDR[\s\S]*Fix:/);

    const noIdat = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(noIdat), /Incomplete PNG stream[\s\S]*Fix:/);

    const noIend = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)),
      makeChunk('IDAT', deflateSync(Buffer.from([0, 0, 0, 0, 0])))
    ]);
    assert.throws(() => decodePng(noIend), /Incomplete PNG stream[\s\S]*Fix:/);

    const badZlib = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)),
      makeChunk('IDAT', Buffer.from([1, 2, 3, 4])),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(badZlib), /zlib decompression failed[\s\S]*Fix:/);

    const badLen = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)),
      makeChunk('IDAT', deflateSync(Buffer.from([0, 1, 2]))),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(badLen), /does not match expected[\s\S]*Fix:/);

    const badFilter = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', makeIhdr(1, 1, 6)),
      makeChunk('IDAT', deflateSync(Buffer.from([5, 0, 0, 0, 0]))),
      makeChunk('IEND', Buffer.alloc(0))
    ]);
    assert.throws(() => decodePng(badFilter), /Unsupported PNG scanline filter type 5[\s\S]*Fix:/);
  });
});
