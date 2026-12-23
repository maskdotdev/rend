// Hand-drawn lettering. Each sheet reads like a type specimen: glyphs sit side
// by side, separated by one space.

import { CLEAR, blit, createCanvas, getPixel, outline, setPixel } from "./canvas.mjs";

const INK = 0x1c0f45;
const IVORY = 0xfffbea;
const GOLD = 0xffc247;

function specimen(letters, text) {
  const rows = text.trim().split("\n").map((row) => row.trim().split(" "));
  return Object.fromEntries([...letters].map((letter, i) => [letter, rows.map((row) => row[i])]));
}

// Title and crash banner, 15 rows.
const CHUNKY = {
  ...specimen("SUNKIP", `
    ..#########. ####....#### ####....#### ####....#### ######## ##########..
    .########### ####....#### #####...#### ####...##### ######## ###########.
    ############ ####....#### #####...#### ####..#####. ######## ############
    ####....#### ####....#### ######..#### ####.#####.. ..####.. ####...#####
    ####........ ####....#### ######..#### #########... ..####.. ####....####
    #####....... ####....#### #######.#### ########.... ..####.. ####....####
    ##########.. ####....#### ############ #######..... ..####.. ####...#####
    .##########. ####....#### ############ #######..... ..####.. ############
    ..########## ####....#### ####.####### ########.... ..####.. ###########.
    .......##### ####....#### ####..###### #########... ..####.. ##########..
    ........#### ####....#### ####..###### ####.#####.. ..####.. ####........
    ####....#### #####..##### ####...##### ####..#####. ..####.. ####........
    ############ ############ ####...##### ####...##### ######## ####........
    ###########. .##########. ####....#### ####....#### ######## ####........
    .#########.. ..########.. ####....#### ####....#### ######## ####........`),
  ...specimen("CRABG!", `
    ..########.. ##########.. ..########.. ##########.. ..#########. ####
    .##########. ###########. .##########. ###########. .########### ####
    ############ ############ ############ ############ ############ ####
    #####..##### ####...##### #####..##### ####...##### #####...#### ####
    ####....#### ####....#### ####....#### ####....#### ####........ ####
    ####........ ####...##### ####....#### ####...##### ####........ ####
    ####........ ############ ####....#### ###########. ####..###### ####
    ####........ ###########. ############ ##########.. ####..###### ####
    ####........ ##########.. ############ ###########. ####..###### ####
    ####........ ##########.. ############ ####...##### ####....#### .##.
    ####....#### ####.#####.. ####....#### ####....#### ####....#### ....
    #####..##### ####..#####. ####....#### ####...##### #####...#### ....
    ############ ####...##### ####....#### ############ ############ ####
    .##########. ####....#### ####....#### ###########. .########### ####
    ..########.. ####....#### ####....#### ##########.. ..#########. ####`),
};

// Prompts and score digits, 7 x 10.
const BOLD = {
  ...specimen("TAPOLYREJUM", `
    ####### ..###.. ######. .#####. ##..... ##...## ######. ####### ....### ##...## ##...##
    ####### .#####. ####### ####### ##..... ##...## ####### ####### ....### ##...## ###.###
    ..###.. ###.### ##...## ##...## ##..... ##...## ##...## ##..... .....## ##...## #######
    ..###.. ##...## ##...## ##...## ##..... ###.### ##...## ##..... .....## ##...## #######
    ..###.. ##...## ####### ##...## ##..... .#####. ####### ######. .....## ##...## ##.#.##
    ..###.. ####### ######. ##...## ##..... ..###.. ######. ######. .....## ##...## ##.#.##
    ..###.. ####### ##..... ##...## ##..... ..###.. ##.##.. ##..... .....## ##...## ##...##
    ..###.. ##...## ##..... ##...## ##..... ..###.. ##.###. ##..... ##...## ##...## ##...##
    ..###.. ##...## ##..... ####### ####### ..###.. ##..### ####### ####### ####### ##...##
    ..###.. ##...## ##..... .#####. ####### ..###.. ##...## ####### .#####. .#####. ##...##`),
  ...specimen("0123456789", `
    .#####. ..###.. .#####. .#####. ....### ####### .#####. ####### .#####. .#####.
    ####### .####.. ####### ####### ...#### ####### ####### ####### ####### #######
    ##...## #####.. ##...## ##...## ..##### ##..... ##..... .....## ##...## ##...##
    ##...## ..###.. .....## .....## .###.## ######. ##..... ....### ##...## ##...##
    ##...## ..###.. ....### ..####. ###..## ####### ######. ....##. .#####. #######
    ##...## ..###.. ..####. ..####. ####### .....## ####### ...###. .#####. .######
    ##...## ..###.. .###... .....## ####### .....## ##...## ...##.. ##...## .....##
    ##...## ..###.. ###.... ##...## .....## ##...## ##...## ..###.. ##...## .....##
    ####### ####### ####### ####### .....## ####### ####### ..##... ####### #######
    .#####. ####### ####### .#####. .....## .#####. .#####. ..##... .#####. .#####.`),
};

// HUD labels, 5 x 7.
const SMALL = specimen("BESTCOR", `
  ####. ##### .#### ###### .#### .###. ####.
  ##.## ##... ##... ..##.. ##... ##.## ##.##
  ##.## ##... ##... ..##.. ##... ##.## ##.##
  ####. ####. .###. ..##.. ##... ##.## ####.
  ##.## ##... ...## ..##.. ##... ##.## ##.##
  ##.## ##... ...## ..##.. ##... ##.## ##.##
  ####. ##### ####. ..##.. .#### .###. ##.##`);

