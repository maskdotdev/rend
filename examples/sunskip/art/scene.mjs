// The place: a sunset beach at 320 x 180, its scrolling sand, and the icon view.

import { blit, createCanvas, dither, ellipse, overlap, paint, polygon, random, setPixel, stamp } from "./canvas.mjs";
import { drawBird } from "./sprites.mjs";

const SKY = [
  0x1b1047, 0x28165c, 0x3b1d72, 0x552684, 0x74308f, 0x983c92,
  0xbd4b8b, 0xdc6080, 0xf27c74, 0xfd9d6c, 0xffc073, 0xffe092,
];
const SEA = [0x4b4f9c, 0x2f6fae, 0x1f8fb6, 0x1fadb9, 0x3cc7be, 0x74dfca, 0xb2f2da];
const SUN = [0xffd36e, 0xffe795, 0xfff6c9, 0xffffee];
const CLOUD = [0x5a2a86, 0x86388f, 0xb94c8c, 0xe66f80, 0xff9f76, 0xffd392];
const SAND = [0xffe0ab, 0xf9cd97, 0xeeb685, 0xdb9a78, 0xbd7a70];
const LAND = [0x35205f, 0x4c2b78, 0x7a3f8b, 0xb45a8a];
const FOAM = [0xb9d5ea, 0xe9f7f2, 0xffffff];
const HORIZON = 106;

// Sky warms toward the horizon and around the sun.
function sky(x, y, sun, horizon) {
  const height = Math.max(0, y / horizon);
  return 10.4 * height ** 1.15 + 3.6 * Math.exp(-Math.hypot(x - sun.x, (y - sun.y) * 1.15) / (sun.r * 1.5));
}

function drawSun(canvas, { x, y, r }, ramp) {
  paint(canvas, ellipse(x, y, r), (u, v, px, py) => dither(ramp, 3.4 - (Math.hypot(u - x, v - y + r * 0.25) / r) * 2.6, px, py));
}

// Flat-bottomed cumulus. `puffs` are [x, height above base, radius].
function drawCloud(canvas, base, puffs, warmth, sun) {
  for (const [cx, up, r] of puffs) {
    const cy = base - up;
    paint(canvas, overlap(ellipse(cx, cy, r * 1.25, r), (_, y) => y < base), (x, y, px, py) => {
      const toward = Math.sign(sun.x - cx);
      const rim = (toward * (x - cx)) / (r * 1.25) * 0.62 - ((y - cy) / r) * 0.78;
      return dither(CLOUD, warmth + rim * 1.9, px, py);
    });
  }
}

// Long tapering bars of high cloud.
function drawStreak(canvas, cx, y, half, level) {
  for (let row = 0; row < 2; row++) {
    const reach = half * (row ? 1 : 0.62);
    for (let x = Math.round(cx - reach); x < cx + reach; x++) setPixel(canvas, x + row * 3, y + row, CLOUD[level + row]);
  }
}

function drawLighthouse(canvas) {
  const headland = polygon([0, 90], [12, 87], [24, 90], [44, 92], [58, 98], [76, 102], [96, 106], [0, 108]);
  paint(canvas, polygon([60, 107], [92, 101], [120, 103], [150, 107]), LAND[3]);
  paint(canvas, headland, (x, y, px, py) => dither([LAND[2], LAND[1], LAND[0]], (y - 88) / 7, px, py));
  // A dithered beam that thins with distance. The lantern goes in front of it.
  const sparse = (x, y) => Math.floor(x + y) % 2 === 0 && (x < 50 || Math.floor(y) % 2 === 0);
  paint(canvas, overlap(polygon([36, 68.5], [68, 63], [68, 74], [36, 70.5]), sparse), 0xd79098);
  stamp(canvas, [
    "....KK....",
    "...KKKK...",
    "..KKKKKK..",
    "...KyyK...",
    "...KyWK...",
    "..KKKKKK..",
    "..kllllr..",
    "..kllllr..",
    "..kmmmmr..",
    "..kmmmmr..",
    "..kllllr..",
    "..kllllr..",
    ".kllllllr.",
    ".kmmmmmmr.",
    ".kmmmmmmr.",
    ".kllllllr.",
    ".kllllllr.",
    ".kllllllr.",
    ".kmmmmmmr.",
    ".kmmmmmmr.",
    "kllllllllr",
    "kllllllllr",
    "klllKKlllr",
    "kmmmKKmmmr",
    "kmmmKKmmmr",
    "KKKKKKKKKK",
  ], 28, 65, { K: 0x24134b, k: 0x3a2168, l: 0xc58cb8, m: 0x6d2f7c, r: 0xffb084, y: 0xffd76a, W: 0xffffff });
  // Keeper's cottage with one lit window.
  stamp(canvas, [
    "..KKKKKK...",
    ".KKKKKKKK..",
    "KKKKKKKKKKr",
    ".kkkkkkkkr.",
    ".kkykkkkkr.",
    ".kkykkkkkr.",
  ], 13, 84, { K: 0x24134b, k: 0x4c2b78, r: 0xf08a7a, y: 0xffd76a });
}

