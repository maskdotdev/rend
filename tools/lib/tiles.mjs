import { Writer } from "./rans.mjs";

// The model of engine/src/tiles.blood. Both sides hold a pixel as straight 0x0a0b0g0r,
// where a transparent pixel is 0 as a whole. Keep the constants and tables in step.
const TABLES = 24;
const GREEN = 8;
const RED = 12;
const BLUE = 18;
const EDGE = 40;
const SHIFTS = [0, 8, 16];

const channel = (pixel, shift) => (pixel >>> shift) & 15;

const size = (residual) => Math.min(residual, 16 - residual);

const mirror = (residual, flip) => (flip ? -residual & 15 : residual);

const distance = (a, b) => SHIFTS.reduce((sum, s) => sum + Math.abs(channel(a, s) - channel(b, s)), 0);

function alphaTable(left, up, right) {
  const low = Math.min(left, up);
  const high = Math.max(left, up);
  if (high === 0) return right ? 1 : 0;
  if (low === 15) return right === 15 ? 2 : 3;
  if (low === 0) return high === 15 ? 4 : 5;
  return high === 15 ? 6 : 7;
}

const greenTable = (energy) => GREEN + (energy < 3 ? 0 : energy < 9 ? 1 : energy < 20 ? 2 : 3);

const chromaTable = (base, energy, moved) => base + (moved ? 3 : 0) + (energy < 6 ? 0 : energy < 18 ? 1 : 2);

function activity(left, up, corner, right) {
  if (!left || !up) return EDGE;
  const c = corner || left;
  return distance(left, c) + distance(up, c) + distance(up, right || up);
}

// Three quarters of left and up minus half of the corner, kept between left and up.
function blend(left, up, corner) {
  return SHIFTS.reduce((pixel, s) => {
    const l = channel(left, s);
    const u = channel(up, s);
    const value = (3 * (l + u) + 2 - 2 * channel(corner, s)) >> 2;
    return pixel | (Math.max(Math.min(l, u), Math.min(Math.max(l, u), value)) << s);
  }, 0);
}

function predict(left, up, corner, right, last) {
  if (!left || !up) return left || up || right || corner || last;
  if (!corner) return ((left + up + 0x010101) >>> 1) & 0x0f0f0f;
  if (left === corner) return up;
  if (up === corner) return left;
  return blend(left, up, corner);
}

function straightPixels({ width, height, rgba }) {
  if (rgba.length !== width * height * 4) throw new RangeError("tiles: wrong pixel count");
  if (!rgba.every((v) => Number.isInteger(v) && v >= 0 && v < 16)) throw new RangeError("tiles: invalid channel");
  const pixels = new Uint32Array(width * height);
  for (let i = 0; i < pixels.length; i++) {
    const [r, g, b, a] = rgba.subarray(i * 4, i * 4 + 4);
    if (a) pixels[i] = r | (g << 8) | (b << 16) | (a << 24);
  }
  return pixels;
}

function packColor(w, pixel, guess, energy) {
  const [r, g, b] = SHIFTS.map((s) => channel(pixel, s) - channel(guess, s));
  const green = g & 15;
  const red = (r - green) & 15;
  const blue = (b - green) & 15;
  w.put(greenTable(energy), green);
  energy += size(green) * 4;
  w.put(chromaTable(RED, energy, green !== 0), mirror(red, green >= 8));
  energy += size(red) * 4;
  const flip = green >= 8 || (green === 0 && red >= 8);
  w.put(chromaTable(BLUE, energy, green !== 0 || red !== 0), mirror(blue, flip));
}

function packTile(w, tile) {
  const { width, height } = tile;
  const pixels = straightPixels(tile);
  let last = 0;
  for (let y = 0; y < height; y++) {
    let left = 0;
    let corner = 0;
    let up = y ? pixels[(y - 1) * width] : 0;
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const right = y && x + 1 < width ? pixels[at - width + 1] : 0;
      const pixel = pixels[at];
      w.put(alphaTable(left >>> 24, up >>> 24, right >>> 24), pixel >>> 24);
      if (pixel) {
        packColor(w, pixel, predict(left, up, corner, right, last), activity(left, up, corner, right));
        last = pixel;
      }
      corner = up;
      up = right;
      left = pixel;
    }
  }
}

export function packTiles(tiles) {
  const w = new Writer(TABLES);
  for (const tile of tiles) packTile(w, tile);
  return w.finish();
}