// Set a line of text in one colour. `space` is the width of a blank.
function set(font, text, { gap = 1, space = 5 } = {}) {
  const glyphs = [...text].map((letter) => {
    if (letter === " ") return { width: space, rows: [] };
    if (!font[letter]) throw new Error(`No glyph for ${JSON.stringify(letter)} in ${JSON.stringify(text)}`);
    return { width: font[letter][0].length, rows: font[letter] };
  });
  const width = glyphs.reduce((sum, glyph) => sum + glyph.width + gap, -gap);
  const canvas = createCanvas(width, Object.values(font)[0].length);
  let left = 0;
  for (const { width: advance, rows } of glyphs) {
    rows.forEach((row, y) => [...row].forEach((dot, x) => dot === "#" && setPixel(canvas, left + x, y, IVORY)));
    left += advance + gap;
  }
  return canvas;
}

// Scale2x keeps doubled strokes crisp while turning stairs into clean diagonals.
function doubled(source) {
  const canvas = createCanvas(source.width * 2, source.height * 2);
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const at = getPixel(source, x, y);
      const up = getPixel(source, x, y - 1);
      const down = getPixel(source, x, y + 1);
      const left = getPixel(source, x - 1, y);
      const right = getPixel(source, x + 1, y);
      const smooth = up !== down && left !== right;
      const corners = [[left, up], [right, up], [left, down], [right, down]];
      corners.forEach(([side, end], i) => {
        const color = smooth && side === end ? side : at;
        if (color !== CLEAR) setPixel(canvas, x * 2 + (i & 1), y * 2 + (i >> 1), color);
      });
    }
  }
  return canvas;
}

function recolor(source, shade) {
  const canvas = createCanvas(source.width, source.height);
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) if (getPixel(source, x, y) !== CLEAR) setPixel(canvas, x, y, shade(x, y));
  }
  return canvas;
}

// Horizontal bands of metal, with a lit top edge and a dark lower one.
function gild(source, bands, light, dark) {
  return recolor(source, (x, y) => {
    if (getPixel(source, x, y - 1) === CLEAR) return light;
    if (getPixel(source, x, y + 1) === CLEAR) return dark;
    return bands[Math.floor((y / source.height) * bands.length)];
  });
}

// Drop a solid extrusion below a face, then outline both.
function raise(face, { depth = 0, side = INK, border = 1 } = {}) {
  const canvas = createCanvas(face.width + border * 2, face.height + border * 2 + depth);
  const solid = recolor(face, () => side);
  for (let drop = depth; drop > 0; drop--) blit(canvas, solid, border, border + drop);
  blit(canvas, face, border, border);
  outline(canvas, INK, border);
  return canvas;
}

function centered(width, height, ...layers) {
  const canvas = createCanvas(width, height);
  for (const layer of layers) blit(canvas, layer, Math.floor((width - layer.width) / 2), Math.floor((height - layer.height) / 2));
  return canvas;
}

export function drawTitle() {
  const bands = [IVORY, IVORY, 0xfff3c2, 0xffe48f, 0xffd264, GOLD, 0xffac3a];
  const letters = [..."SUNSKIP"].map((letter) =>
    raise(gild(doubled(set(CHUNKY, letter)), bands, 0xffffff, 0xe2742f), { depth: 4, side: 0x9a2f7e, border: 2 }));
  // Neighbours share one pixel of outline, and alternate letters hop.
  const canvas = createCanvas(192, 40);
  const width = letters.reduce((sum, letter) => sum + letter.width - 1, 1);
  let left = Math.floor((canvas.width - width) / 2);
  letters.forEach((letter, i) => {
    blit(canvas, letter, left, i % 2 ? 0 : 2);
    left += letter.width - 1;
  });
  return canvas;
}

// An indigo plate with a gold rim, sized to its text.
export function drawPrompt(text) {
  const face = gild(set(BOLD, text), [IVORY, IVORY, 0xffedb0], 0xffffff, GOLD);
  const plate = createCanvas(face.width + 36, 20);
  const layer = (inset, shade) => {
    const right = plate.width - 1 - inset;
    const bottom = plate.height - 1 - inset;
    for (let y = inset; y <= bottom; y++) {
      for (let x = inset; x <= right; x++) {
        const corner = Math.min(x - inset, right - x) + Math.min(y - inset, bottom - y);
        if (corner >= 3) setPixel(plate, x, y, shade(y));
      }
    }
  };
  layer(0, () => INK);
  layer(1, (y) => (y > 14 ? 0xdb7a30 : GOLD));
  layer(2, (y) => (y < 4 ? 0x5c3198 : y > 14 ? 0x2a1560 : 0x3a1f76));
  for (const x of [9, plate.width - 10]) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (Math.abs(dx) + Math.abs(dy) <= 2) setPixel(plate, x + dx, 9 + dy, dx + dy < 0 ? 0xffefb8 : 0xffb43c);
      }
    }
  }
  return centered(156, 20, plate, face);
}

export function drawCrash() {
  const face = gild(set(CHUNKY, "CRAB SNAG!", { gap: 2, space: 7 }), [IVORY, 0xffe3b0, 0xffb27a, 0xff7f63, 0xf9584f], 0xffffff, 0xc4304e);
  return centered(156, 24, raise(face, { depth: 3, side: 0x7a1f5c, border: 2 }));
}

// Labels sit at the left of their cell, on the same baseline as the digits.
export function drawLabel(text) {
  const canvas = createCanvas(40, 12);
  blit(canvas, raise(gild(set(SMALL, text), [0xffe08a, GOLD], 0xfff3c2, 0xffa93a), { depth: 1 }), 0, 2);
  return canvas;
}

export const drawDigit = (digit) => raise(gild(set(BOLD, digit), [IVORY, 0xfff3d0, 0xffe39a], 0xffffff, GOLD));
