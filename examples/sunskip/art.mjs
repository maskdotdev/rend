// Draws the Sunskip atlas and app icon. Every pixel is original and the output
// is deterministic.
//
//   node examples/sunskip/art.mjs
//
// The world is 320 x 180 and one atlas pixel is one world pixel. The game draws
// from the rectangles below, so moving one means changing examples/sunskip/src.

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { blit, createCanvas, encodePng } from "./art/canvas.mjs";
import { drawCrash, drawDigit, drawLabel, drawPrompt, drawTitle } from "./art/letters.mjs";
import { drawBackdrop, drawIcon, drawSand } from "./art/scene.mjs";
import { drawBird, drawCrab, drawFlock, drawShadow, drawSpark } from "./art/sprites.mjs";

const CELLS = [
  // x, y, width, height, sprite
  [0, 0, 320, 180, drawBackdrop()],
  [0, 180, 320, 28, drawSand()],
  [0, 208, 192, 40, drawTitle()],
  [320, 0, 32, 32, drawBird("stride")],
  [352, 0, 32, 32, drawBird("gather")],
  [384, 0, 32, 32, drawBird("leap")],
  [416, 0, 32, 32, drawBird("crash")],
  [320, 32, 24, 20, drawCrab(0)],
  [344, 32, 24, 20, drawCrab(1)],
  [368, 32, 10, 10, drawSpark()],
  [380, 32, 28, 12, drawFlock()],
  [320, 56, 156, 20, drawPrompt("TAP TO PLAY")],
  [320, 76, 156, 20, drawPrompt("TAP TO RETRY")],
  [320, 96, 156, 20, drawPrompt("TAP TO JUMP")],
  [320, 116, 156, 24, drawCrash()],
  [320, 140, 40, 12, drawLabel("BEST")],
  [360, 140, 40, 12, drawLabel("SCORE")],
  ...[..."0123456789"].map((digit, i) => [320 + i * 9, 152, 9, 12, drawDigit(digit)]),
  [320, 164, 20, 6, drawShadow()],
];

const atlas = createCanvas(512, 256);
for (const [x, y, width, height, sprite] of CELLS) {
  if (sprite.width !== width || sprite.height !== height) {
    throw new Error(`The cell at ${x},${y} is ${width}x${height}, but its sprite is ${sprite.width}x${sprite.height}`);
  }
  blit(atlas, sprite, x, y);
}

const assets = new URL("./assets/", import.meta.url);
mkdirSync(assets, { recursive: true });
for (const [name, png] of [
  ["atlas.png", encodePng(atlas)],
  ["icon.png", encodePng(drawIcon(), { opaque: true })],
  ["favicon.png", encodePng(drawIcon(1), { opaque: true })],
]) {
  const file = fileURLToPath(new URL(name, assets));
  writeFileSync(file, png);
  console.log(`${file} ${png.length} bytes`);
}