function drawSea(canvas, sun) {
  const rand = random(41);
  const depth = (y) => (y - HORIZON) / 24;
  paint(canvas, (x, y) => y > HORIZON && y < 136, (x, y, px, py) => dither(SEA, 0.2 + depth(y) * 4.6, px, py));
  // Swell: short horizontal dashes that lengthen toward the shore.
  for (let y = HORIZON + 1; y < 130; y++) {
    for (let i = 0; i < 11; i++) {
      const length = 2 + Math.floor(rand() * (4 + depth(y) * 14));
      const left = Math.floor(rand() * 330) - 5;
      const level = 0.2 + depth(y) * 4.6 + (rand() < 0.55 ? 1.3 : -1.1);
      for (let x = left; x < left + length; x++) setPixel(canvas, x, y, dither(SEA, level, 0, 0));
    }
  }
  // The sun's road, broken into glints.
  for (let y = HORIZON; y < 130; y++) {
    const spread = 9 + depth(y) * 22;
    for (let i = 0; i < 9; i++) {
      const offset = (rand() + rand() - 1) * spread;
      const length = 2 + Math.floor(rand() * (4 + depth(y) * 6));
      const hot = Math.abs(offset) < spread * 0.35;
      const color = hot ? (rand() < 0.5 ? 0xffffee : 0xffeea6) : rand() < 0.5 ? 0xffc77a : 0xff9f86;
      for (let x = 0; x < length; x++) setPixel(canvas, Math.round(sun.x + offset - length / 2) + x, y, color);
    }
  }
  for (let x = 0; x < 320; x++) {
    if (Math.abs(x - sun.x) > 34) setPixel(canvas, x, HORIZON, 0xd9739a);
  }
  // A little sailboat for scale.
  stamp(canvas, [
    "....k....",
    "...lk....",
    "..llkw...",
    "..llkww..",
    ".lllkwww.",
    "llllkwwww",
    "....k....",
    "KKKKKKKKK",
    ".KKKKKKK.",
  ], 196, 99, { k: 0x3a2168, l: 0xd98bb0, w: 0xffe9c4, K: 0x3a2168 });
}

function drawShore(canvas) {
  const wave = (x) => Math.sin((x * Math.PI) / 80 + 0.6) * 1.5 + Math.sin((x * Math.PI) / 29) * 0.9;
  const rand = random(97);
  const surf = Array.from({ length: 320 }, () => rand());
  for (let x = 0; x < 320; x++) {
    const breaker = Math.round(122 + wave(x + 70));
    const edge = Math.round(131 + wave(x));
    const lace = Math.round(Math.abs(Math.sin(x * 0.37 + Math.sin(x * 0.11) * 2)) * 2);
    // An incoming breaker with gaps, over its own dark face.
    if (Math.sin(x * 0.045 + 1) > -0.55) {
      setPixel(canvas, x, breaker - 1, surf[x] < 0.6 ? FOAM[2] : FOAM[1]);
      setPixel(canvas, x, breaker, FOAM[2]);
      if (lace) setPixel(canvas, x, breaker + 1, FOAM[lace - 1]);
      setPixel(canvas, x, breaker + 1 + lace, SEA[2]);
    }
    // Spent foam at the water's edge, then sand still shining with sky.
    for (let y = edge; y < 180; y++) {
      const wet = y - edge;
      if (wet < 1 + lace) setPixel(canvas, x, y, wet === 0 ? FOAM[2] : FOAM[1]);
      else if (wet < 2 + lace) setPixel(canvas, x, y, 0x9a6a92);
      else if (wet < 9) setPixel(canvas, x, y, dither([0xb87c98, 0xd8958e, 0xf0b78c, SAND[1]], (wet - 2) / 2, x, y));
      else setPixel(canvas, x, y, dither([SAND[0], SAND[1], SAND[2], SAND[3], SAND[4]], (y - 139) / 10.5, x, y));
    }
    if (surf[x] < 0.3) setPixel(canvas, x, edge - 3, FOAM[1]);
  }
  for (let i = 0; i < 260; i++) {
    const y = 142 + Math.floor(rand() * 38);
    setPixel(canvas, Math.floor(rand() * 320), y, SAND[Math.min(4, Math.max(0, Math.floor((y - 139) / 10.5) + (rand() < 0.5 ? 1 : -1)))]);
  }
}

