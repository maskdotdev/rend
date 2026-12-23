// Draws the Wispwake sprite atlas (RGBA8 PNG) and app icon (opaque RGB8 PNG).
//
//   node tools/make-atlas.mjs [atlas.png [icon.png [favicon.png]]]
//
// Without paths it writes all three files in examples/wispwake/assets. With paths it
// writes only the files named.
//
// Foxes are painted on a 64 x 64 grid and icons on a 16 x 16 grid, then every
// pixel is doubled. Font strokes use the same doubled pixel. Output is
// deterministic and every pixel is either fully opaque or fully transparent.
// The app icon is one 64 x 64 painting enlarged 16 times.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const ATLAS_WIDTH = 1024;
const ATLAS_HEIGHT = 512;
const SCALE = 2;
const FOX_SIZE = 64;
const ICON_SIZE = 16;
const ICON_Y = 256;
const FONT_Y = 320;
const CLEAR = -1;

// ---------------------------------------------------------------- palettes

const INK = 0x17103f;
const WHITE = 0xffffff;

// Ramps run from deepest shadow to brightest highlight.
const WATER = {
  fur: [0x155a97, 0x1b8fb8, 0x35c6cd, 0x74ebdf, 0xc9fff0],
  tail: [0x174f9c, 0x1a86c4, 0x2bbfdc, 0x6cecea, 0xd6fff6],
  ivory: [0x8fb2dc, 0xc6dff0, 0xfff9ea],
  line: 0x123a74,
  tip: 0x17508f,
  innerEar: [0xe58bb0, 0xffc2cf],
  iris: [0x1c78c8, 0x4fe6f2],
  blush: 0xff9fb8,
  cord: [0xb8324f, 0xf2605f],
  mark: 0xf4fffb,
};

const FIRE = {
  fur: [0xa92a4b, 0xe04a40, 0xff7a45, 0xffab5e, 0xffe09a],
  tail: [0xb0264c, 0xea4a3c, 0xff8038, 0xffbc4a, 0xfff0a0],
  ivory: [0xe39a94, 0xffd3b4, 0xfff7e4],
  line: 0x741a45,
  tip: 0x7d1c49,
  innerEar: [0xd9607a, 0xffb09c],
  iris: [0xc8402c, 0xffc04a],
  blush: 0xff7d7d,
  cord: [0x3b3a9c, 0x6a78e0],
  mark: 0xfff0a0,
};

const GOLD = [0x9a4a2c, 0xd98232, 0xffc043, 0xffe27a, 0xfffbd6];

// ---------------------------------------------------------------- canvas

function createSprite(width, height = width) {
  return { width, height, data: new Int32Array(width * height).fill(CLEAR) };
}

function getPixel(sprite, x, y) {
  if (x < 0 || y < 0 || x >= sprite.width || y >= sprite.height) return CLEAR;
  return sprite.data[y * sprite.width + x];
}

function setPixel(sprite, x, y, color) {
  if (x < 0 || y < 0 || x >= sprite.width || y >= sprite.height) return;
  sprite.data[y * sprite.width + x] = color;
}

function touches(test, x, y) {
  return test(x - 1, y) || test(x + 1, y) || test(x, y - 1) || test(x, y + 1);
}

// Fill a shape. `color` is a colour or a function of the pixel centre. A `line`
// colour first draws a one pixel contour around the shape.
function paint(sprite, shape, color, line = CLEAR) {
  const inside = (x, y) => shape(x + 0.5, y + 0.5);
  const shade = typeof color === "function" ? color : () => color;
  for (let y = 0; y < sprite.height; y++) {
    for (let x = 0; x < sprite.width; x++) {
      if (inside(x, y)) setPixel(sprite, x, y, shade(x + 0.5, y + 0.5));
      else if (line !== CLEAR && touches(inside, x, y)) setPixel(sprite, x, y, line);
    }
  }
}

// Stamp rows of characters. Characters missing from `colors` are transparent.
function stamp(sprite, rows, left, top, colors) {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = colors[row[x]];
      if (color !== undefined) setPixel(sprite, left + x, top + y, color);
    }
  });
}

function outline(sprite, color) {
  const source = { ...sprite, data: sprite.data.slice() };
  const solid = (x, y) => getPixel(source, x, y) !== CLEAR;
  for (let y = 0; y < sprite.height; y++) {
    for (let x = 0; x < sprite.width; x++) {
      if (!solid(x, y) && touches(solid, x, y)) setPixel(sprite, x, y, color);
    }
  }
}

function mirrored(sprite) {
  const result = createSprite(sprite.width, sprite.height);
  for (let y = 0; y < sprite.height; y++) {
    for (let x = 0; x < sprite.width; x++) {
      setPixel(result, sprite.width - 1 - x, y, getPixel(sprite, x, y));
    }
  }
  return result;
}

function blit(target, sprite, left, top, scale) {
  for (let y = 0; y < sprite.height * scale; y++) {
    for (let x = 0; x < sprite.width * scale; x++) {
      const color = getPixel(sprite, Math.floor(x / scale), Math.floor(y / scale));
      if (color !== CLEAR) setPixel(target, left + x, top + y, color);
    }
  }
}

// ---------------------------------------------------------------- shapes

const union = (...shapes) => (x, y) => shapes.some((shape) => shape(x, y));
const overlap = (a, b) => (x, y) => a(x, y) && b(x, y);
const without = (a, b) => (x, y) => a(x, y) && !b(x, y);

