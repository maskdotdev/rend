// A tiny pixel canvas: straight-alpha RGBA, shape fills, outlines and PNG output.

import { deflateSync } from "node:zlib";

export const CLEAR = -1;

export function createCanvas(width, height) {
  return { width, height, data: Buffer.alloc(width * height * 4) };
}

export function setPixel(canvas, x, y, color, alpha = 255) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  canvas.data.writeUInt32BE(((color << 8) | alpha) >>> 0, (y * canvas.width + x) * 4);
}

// The colour at a pixel, or CLEAR where nothing was drawn.
export function getPixel(canvas, x, y) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return CLEAR;
  const value = canvas.data.readUInt32BE((y * canvas.width + x) * 4);
  return value & 255 ? value >>> 8 : CLEAR;
}

// Fill where `shape(x, y)` holds. Both callbacks see pixel centres divided by
// `scale`, so one drawing serves the small sprites and the large icon.
export function paint(canvas, shape, color, scale = 1) {
  const shade = typeof color === "function" ? color : () => color;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const u = (x + 0.5) / scale;
      const v = (y + 0.5) / scale;
      if (shape(u, v)) setPixel(canvas, x, y, shade(u, v, x, y));
    }
  }
}

// Stamp rows of characters. Characters missing from `colors` stay transparent.
export function stamp(canvas, rows, left, top, colors) {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = colors[row[x]];
      if (color !== undefined) setPixel(canvas, left + x, top + y, color);
    }
  });
}

export function outline(canvas, color, width = 1) {
  for (let pass = 0; pass < width; pass++) {
    const source = { ...canvas, data: Buffer.from(canvas.data) };
    const solid = (x, y) => getPixel(source, x, y) !== CLEAR;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        if (solid(x, y)) continue;
        if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) setPixel(canvas, x, y, color);
      }
    }
  }
}

// Copy drawn pixels. Every blit must fit, so a sprite can never leave its cell.
export function blit(target, source, left, top, scale = 1) {
  const width = source.width * scale;
  const height = source.height * scale;
  if (left < 0 || top < 0 || left + width > target.width || top + height > target.height) {
    throw new RangeError(`${width}x${height} at ${left},${top} leaves the ${target.width}x${target.height} canvas`);
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (Math.floor(y / scale) * source.width + Math.floor(x / scale)) * 4;
      if (source.data[from + 3]) source.data.copy(target.data, ((top + y) * target.width + left + x) * 4, from, from + 4);
    }
  }
}

// ------------------------------------------------------------------ shapes

export const union = (...shapes) => (x, y) => shapes.some((shape) => shape(x, y));
export const overlap = (...shapes) => (x, y) => shapes.every((shape) => shape(x, y));

export function ellipse(cx, cy, rx, ry = rx, degrees = 0) {
  const cos = Math.cos((degrees * Math.PI) / 180);
  const sin = Math.sin((degrees * Math.PI) / 180);
  return (x, y) => {
    const u = (x - cx) * cos + (y - cy) * sin;
    const v = (y - cy) * cos - (x - cx) * sin;
    return (u / rx) ** 2 + (v / ry) ** 2 <= 1;
  };
}

export function polygon(...points) {
  return (x, y) => {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[j];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  };
}

// Round-capped segments through [x, y, radius] knots, tapering between them.
export function stroke(...knots) {
  return (x, y) =>
    knots.slice(1).some(([bx, by, br], i) => {
      const [ax, ay, ar] = knots[i];
      const length = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length));
      return Math.hypot(x - ax - (bx - ax) * t, y - ay - (by - ay) * t) <= ar + (br - ar) * t;
    });
}

// ------------------------------------------------------------------- tone

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// Pick from a ramp by fractional level, dithering only close to each boundary.
export function dither(ramp, level, x, y) {
  const at = Math.min(ramp.length - 1, Math.max(0, level));
  const base = Math.floor(at);
  const mix = (at - base - 0.5) * 1.7 + 0.5;
  const threshold = (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
  return ramp[Math.min(ramp.length - 1, base + (mix > threshold ? 1 : 0))];
}

// Mulberry32. Each layer takes its own seed, so edits to one never move another.
export function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// --------------------------------------------------------------------- PNG

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function chunk(type, body) {
  const bytes = Buffer.alloc(body.length + 12);
  bytes.writeUInt32BE(body.length, 0);
  bytes.write(type, 4, "latin1");
  body.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), body.length + 8);
  return bytes;
}

// `opaque` drops the alpha channel and rejects a canvas with holes in it.
export function encodePng({ width, height, data }, { opaque = false } = {}) {
  const channels = opaque ? 3 : 4;
  const stride = width * channels + 1;
  const rows = Buffer.alloc(stride * height);
  for (let i = 0; i < width * height; i++) {
    if (opaque && data[i * 4 + 3] !== 255) throw new Error(`Pixel ${i % width},${Math.floor(i / width)} is not opaque`);
    data.copy(rows, Math.floor(i / width) * stride + 1 + (i % width) * channels, i * 4, i * 4 + channels);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, opaque ? 2 : 6], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