export function drawBackdrop() {
  const canvas = createCanvas(320, 180);
  const sun = { x: 266, y: 91, r: 19 };
  paint(canvas, () => true, (x, y, px, py) => dither(SKY, sky(x, y, sun, HORIZON), px, py));

  const rand = random(7);
  for (let i = 0; i < 46; i++) {
    const x = Math.floor(rand() * 320);
    const y = Math.floor(rand() ** 1.6 * 52);
    setPixel(canvas, x, y, rand() < 0.3 ? 0xffffff : rand() < 0.5 ? 0xd7b5ee : 0x9a72cc);
  }
  for (const [x, y] of [[52, 34], [287, 28], [168, 11]]) {
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) setPixel(canvas, x + dx, y + dy, 0xb58be0);
    setPixel(canvas, x, y, 0xffffff);
  }

  drawStreak(canvas, 292, 48, 30, 2);
  drawStreak(canvas, 30, 44, 34, 1);
  drawStreak(canvas, 236, 68, 26, 3);
  drawStreak(canvas, 84, 70, 30, 2);
  drawSun(canvas, sun, SUN);
  drawStreak(canvas, 272, 82, 32, 4);
  drawCloud(canvas, 103, [[128, 1, 7], [142, 4, 10], [158, 7, 12], [174, 3, 9], [188, 0, 6]], 3.1, sun);
  drawCloud(canvas, 101, [[318, 12, 17], [302, 5, 11], [291, 1, 6]], 2.9, sun);
  drawCloud(canvas, 98, [[2, 16, 19], [22, 9, 14], [50, 4, 10], [66, 1, 6]], 2.2, sun);
  // Haze settles every cloud onto the horizon.
  paint(canvas, (x, y) => y > 100 && y < HORIZON && Math.hypot(x - sun.x, y - sun.y) > sun.r, (x, y, px, py) =>
    dither(SKY, 9.3 + (y - 100) / 6 + 1.6 * Math.exp(-Math.abs(x - sun.x) / 40), px, py));
  drawLighthouse(canvas);
  drawSea(canvas, sun);
  drawShore(canvas);
  return canvas;
}

// ------------------------------------------------------------- moving sand