function ellipse(cx, cy, rx, ry = rx) {
  return (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
}

function polygon(...points) {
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

// A tapered stroke through [x, y, radius] knots. `locate` returns how far along
// the stroke a point lies (0 to 1) and its signed offset across it (-1 to 1).
function stroke(...knots) {
  const samples = [];
  const steps = 16;
  const last = knots.length - 1;
  for (let i = 0; i < last; i++) {
    const a = knots[Math.max(i - 1, 0)];
    const b = knots[i];
    const c = knots[i + 1];
    const d = knots[Math.min(i + 2, last)];
    for (let step = 0; step < steps; step++) samples.push(catmullRom(a, b, c, d, step / steps));
  }
  samples.push(knots[last]);

  const locate = (x, y) => {
    let best = Infinity;
    let index = 0;
    samples.forEach(([sx, sy, radius], i) => {
      const distance = Math.hypot(x - sx, y - sy) / radius;
      if (distance < best) {
        best = distance;
        index = i;
      }
    });
    const [ax, ay] = samples[Math.max(index - 1, 0)];
    const [bx, by] = samples[Math.min(index + 1, samples.length - 1)];
    const [sx, sy] = samples[index];
    const side = Math.sign((bx - ax) * (y - sy) - (by - ay) * (x - sx));
    return { along: index / (samples.length - 1), across: side * best, inside: best <= 1 };
  };
  const shape = (x, y) => locate(x, y).inside;
  shape.locate = locate;
  return shape;
}

function catmullRom(a, b, c, d, t) {
  return b.map(
    (_, i) =>
      0.5 *
      (2 * b[i] +
        (c[i] - a[i]) * t +
        (2 * a[i] - 5 * b[i] + 4 * c[i] - d[i]) * t * t +
        (3 * b[i] - a[i] - 3 * c[i] + d[i]) * t * t * t),
  );
}

// Stepped light for a rounded form, lit from above and from the lake side.
function rounded(cx, cy, rx, ry, ramp, steps) {
  return (x, y) => {
    const light = (0.3 * (x - cx)) / rx - (0.92 * (y - cy)) / ry;
    let level = 0;
    while (level < steps.length && light > steps[level]) level++;
    return ramp[Math.min(level, ramp.length - 1)];
  };
}

// ---------------------------------------------------------------- fox poses

// Foxes are drawn with the tail on the left, looking right. The fire fox is
// mirrored at the end, so both face the middle of the stage.
const POSES = [
  {
    name: "idle",
    head: [0, 0],
    body: [0, 0],
    ears: { near: [27, 3], far: [53, 4] },
    eyes: "open",
    mouth: "smile",
    paws: "tucked",
    tail: "rest",
  },
  {
    name: "wag",
    head: [0, 1],
    body: [0, 1],
    ears: { near: [20, 7], far: [56, 7] },
    eyes: "open",
    mouth: "smile",
    paws: "tucked",
    tail: "wag",
  },
  {
    name: "blink",
    head: [0, 1],
    body: [0, 0],
    ears: { near: [26, 4], far: [54, 5] },
    eyes: "closed",
    mouth: "smile",
    paws: "tucked",
    tail: "rest",
  },
  {
    name: "happy",
    head: [0, -1],
    body: [0, -3],
    ears: { near: [28, 3], far: [52, 3] },
    eyes: "joy",
    mouth: "laugh",
    paws: "raised",
    tail: "flare",
  },
  {
    name: "sad",
    head: [0, 4],
    body: [0, 1],
    ears: { near: [14, 31], far: [62, 30], folded: true },
    eyes: "teary",
    mouth: "frown",
    paws: "together",
    tail: "droop",
  },
];

const WATER_TAILS = {
  rest: [[34, 53, 5], [23, 54, 6.3], [14.5, 46, 7], [14, 32, 7], [16.5, 20, 6.6], [15, 10, 5.4], [9, 7, 3.8], [6, 11, 2.4]],
  wag: [[34, 54, 5], [23, 55, 6], [14.5, 48, 7], [13, 35, 7], [14, 23, 6.6], [10.5, 14, 5.4], [6, 13, 3.4], [4.5, 18, 2]],
  flare: [[34, 51, 5], [23, 53, 6.8], [15.5, 44, 7.8], [15, 30, 7.8], [17.5, 17, 7.4], [16, 8, 5.4], [9.5, 6.5, 4], [6, 11, 2.6]],
  droop: [[34, 55, 5], [24, 56, 5], [14, 54, 6], [9, 47, 5.6], [9, 40, 4.4], [13, 37, 3.2], [15, 41, 2.2]],
};

// Small breaking waves that peel off the outer edge of the water tail.
const WATER_CRESTS = {
  rest: [
    [[14, 52, 5], [7, 49, 3.2], [3.6, 43, 2.2], [5.5, 40, 1.4]],
    [[10, 37, 5], [5, 31, 3.2], [3.6, 24, 2.2], [6, 22, 1.4]],
  ],
  wag: [
    [[14, 54, 5], [7, 52, 3.2], [3.6, 47, 2.2], [4.5, 43, 1.4]],
    [[9, 41, 5], [4.8, 35, 3], [3.4, 28, 2], [6, 26, 1.4]],
  ],
  flare: [
    [[14, 51, 6], [6.5, 47, 3.4], [3.6, 40, 2.2], [5.5, 37, 1.4]],
    [[10, 35, 6], [5, 28, 3.4], [3.6, 20, 2.2], [6, 18, 1.4]],
  ],
  droop: [[[13, 56, 4], [6, 55, 2.8], [3.4, 50, 2], [5, 47, 1.3]]],
};

const FIRE_TAILS = {
  rest: [[34, 54, 5], [21, 55, 7], [12, 46, 8.5], [11, 33, 8.5], [15, 21, 6.5], [13, 11, 3.6], [15, 3, 0.8]],
  wag: [[34, 54, 5], [21, 55.5, 6.5], [12, 48, 8.5], [10.5, 36, 8.5], [12, 24, 6.8], [8, 14, 3.8], [9, 5, 0.8]],
  flare: [[34, 51, 5], [21, 54, 7.5], [12, 45, 9.5], [12, 30, 9.5], [17, 18, 7.5], [14, 8, 4.2], [18, 1.5, 0.8]],
  droop: [[34, 55, 5], [23, 56, 5.5], [14, 54, 6.5], [9, 47, 6], [8, 40, 4], [11, 33, 0.8]],
};

// Loose flame tongues that leave the outer edge of the fire tail.
const FIRE_TONGUES = {
  rest: [
    [[10, 54, 5], [4.6, 47, 3], [2.5, 40, 0.7]],
    [[8, 38, 5], [4.6, 30, 3], [4.5, 22, 0.7]],
    [[17, 26, 5], [21, 17, 2.6], [20, 10, 0.7]],
  ],
  wag: [
    [[10, 55, 5], [4.6, 51, 3], [2.5, 45, 0.7]],
    [[7.5, 42, 5], [4.2, 34, 2.6], [3.5, 26, 0.7]],
    [[14, 30, 5], [19, 21, 2.8], [17, 12, 0.7]],
  ],
  flare: [
    [[10, 54, 6], [4.6, 46, 3], [2.5, 37, 0.7]],
    [[8, 36, 6], [4.6, 26, 3], [3.5, 15, 0.7]],
    [[18, 24, 5], [23, 13, 2.6], [23, 5, 0.7]],
  ],
  droop: [
    [[12, 56, 4], [5, 54, 2.4], [2.5, 49, 0.7]],
    [[13, 49, 4], [17, 43, 2.2], [16, 37, 0.7]],
  ],
};

// ---------------------------------------------------------------- fox parts

function paintWaterTail(sprite, palette, pose) {
  const tail = stroke(...WATER_TAILS[pose.tail]);
  const crests = WATER_CRESTS[pose.tail].map((knots) => stroke(...knots));
  const [deep, shade, base, light, foam] = palette.tail;
  const [, softIvory, ivory] = palette.ivory;
  const dim = pose.tail === "droop";

  for (const crest of crests) {
    const curl = (x, y) => {
      const { along, across } = crest.locate(x, y);
      if (along > 0.62) return across > 0.35 ? softIvory : ivory;
      if (along > 0.52) return light;
      return across > 0.1 ? shade : base;
    };
    paint(sprite, crest, curl, palette.line);
  }

  const water = (x, y) => {
    const { along, across } = tail.locate(x, y);
    const foamLine = 0.7 + 0.06 * Math.abs(Math.sin(across * 4.5 + 0.6));
    if (along > foamLine) return across > 0.4 || dim ? softIvory : ivory;
    if (along > foamLine - 0.04) return light;
    const flow = across + 0.2 * Math.sin(along * 17);
    if (flow > 0.72) return deep;
    if (flow > 0.38) return shade;
    if (flow > 0.2) return dim ? base : light;
    if (flow > -0.22) return base;
    if (flow > -0.42) return dim ? light : foam;
    if (flow > -0.75) return base;
    return shade;
  };
  paint(sprite, tail, water);
  paintContour(sprite, tail, crests, palette.line);
}

// Contour a shape, except where it joins the parts growing out of it.
function paintContour(sprite, shape, joined, line) {
  const inside = (x, y) => shape(x + 0.5, y + 0.5);
  for (let y = 0; y < sprite.height; y++) {
    for (let x = 0; x < sprite.width; x++) {
      if (inside(x, y) || !touches(inside, x, y)) continue;
      if (!joined.some((part) => part(x + 0.5, y + 0.5))) setPixel(sprite, x, y, line);
    }
  }
}

function paintFireTail(sprite, palette, pose) {
  const tail = stroke(...FIRE_TAILS[pose.tail]);
  const tongues = FIRE_TONGUES[pose.tail].map((knots) => stroke(...knots));
  const [deep, shade, base, light, core] = palette.tail;
  const dim = pose.tail === "droop";
  // Nested flames: each hotter layer is a thinner copy of the silhouette.
  const heat = (x, y) => {
    const { along, across } = tail.locate(x, y);
    let value = 1 - Math.abs(across + 0.16 * Math.sin(along * 20));
    for (const tongue of tongues) {
      value = Math.max(value, 0.75 * (1 - Math.abs(tongue.locate(x, y).across)));
    }
    return value + 0.28 * along - (dim ? 0.2 : 0);
  };
  paint(
    sprite,
    union(tail, ...tongues),
    (x, y) => {
      const value = heat(x, y);
      if (value > 0.92) return core;
      if (value > 0.68) return light;
      if (value > 0.42) return base;
      if (value > 0.2) return shade;
      return deep;
    },
    palette.line,
  );
}

function paintEar(sprite, palette, left, right, tip) {
  const [lx, ly] = left;
  const [rx, ry] = right;
  const [tx, ty] = tip;
  const mx = (lx + rx) / 2;
  const my = (ly + ry) / 2;
  const toward = (point, amount) => [point[0] + (mx - point[0]) * amount, point[1] + (my - point[1]) * amount];
  const along = (x, y) => ((x - mx) * (tx - mx) + (y - my) * (ty - my)) / ((tx - mx) ** 2 + (ty - my) ** 2);

  paint(
    sprite,
    polygon(left, tip, right),
    (x, y) => {
      if (along(x, y) > 0.66) return palette.tip;
      return x > mx + (tx - mx) * along(x, y) ? palette.fur[3] : palette.fur[2];
    },
    palette.line,
  );
  const inner = polygon(toward(left, 0.42), toward(tip, 0.36), toward(right, 0.42));
  paint(sprite, inner, (x, y) => palette.innerEar[along(x, y) > 0.3 ? 0 : 1]);
}

function paintBody(sprite, palette, pose) {
  const [dx, dy] = pose.body;
  const cx = 41 + dx;
  const cy = 50 + dy;
  for (const x of [cx - 6, cx + 6]) {
    const foot = ellipse(x, cy + 8, 4.6, 3.4);
    paint(sprite, foot, (px, py) => palette.fur[py > cy + 10 ? 0 : 1], palette.line);
  }
  const body = ellipse(cx, cy, 11, 9.5);
  paint(sprite, body, rounded(cx, cy, 11, 9.5, palette.fur, [-0.6, -0.1, 0.7]), palette.line);
  const belly = overlap(body, ellipse(cx + 1.5, cy + 1, 6.5, 8));
  paint(sprite, belly, rounded(cx + 1.5, cy + 1, 6.5, 8, palette.ivory, [-0.65, -0.2]));
}

function headShape(kind, cx, cy) {
  const skull = union(ellipse(cx, cy, 17.5, 13.2), ellipse(cx + 1, cy + 4, 16.5, 10));
  if (kind === "water") {
    // Soft rounded cheeks, like droplets.
    return union(
      skull,
      stroke([cx - 13, cy + 4, 5], [cx - 16.5, cy + 6, 3], [cx - 18.5, cy + 4, 1.4]),
      stroke([cx + 13, cy + 4, 5], [cx + 16.5, cy + 6, 3], [cx + 18.5, cy + 4, 1.4]),
    );
  }
  // Spiky cheek tufts, like licks of flame.
  return union(
    skull,
    polygon([cx - 15, cy - 2], [cx - 21, cy + 4], [cx - 17, cy + 5], [cx - 20, cy + 10], [cx - 10, cy + 12]),
    polygon([cx + 15, cy - 2], [cx + 20.5, cy + 4], [cx + 17, cy + 5], [cx + 19.5, cy + 10], [cx + 10, cy + 12]),
  );
}

function forelockShape(kind, cx, cy) {
  const top = cy - 13;
  if (kind === "water") {
    // A little breaking wave.
    return union(
      ellipse(cx - 2, top + 1.5, 6, 2.5),
      stroke([cx - 7, top + 2, 2], [cx - 3, top - 1, 3.4], [cx + 2, top - 4, 2.8], [cx + 6.5, top - 4, 1.8], [cx + 8, top - 1.5, 1]),
    );
  }
  return union(
    ellipse(cx, top + 1, 6, 2.5),
    stroke([cx, top + 1, 3], [cx - 1, top - 2, 2.8], [cx + 1.5, top - 7, 0.7]),
    stroke([cx + 3, top + 2, 3], [cx + 5.5, top - 1, 1.8], [cx + 7, top - 4, 0.6]),
    stroke([cx - 3, top + 2, 3], [cx - 5.5, top, 1.8], [cx - 7, top - 3, 0.6]),
  );
}

function paintForelock(sprite, palette, kind, head, cx, cy) {
  const shape = forelockShape(kind, cx, cy);
  const shadow = overlap(head, (x, y) => shape(x, y - 1));
  const [, , , light, bright] = kind === "water" ? palette.fur : palette.tail;
  paint(sprite, shadow, palette.fur[1]);
  paint(sprite, shape, (x, y) => (shape(x + 1, y - 2) && shape(x - 1, y - 1) ? light : bright));
}

function paintEars(sprite, palette, { near, far, folded }, cx, cy) {
  if (folded) {
    paintEar(sprite, palette, [cx + 8, cy - 13], [cx + 18, cy + 3], far);
    paintEar(sprite, palette, [cx - 18, cy + 3], [cx - 8, cy - 13], near);
  } else {
    paintEar(sprite, palette, [cx + 3, cy - 10], [cx + 16, cy - 2], far);
    paintEar(sprite, palette, [cx - 17, cy - 2], [cx - 2, cy - 10], near);
  }
}

function paintHead(sprite, palette, kind, pose) {
  const cx = 40 + pose.head[0];
  const cy = 28 + pose.head[1];
  const head = headShape(kind, cx, cy);
  if (!pose.ears.folded) paintEars(sprite, palette, pose.ears, cx, cy);
  paint(sprite, forelockShape(kind, cx, cy), palette.fur[3], palette.line);
  paint(sprite, head, rounded(cx, cy, 17.5, 14, palette.fur, [-0.7, -0.25, 0.62]), palette.line);

  // Ivory shrine mask: two cheeks and a muzzle joined below the eyes.
  const mask = overlap(
    head,
    union(ellipse(cx - 8, cy + 11, 10.5, 9.4), ellipse(cx + 11, cy + 11, 9, 9.4), ellipse(cx + 2.5, cy + 9, 7, 8.4)),
  );
  paint(sprite, mask, rounded(cx, cy + 6, 17, 8, palette.ivory, [-0.86, -0.6]));
  paintForelock(sprite, palette, kind, head, cx, cy);
  if (pose.ears.folded) paintEars(sprite, palette, pose.ears, cx, cy);
  paintFace(sprite, palette, kind, pose, cx, cy);
}

// ---------------------------------------------------------------- fox faces

const EYES = {
  open: {
    near: [
      "..kkkk..",
      ".kkkkkk.",
      "kkWWkkkk",
      "kWWWWkkk",
      "kWWWWkkk",
      "kkWWkkkk",
      "kkkkkkkk",
      "kikkkWWk",
      "kiIIIWWk",
      ".kiIIik.",
      "..kkkk..",
    ],
    far: [
      "..kkk..",
      ".kkkkk.",
      "kkWWkkk",
      "kWWWWkk",
      "kWWWWkk",
      "kkWWkkk",
      "kkkkkkk",
      "kikkkWk",
      "kiIIIik",
      ".kiIik.",
      "..kkk..",
    ],
  },
  closed: {
    near: ["", "", "", "", "", "", "", "", "kk....kk", ".kk..kk.", "..kkkk.."],
    far: ["", "", "", "", "", "", "", "", "kk...kk", ".kk.kk.", "..kkk.."],
  },
  joy: {
    near: ["", "", "", "..kkkk..", ".kkkkkk.", "kkk..kkk", "kk....kk", "k......k"],
    far: ["", "", "", "..kkk..", ".kkkkk.", "kkk.kkk", "kk...kk", "k.....k"],
  },
  teary: {
    near: [
      "",
      "..kkkkk.",
      ".kkkkkkk",
      "kkWWWkkk",
      "kkWWWkkk",
      "kkWWWkWk",
      "kkkkkkkk",
      "kiIIIIik",
      "kWWIIWWk",
      "tWWWWWWt",
      ".tttttt.",
    ],
    far: [
      "",
      ".kkkkk.",
      "kkkkkkk",
      "kWWWkkk",
      "kWWWkkk",
      "kWWWkWk",
      "kkkkkkk",
      "kiIIIik",
      "kWWIWWk",
      "tWWWWWt",
      ".ttttt.",
    ],
  },
};

const MOUTHS = {
  smile: ["..kkk..", "...k...", "k..k..k", ".kk.kk."],
  laugh: ["..kkk..", "k..k..k", "kkkkkkk", ".krrrk.", ".krRrk.", "..kkk.."],
  frown: ["..kkk..", "...k...", "..kkk..", ".k...k."],
};

const BROW_DOTS = [".mm.", "mmmm"];
const TEMPLE_STRIPES = ["sss", "...", "ss."];
const BLUSH = ["b.b.", ".b.b"];

const FOREHEAD_MARKS = {
  water: ["..m..", "..m..", ".mmm.", ".mmm.", "..m.."],
  fire: ["m.m.m", "m.m.m", "mmmmm", ".mmm.", "..m.."],
};

function paintFace(sprite, palette, kind, pose, cx, cy) {
  const colors = {
    k: INK,
    W: WHITE,
    i: palette.iris[0],
    I: palette.iris[1],
    t: 0x9fe8ff,
    r: 0xd9405f,
    R: 0xff8f98,
    b: palette.blush,
    m: palette.mark,
    s: palette.fur[0],
  };
  const eyes = EYES[pose.eyes];
  stamp(sprite, eyes.near, cx - 11, cy - 5, colors);
  stamp(sprite, eyes.far, cx + 8, cy - 5, colors);
  stamp(sprite, MOUTHS[pose.mouth], cx - 1, cy + 5, colors);
  stamp(sprite, BLUSH, cx - 14, cy + 7, colors);
  stamp(sprite, BLUSH, cx + 14, cy + 7, colors);
  stamp(sprite, FOREHEAD_MARKS[kind], cx, cy - 7, colors);
  if (pose.eyes === "teary") {
    // Worried brows rise toward the middle.
    stamp(sprite, ["...mm", ".mmm.", "mm..."], cx - 9, cy - 8, colors);
    stamp(sprite, ["mm...", ".mmm.", "...mm"], cx + 8, cy - 8, colors);
    stamp(sprite, [".t.", "tWt", "ttt", ".t."], cx - 12, cy + 6, colors);
  } else {
    stamp(sprite, BROW_DOTS, cx - 10, cy - 8, colors);
    stamp(sprite, BROW_DOTS, cx + 9, cy - 8, colors);
    stamp(sprite, TEMPLE_STRIPES, cx - 17, cy - 2, colors);
  }
}

// ---------------------------------------------------------------- fox extras

function paintCollar(sprite, palette, pose) {
  const cx = 41 + pose.body[0];
  const cy = 42 + pose.head[1];
  const cord = without(ellipse(cx, cy - 1, 11, 4.5), ellipse(cx, cy - 4, 11, 4.5));
  paint(sprite, cord, (x) => palette.cord[Math.floor(x / 2) % 2], palette.line);
  const bell = ellipse(cx + 1, cy + 4, 2.6);
  paint(sprite, bell, rounded(cx + 1, cy + 4, 2.6, 2.6, GOLD.slice(1), [-0.4, 0.1, 0.6]), INK);
  setPixel(sprite, Math.floor(cx + 1), cy + 5, INK);
}

function paintPaws(sprite, palette, pose) {
  const cx = 41 + pose.body[0];
  const cy = 50 + pose.body[1];
  const paw = (x, y, rx = 3.2, ry = 3) => {
    paint(sprite, ellipse(x, y, rx, ry), (px, py) => palette.ivory[py > y + 1 ? 1 : 2], palette.line);
  };
  if (pose.paws === "raised") {
    for (const [side, x] of [[-1, cx - 16], [1, cx + 15]]) {
      const arm = stroke([cx + side * 7, cy + 1, 3], [cx + side * 12, cy - 1, 3], [x, cy - 5, 3.2]);
      paint(sprite, arm, palette.fur[2], palette.line);
      paint(sprite, ellipse(x, cy - 5.5, 3.6), palette.ivory[2], palette.line);
      stamp(sprite, ["b.b", ".b.", "bbb"], Math.floor(x) - 1, cy - 7, { b: palette.blush });
    }
  } else if (pose.paws === "together") {
    paw(cx - 1.5, cy + 2);
    paw(cx + 4, cy + 2);
  } else {
    paw(cx - 5, cy + 2.5);
    paw(cx + 7, cy + 2.5);
  }
}

const DROP = ["..l.", ".ll.", "lWbb", "lbbb", ".bb."];
const EMBER = [".l..", ".ll.", "lWlb", "bllb", ".bb."];
const SPARK = ["..l..", "..W..", "lWWWl", "..W..", "..l.."];

function paintParticles(sprite, palette, kind, pose) {
  const colors = { l: palette.tail[3], b: palette.tail[2], W: palette.tail[4] };
  const mote = kind === "water" ? DROP : EMBER;
  if (pose.name === "happy") {
    stamp(sprite, SPARK, 57, 9, colors);
    stamp(sprite, mote, 59, 18, colors);
    stamp(sprite, mote, 57, 51, colors);
  }
}

function drawFox(kind, pose) {
  const palette = kind === "water" ? WATER : FIRE;
  const sprite = createSprite(FOX_SIZE);
  if (kind === "water") paintWaterTail(sprite, palette, pose);
  else paintFireTail(sprite, palette, pose);
  paintBody(sprite, palette, pose);
  paintCollar(sprite, palette, pose);
  if (pose.paws !== "raised") paintPaws(sprite, palette, pose);
  paintHead(sprite, palette, kind, pose);
  if (pose.paws === "raised") paintPaws(sprite, palette, pose);
  paintParticles(sprite, palette, kind, pose);
  inkSilhouette(sprite, palette.line);
  return kind === "water" ? sprite : mirrored(sprite);
}

// Tinted contours separate the parts inside a fox. Where one meets the
// background it becomes the bold indigo outline.
function inkSilhouette(sprite, line) {
  const source = { ...sprite, data: sprite.data.slice() };
  const clear = (x, y) => getPixel(source, x, y) === CLEAR;
  for (let y = 0; y < sprite.height; y++) {
    for (let x = 0; x < sprite.width; x++) {
      if (getPixel(source, x, y) === line && touches(clear, x, y)) setPixel(sprite, x, y, INK);
    }
  }
}

// ---------------------------------------------------------------- icons

const CYAN_NOTE = {
  colors: { 1: 0x1a68b8, 2: 0x22a6d4, 3: 0x3fd9e4, 4: 0x9bf6ee, 5: 0xffffff },
  rows: [
    "................",
    ".......333......",
    "......34.33.....",
    ".....344..3.....",
    ".....344........",
    "....33443.......",
    "....334443......",
    "...33344433.....",
    "..2334444332....",
    "..23445554332...",
    "..23455554332...",
    "..23455554321...",
    "..22445543321...",
    "...222333211....",
    ".....11111......",
    "................",
  ],
};

const CORAL_NOTE = {
  colors: { 1: 0xab2459, 2: 0xf0465a, 3: 0xff7a55, 4: 0xffbe62, 5: 0xfffbd8 },
  rows: [
    "................",
    "........2.......",
    ".......22.......",
    "..2....232...2..",
    "..22..2332..22..",
    "..232.23332232..",
    ".12332234332321.",
    ".12333334433321.",
    ".12334344443321.",
    ".12344445544321.",
    ".12344555544321.",
    ".11234555543211.",
    "..112345543211..",
    "...1123333211...",
    ".....111111.....",
    "................",
  ],
};

const STREAK_FLAME = {
  colors: { 1: 0xd65a28, 2: 0xff9a2e, 3: 0xffc844, 4: 0xfff08a, 5: 0xffffff },
  rows: [
    "................",
    ".........1......",
    "........11......",
    ".......121......",
    "......1221......",
    ".....12221..1...",
    "....122321.11...",
    "...1223322121...",
    "...1233332221...",
    "..12334433321...",
    "..12344443321...",
    "..12344544321...",
    "..11234554321...",
    "...112344321....",
    "....1112211.....",
    "................",
  ],
};

const PAUSE = {
  colors: { 1: 0xc9d8f2, 2: WHITE },
  rows: [
    "................",
    "................",
    "................",
    "...2222..2222...",
    "...2222..2222...",
    "...2222..2222...",
    "...2222..2222...",
    "...2222..2222...",
    "...2222..2222...",
    "...2222..2222...",
    "...2222..2222...",
    "...1111..1111...",
    "...1111..1111...",
    "................",
    "................",
    "................",
  ],
};

const PLAY = {
  colors: PAUSE.colors,
  rows: [
    "................",
    "................",
    "....22..........",
    "....2222........",
    "....222222......",
    "....22222222....",
    "....2222222222..",
    "....22222222222.",
    "....22222222222.",
    "....2222222211..",
    "....22222211....",
    "....222211......",
    "....2211........",
    "....11..........",
    "................",
    "................",
  ],
};

const HELP = {
  colors: PAUSE.colors,
  rows: [
    "................",
    "................",
    "....2222222.....",
    "...222222222....",
    "...222...222....",
    "...111...222....",
    "........2222....",
    ".......2222.....",
    "......2222......",
    "......222.......",
    "......111.......",
    "................",
    "......222.......",
    "......111.......",
    "................",
    "................",
  ],
};

const SPARKLE = {
  colors: { 1: 0xbfe9ff, 2: WHITE },
  rows: [
    "................",
    "................",
    "................",
    ".......1........",
    ".......1........",
    ".......2........",
    "......222.......",
    "...112222211....",
    "......222.......",
    ".......2........",
    ".......1........",
    ".......1........",
    "................",
    "................",
    "................",
    "................",
  ],
};

const RIPPLE = {
  colors: { 1: 0x3fa9dc, 2: 0x8fe8f4, 3: WHITE },
  rows: [
    "................",
    "................",
    "................",
    "................",
    "....22333322....",
    "..22........22..",
    ".2....2332....2.",
    "2...22....22...2",
    "2...2......2...2",
    "1....11221.....1",
    ".1............1.",
    "..11........11..",
    "....11122111....",
    "................",
    "................",
    "................",
  ],
};

function drawIcon({ rows, colors }, outlined = true) {
  const sprite = createSprite(ICON_SIZE);
  stamp(sprite, rows, 0, 0, colors);
  if (outlined) outline(sprite, INK);
  return sprite;
}

function drawStar() {
  const sprite = createSprite(ICON_SIZE);
  const star = polygon([8, 0.8], [10, 6], [15.2, 8], [10, 10], [8, 15.2], [6, 10], [0.8, 8], [6, 6]);
  // Each arm is cut into a lit facet and a shaded facet.
  const facet = (x, y) => {
    const dx = x - 8;
    const dy = y - 8;
    return GOLD[(Math.abs(dy) > Math.abs(dx) ? dx < 0 : dy < 0) ? 3 : 2];
  };
  // A thin halo ring sits behind the four points.
  paint(sprite, without(ellipse(8, 8, 5.6), ellipse(8, 8, 4.4)), (x, y) => GOLD[x + y < 16 ? 2 : 1]);
  paint(sprite, star, facet, GOLD[0]);
  stamp(sprite, [".44.", "4444", "4444", ".44."], 6, 6, GOLD);
  outline(sprite, INK);
  return sprite;
}

function drawMoon() {
  const sprite = createSprite(ICON_SIZE);
  const crescent = without(ellipse(7.5, 8.5, 6.4), ellipse(10.4, 6.4, 5.4));
  paint(sprite, crescent, (x, y) => {
    const rim = Math.hypot(x - 7.5, y - 8.5);
    if (rim > 5.4) return GOLD[y > 9 ? 1 : 2];
    return GOLD[rim > 4.4 ? 3 : 4];
  });
  stamp(sprite, ["..3..", "..4..", "34443", "..4..", "..3.."], 9, 3, GOLD);
  outline(sprite, INK);
  return sprite;
}

function drawCoin() {
  const sprite = createSprite(ICON_SIZE);
  paint(sprite, ellipse(8, 8, 6.9), (x, y) => GOLD[x + y > 18 ? 1 : 3]);
  paint(sprite, ellipse(8, 8, 5.3), (x, y) => GOLD[x + y > 14 ? 3 : 1]);
  paint(sprite, ellipse(8, 8, 4.4), GOLD[2]);
  // A square shrine-coin hole with a bevel.
  stamp(sprite, ["1111", "1kk4", "1kk4", "4444"], 6, 6, { ...GOLD, k: INK });
  stamp(sprite, ["44", "4."], 4, 4, GOLD);
  outline(sprite, INK);
  return sprite;
}

// Atlas order, 32 pixels apart.
const ICONS = [
  drawIcon(CYAN_NOTE),
  drawIcon(CORAL_NOTE),
  drawStar(),
  drawMoon(),
  drawIcon(PAUSE),
  drawIcon(PLAY),
  drawIcon(HELP),
  drawCoin(),
  drawIcon(SPARKLE, false),
  drawIcon(RIPPLE, false),
  drawIcon(STREAK_FLAME),
];

// ---------------------------------------------------------------- font

// Glyphs sit in columns eight characters apart, nine rows tall.
const FONT_SHEETS = [
  [
    "ABCDEFGH",
    "..##..  #####.  .####.  #####.  ######  ######  .####.  ##..##",
    ".####.  ##..##  ##..##  ##..##  ##....  ##....  ##..##  ##..##",
    "##..##  ##..##  ##....  ##..##  ##....  ##....  ##....  ##..##",
    "##..##  ##..##  ##....  ##..##  ##....  ##....  ##....  ##..##",
    "######  #####.  ##....  ##..##  #####.  #####.  ##.###  ######",
    "##..##  ##..##  ##....  ##..##  ##....  ##....  ##..##  ##..##",
    "##..##  ##..##  ##....  ##..##  ##....  ##....  ##..##  ##..##",
    "##..##  ##..##  ##..##  ##..##  ##....  ##....  ##..##  ##..##",
    "##..##  #####.  .####.  #####.  ######  ##....  .#####  ##..##",
  ],
  [
    "IJKLMNOP",
    "######  ..####  ##..##  ##....  ##...## ##..##  .####.  #####.",
    "..##..  ....##  ##..##  ##....  ###.### ###.##  ##..##  ##..##",
    "..##..  ....##  ##.##.  ##....  ####### ###.##  ##..##  ##..##",
    "..##..  ....##  ####..  ##....  ####### ######  ##..##  ##..##",
    "..##..  ....##  ###...  ##....  ##.#.## ######  ##..##  #####.",
    "..##..  ....##  ####..  ##....  ##.#.## ##.###  ##..##  ##....",
    "..##..  ##..##  ##.##.  ##....  ##...## ##.###  ##..##  ##....",
    "..##..  ##..##  ##..##  ##....  ##...## ##..##  ##..##  ##....",
    "######  .####.  ##..##  ######  ##...## ##..##  .####.  ##....",
  ],
  [
    "QRSTUVWX",
    ".####.  #####.  .####.  ######  ##..##  ##..##  ##...## ##..##",
    "##..##  ##..##  ##..##  ..##..  ##..##  ##..##  ##...## ##..##",
    "##..##  ##..##  ##....  ..##..  ##..##  ##..##  ##...## ##..##",
    "##..##  ##..##  ###...  ..##..  ##..##  ##..##  ##.#.## .####.",
    "##..##  #####.  .####.  ..##..  ##..##  ##..##  ##.#.## ..##..",
    "##..##  ####..  ...###  ..##..  ##..##  ##..##  ####### .####.",
    "##.###  ##.##.  ....##  ..##..  ##..##  ##..##  ####### ##..##",
    "##..#.  ##..##  ##..##  ..##..  ##..##  .####.  ###.### ##..##",
    ".###.#  ##..##  .####.  ..##..  .####.  ..##..  ##...## ##..##",
  ],
  [
    "YZ012345",
    "##..##  ######  .####.  ..##..  .####.  .####.  ...###  ######",
    "##..##  ....##  ##..##  .###..  ##..##  ##..##  ..####  ##....",
    "##..##  ....##  ##..##  ####..  ....##  ....##  .##.##  ##....",
    "##..##  ...##.  ##.###  ..##..  ....##  ....##  ##..##  #####.",
    ".####.  ..##..  ######  ..##..  ...##.  ..###.  ##..##  ....##",
    "..##..  .##...  ###.##  ..##..  ..##..  ....##  ######  ....##",
    "..##..  ##....  ##..##  ..##..  .##...  ....##  ....##  ....##",
    "..##..  ##....  ##..##  ..##..  ##....  ##..##  ....##  ##..##",
    "..##..  ######  .####.  ######  ######  .####.  ....##  .####.",
  ],
  [
    "6789?/-+",
    ".####.  ######  .####.  .####.  .####.  ....##  ......  ......",
    "##..##  ....##  ##..##  ##..##  ##..##  ....##  ......  ......",
    "##....  ....##  ##..##  ##..##  ....##  ...##.  ......  ..##..",
    "##....  ...##.  ##..##  ##..##  ...##.  ...##.  ......  ..##..",
    "#####.  ...##.  .####.  .#####  ..##..  ..##..  ######  ######",
    "##..##  ..##..  ##..##  ....##  ..##..  .##...  ######  ######",
    "##..##  ..##..  ##..##  ....##  ......  .##...  ......  ..##..",
    "##..##  ..##..  ##..##  ##..##  ..##..  ##....  ......  ..##..",
    ".####.  ..##..  .####.  .####.  ..##..  ##....  ......  ......",
  ],
  [
    ":.![]'",
    "..      ..      ##      ####    ####    ##",
    "..      ..      ##      ##..    ..##    ##",
    "##      ..      ##      ##..    ..##    ##",
    "##      ..      ##      ##..    ..##    #.",
    "..      ..      ##      ##..    ..##    ..",
    "..      ..      ##      ##..    ..##    ..",
    "##      ..      ..      ##..    ..##    ..",
    "##      ##      ##      ##..    ..##    ..",
    "..      ##      ##      ####    ####    ..",
  ],
];

const GLYPH_WIDTH = 16;
const GLYPH_HEIGHT = 24;
const GLYPH_TOP = 3;

// Each glyph is centred in its cell using its own drawn width.
function drawFont(atlas) {
  for (const [characters, ...rows] of FONT_SHEETS) {
    [...characters].forEach((character, column) => {
      const glyph = rows.map((row) => row.slice(column * 8, column * 8 + 7).trimEnd());
      const width = Math.max(...glyph.map((row) => row.length));
      const sprite = createSprite(width, glyph.length);
      stamp(sprite, glyph, 0, 0, { "#": WHITE });
      const code = character.charCodeAt(0);
      const left = (code % 32) * GLYPH_WIDTH + (GLYPH_WIDTH - width * SCALE) / 2;
      const top = FONT_Y + Math.floor(code / 32) * GLYPH_HEIGHT + GLYPH_TOP;
      blit(atlas, sprite, left, top, SCALE);
    });
  }
}

// ---------------------------------------------------------------- app icon

const APP_ICON_SIZE = 64;
const APP_ICON_SCALE = 16;
const HORIZON = 47;

// Twilight from the top of the sky to the horizon, as [first row, colour].
const DUSK = [
  [0, 0x150d45], [8, 0x1b1157], [16, 0x23176b], [23, 0x2e1e80],
  [29, 0x432894], [34, 0x67359f], [38, 0xa24799], [41, 0xe8697f],
];
const LAKE = [[HORIZON, 0x2c2a86], [51, 0x1f1c6c], [57, 0x171352]];
const HILLS = 0x2e2380;

const STARS = [[32, 7], [41, 3], [52, 7], [58, 18], [55, 24],[14, 18], [9, 8], [3, 14], [4, 3], [60, 4]];
const CLOUD = ["....vvv.....", "..vvpppvv...", "vvpppppppvvv"];
// Dusk and moonlight on the water, as [x, y, width, colour].
const GLINTS = [
  [4, 50, 4, 0xf58a8c], [55, 49, 5, 0xf58a8c], [8, 54, 5, 0xf58a8c], [49, 53, 6, 0xf58a8c],
  [25, 60, 11, GOLD[2]], [29, 62, 5, GOLD[1]],
];

// Neighbouring bands meet in two checkered rows.
function banded(bands) {
  return (x, y) => {
    const row = y + 2 * ((Math.floor(x) + Math.floor(y)) % 2);
    return bands.findLast(([first], i) => i === 0 || first <= row)[1];
  };
}

function drawAppIcon(scale = APP_ICON_SCALE) {
  const icon = createSprite(APP_ICON_SIZE);
  paint(icon, () => true, banded(DUSK));
  paint(icon, polygon([0, 42], [4, 41], [12, 44], [24, 44], [24, 47], [0, 47]), HILLS);
  paint(icon, polygon([64, 42], [60, 41], [55, 44], [46, 47], [64, 47]), HILLS);
  paint(icon, (x, y) => y > HORIZON, banded(LAKE));
  stamp(icon, CLOUD, 53, 31, { v: 0x8a4aa8, p: 0xe07a9a });

  // The lake's crescent moon cradles the face.
  const crescent = without(ellipse(31, 31, 27), ellipse(35, 28, 25));
  paint(icon, crescent, (x, y) => GOLD[Math.hypot(x - 31, y - 31) > 25.6 ? 3 : 2]);

  for (const [x, y] of STARS) setPixel(icon, x, y, 0xc9d8ff);
  for (const [x, y, width, color] of GLINTS) stamp(icon, ["g".repeat(width)], x, y, { g: color });
  stamp(icon, SPARK, 50, 12, { l: 0x8fb4ff, W: WHITE });

  const pose = { ...POSES[0], mouth: "laugh" };
  const face = createSprite(FOX_SIZE);
  paintCollar(face, WATER, pose);
  paintHead(face, WATER, "water", pose);
  inkSilhouette(face, WATER.line);
  blit(icon, face, -8, 7, 1);

  if (scale === 1) return icon;
  const enlarged = createSprite(APP_ICON_SIZE * scale);
  blit(enlarged, icon, 0, 0, scale);
  return enlarged;
}

// ---------------------------------------------------------------- output

function drawAtlas() {
  const atlas = createSprite(ATLAS_WIDTH, ATLAS_HEIGHT);
  ["water", "fire"].forEach((kind, row) => {
    POSES.forEach((pose, column) => {
      const frame = FOX_SIZE * SCALE;
      blit(atlas, drawFox(kind, pose), column * frame, row * frame, SCALE);
    });
  });
  ICONS.forEach((icon, column) => blit(atlas, icon, column * ICON_SIZE * SCALE, ICON_Y, SCALE));
  drawFont(atlas);
  return atlas;
}

function pngChunk(type, body) {
  const chunk = Buffer.alloc(body.length + 12);
  chunk.writeUInt32BE(body.length, 0);
  chunk.write(type, 4, "latin1");
  body.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, body.length + 8)), body.length + 8);
  return chunk;
}

// A sprite with transparent pixels becomes RGBA, a fully opaque one RGB.
function encodePng({ width, height, data }) {
  const channels = data.includes(CLEAR) ? 4 : 3;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8); // 8 bit RGBA or RGB, no interlace

  // One leading zero per row selects PNG filter "none".
  const stride = width * channels + 1;
  const raw = Buffer.alloc(stride * height);
  data.forEach((color, i) => {
    if (color === CLEAR) return;
    const offset = Math.floor(i / width) * stride + 1 + (i % width) * channels;
    raw.writeUIntBE(color, offset, 3);
    if (channels === 4) raw[offset + 3] = 255;
  });

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function writePng(path, sprite) {
  const png = encodePng(sprite);
  writeFileSync(path, png);
  console.log(`${path}: ${sprite.width}x${sprite.height}, ${png.length} bytes`);
}

const asset = (name) => fileURLToPath(new URL(`../examples/wispwake/assets/${name}`, import.meta.url));
const paths = process.argv.slice(2);
const [atlasPath, iconPath, faviconPath] = paths.length ? paths : ["atlas.png", "icon.png", "favicon.png"].map(asset);
writePng(atlasPath, drawAtlas());
if (iconPath) writePng(iconPath, drawAppIcon());
if (faviconPath) writePng(faviconPath, drawAppIcon(1));