export function drawSand() {
  const canvas = createCanvas(320, 28);
  const rand = random(23);
  const wrap = (x) => ((Math.round(x) % 320) + 320) % 320;
  const place = (rows, left, top, colors) => rows.forEach((row, y) => [...row].forEach((dot, x) => {
    if (colors[dot] !== undefined) setPixel(canvas, wrap(left + x), top + y, colors[dot]);
  }));
  const dark = 0xb87670;
  const light = 0xfcd9a6;

  // Wind ripples: a shaded trough under a lit crest, longer when nearer.
  for (let i = 0; i < 44; i++) {
    const y = 2 + Math.floor(rand() * 24);
    const length = 5 + Math.floor(rand() * (6 + y));
    const left = rand() * 320;
    for (let x = 0; x < length; x++) {
      const bend = Math.round(Math.sin((x / length) * Math.PI) * 1.2);
      setPixel(canvas, wrap(left + x), y - bend, light);
      if (x > 0 && x < length - 1) setPixel(canvas, wrap(left + x), y - bend + 1, dark);
    }
  }
  // Pebbles.
  for (let i = 0; i < 26; i++) {
    const colors = rand() < 0.5 ? { a: 0xe9d3dc, b: 0xa98bb0, k: 0x7a4a68 } : { a: 0xc98a8a, b: 0x935a70, k: 0x6b3a5e };
    place(rand() < 0.5 ? ["ab", "kk"] : [".ab.", "abbb", ".kk."], rand() * 320, 3 + Math.floor(rand() * 20), colors);
  }
  // Sandpiper tracks crossing the beach.
  for (let i = 0; i < 9; i++) place(["k.k", ".kk", "kk."], 96 + i * 9, i % 2 ? 9 : 13, { k: 0xb5736c });

  const shell = [".kkkkk.", "kwpwpwk", "kwpwpwk", ".kpwpk.", "..kwk..", "...k..."];
  place(shell, 34, 7, { k: 0x7f3a66, w: 0xfff1e2, p: 0xff9aa0 });
  place(shell, 232, 17, { k: 0x7f3a66, w: 0xfff6dc, p: 0xffc36a });
  place(["....k....", "...kyk...", "kkkkyokkk", "kyyyyyook", ".kyyyook.", ".kyyooook", "kyykkkook", "kkk...kk."],
    282, 6, { k: 0x7f2b52, y: 0xffa95c, o: 0xf26a50 });
  place([".kkkk..", "kwwppk.", "kwkkppk", "kwwkppk", ".kpppk.", "..kkk.."], 190, 5, { k: 0x7a4068, w: 0xfff1dc, p: 0xe0a0b4 });
  // Washed-up kelp.
  place(["..k....k...", ".kt.k.kt..k", "ktttktttkt.", ".kttttttttk", "..kkkkkkkk."], 62, 20, { k: 0x24506e, t: 0x2f9a92 });
  return canvas;
}

// --------------------------------------------------------------------- icon

// 128 x 128 pixels, enlarged eightfold. The bird stays inside the central
// circle, so a round crop only trims scenery.
export function drawIcon(scale = 8) {
  const view = createCanvas(128, 128);
  const sun = { x: 74, y: 52, r: 36 };
  const horizon = 84;
  const rand = random(5);
  paint(view, () => true, (x, y, px, py) => dither(SKY, sky(x, y, sun, horizon), px, py));
  for (let i = 0; i < 26; i++) setPixel(view, Math.floor(rand() * 128), Math.floor(rand() * 26), rand() < 0.4 ? 0xffffff : 0xb58be0);
  // A deeper sun than the backdrop's keeps the white bird clear of it.
  drawSun(view, sun, [0xff8a5c, 0xffa95a, 0xffc562, 0xffdb7e]);
  drawStreak(view, 104, 30, 22, 4);
  drawStreak(view, 20, 40, 24, 3);
  drawCloud(view, 86, [[2, 12, 16], [20, 5, 11], [32, 1, 7]], 2.6, sun);
  drawCloud(view, 86, [[126, 12, 15], [111, 4, 10]], 3.2, sun);

  for (let y = horizon; y < 128; y++) {
    const depth = (y - horizon) / 20;
    for (let x = 0; x < 128; x++) {
      const edge = 105 + Math.sin(x / 13) * 1.8;
      if (y < edge) setPixel(view, x, y, dither(SEA, 0.6 + depth * 4.4, x, y));
      else if (y < edge + 3) setPixel(view, x, y, FOAM[2]);
      else if (y < edge + 4) setPixel(view, x, y, 0x9a6a92);
      else setPixel(view, x, y, dither(SAND, (y - 106) / 6, x, y));
    }
    if (y > 103) continue;
    for (let i = 0; i < 8; i++) {
      const glint = i < 5;
      const center = glint ? sun.x + (rand() + rand() - 1) * (26 + depth * 16) : rand() * 128;
      const length = 3 + Math.floor(rand() * 8);
      const color = glint ? (rand() < 0.5 ? 0xffffee : 0xffd98a) : 0x74dfca;
      for (let x = 0; x < length; x++) setPixel(view, Math.round(center - length / 2) + x, y, color);
    }
  }
  paint(view, ellipse(63, 112, 27, 3.2), 0xb06a72);
  blit(view, drawBird("stride", 3), 15, 16);

  if (scale === 1) return view;
  const icon = createCanvas(view.width * scale, view.height * scale);
  blit(icon, view, 0, 0, scale);
  return icon;
}
