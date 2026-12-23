// The cast. The sandpiper is described once on a 32 x 32 grid and painted at any
// scale, so the player sprite and the app icon are the same bird.

import { blit, createCanvas, ellipse, outline, overlap, paint, polygon, setPixel, stamp, stroke, union } from "./canvas.mjs";

const INK = 0x2a1648;
const FEATHER = [0xa58fc4, 0xd3c0dd, 0xf3e8ec, 0xfffaf0, 0xffffff];
const WING = [0x7d4560, 0xb06a62, 0xd99a6c, 0xf3c78e];
const SCARF = [0x0b6f86, 0x14a3a8, 0x3fd3c4, 0xa2f5df];
const CORAL = [0xa3264f, 0xdc3f51, 0xff6657, 0xff9a74, 0xffd0a0];
const BLUSH = 0xffa3a0;

// Stepped light on a rounded form, lit from the sun at the upper right.
function rounded(cx, cy, rx, ry, ramp, steps) {
  return (x, y) => {
    const light = (0.35 * (x - cx)) / rx - (0.9 * (y - cy)) / ry;
    return ramp[steps.filter((step) => light > step).length];
  };
}

// ------------------------------------------------------------ the sandpiper

// Legs are hip, knee, heel and toe. `tilt` leans the whole body in degrees.
const POSES = {
  stride: {
    lift: 0,
    tilt: 0,
    wing: "folded",
    scarf: [[15.5, 13.2], [11, 10.2], [7, 10.6], [2.5, 8.2]],
    far: [[12.5, 22], [9.5, 25.5], [6, 28], [4, 26.6]],
    near: [[15, 22], [18.8, 25.6], [20.5, 31.4], [23.4, 31.4]],
  },
  gather: {
    lift: -1,
    tilt: 0,
    wing: "folded",
    scarf: [[15.5, 13.2], [11, 11.4], [7, 8.8], [2.5, 10.4]],
    far: [[15, 22], [18.4, 24.6], [15.4, 27.6], [17.8, 28.6]],
    near: [[13, 22], [12.2, 26.6], [13.5, 31.4], [16.5, 31.4]],
  },
  leap: {
    lift: 0,
    tilt: -14,
    wing: "raised",
    scarf: [[15.5, 13.2], [11.5, 11], [7.5, 12.6], [3.8, 11.2]],
    far: [[11.5, 22], [8.6, 25], [4.8, 26.4], [2.4, 28.2]],
    near: [[14, 22.5], [13.4, 26.2], [9, 27.8], [6.8, 29.8]],
  },
  crash: {
    lift: 1,
    tilt: -10,
    wing: "flung",
    startled: true,
    scarf: [[15.5, 13.2], [11.5, 10], [10.5, 6], [6.5, 3.4]],
    far: [[12, 23], [8.4, 26], [6.4, 31.4], [3.6, 31.4]],
    near: [[15.5, 23], [20, 26.2], [23, 31.4], [26, 30.2]],
  },
};

// The first point is the shoulder and the fifth is the wingtip.
const WINGS = {
  folded: [[17.4, 14.2], [18, 17.6], [14.6, 20.6], [8.5, 20.8], [2.6, 18.4], [7, 15.4], [12, 13.4]],
  raised: [[17, 16.6], [12.6, 19], [8.4, 16.6], [6.2, 10.6], [7.4, 3.4], [11.4, 7.2], [15, 12]],
  flung: [[17, 17], [13, 20], [8, 19], [3.6, 14.4], [3.6, 8.6], [8.4, 9.6], [13, 12.6]],
};

export function drawBird(name, scale = 1) {
  const pose = POSES[name];
  const canvas = createCanvas(32 * scale, 32 * scale);
  const body = createCanvas(canvas.width, canvas.height);

  const turn = (pose.tilt * Math.PI) / 180;
  const posed = (callback) => (x, y, ...pixel) => {
    const dx = x - 15;
    const dy = y - pose.lift - 17;
    return callback(15 + dx * Math.cos(turn) + dy * Math.sin(turn), 17 + dy * Math.cos(turn) - dx * Math.sin(turn), ...pixel);
  };
  const draw = (shape, color, layer = body) =>
    paint(layer, posed(shape), typeof color === "function" ? posed(color) : color, scale);

  const torso = union(ellipse(14, 17.2, 8, 5.7, -14), polygon([8, 13.4], [1.6, 14.6], [2, 17.2], [9, 21.6]));
  const neck = polygon([13, 13], [16.5, 8], [25, 11], [21.4, 18]);
  const head = ellipse(20.4, 8.6, 5.1, 4.9);

  draw(union(torso, neck), rounded(14, 17.2, 8, 5.7, FEATHER, [-0.62, -0.2, 0.3, 0.95]));
  draw(head, rounded(20.4, 8.6, 5.1, 4.9, FEATHER, [-1.2, -0.72, -0.3, 0.6]));
  // A sandy cap and a pale brow above the eye.
  draw(overlap(head, (x, y) => y < 6.6 + (x - 20) * -0.28), rounded(20, 6, 5, 4, WING, [-0.6, -0.1, 0.5]));

  // The wing carries its own contour so it reads against the white body.
  const wing = WINGS[pose.wing];
  const [shoulder, , , , tip] = wing;
  const reach = Math.hypot(shoulder[0] - tip[0], shoulder[1] - tip[1]);
  const plumage = createCanvas(canvas.width, canvas.height);
  draw(polygon(...wing), (x, y) => {
    const along = Math.hypot(x - shoulder[0], y - shoulder[1]) / reach;
    if (Math.abs(along - 0.58) < 0.05) return FEATHER[3];
    return WING[along > 0.8 ? 0 : along > 0.58 ? 1 : along > 0.3 ? 2 : 3];
  }, plumage);
  outline(plumage, WING[0]);
  blit(body, plumage, 0, 0);

  const tail = pose.scarf.map(([x, y], i) => [x, y, [1.5, 1.35, 1.45, 1.1][i]]);
  const under = pose.scarf.map(([x, y], i) => [x, y + 0.8, [1, 0.8, 0.8, 0.5][i]]);
  draw(stroke(...tail), SCARF[2]);
  draw(overlap(stroke(...tail), stroke(...under)), SCARF[1]);
  const band = polygon([15, 11.4], [18.6, 13], [24.4, 13], [24, 15.4], [18.4, 15.8], [14.2, 14]);
  draw(band, (x, y) => (y > 14.6 ? SCARF[1] : y < 13.4 && x > 19 ? SCARF[3] : SCARF[2]));

  outline(body, INK, Math.max(1, Math.round(scale * 0.6)));

  // Bill and eye come after the contour, which would thicken them.
  if (pose.startled) {
    draw(polygon([25, 8.6], [27.6, 7.8], [27.2, 10.6], [25, 10.2]), CORAL[2]);
    draw(polygon([24.6, 6.8], [30.4, 4.6], [30.6, 5.8], [25, 9]), INK);
    draw(polygon([24.6, 9.6], [29.8, 11.2], [29.4, 12.4], [24, 11.6]), INK);
    draw(ellipse(21.6, 8.2, 2.3), INK);
    draw(ellipse(21.6, 8.2, 1.6), 0xffffff);
    draw(ellipse(22, 8.3, 0.75), INK);
  } else {
    draw(polygon([24.6, 8], [30.8, 10.8], [31, 12], [24.4, 11.2]), INK);
    draw(polygon([25, 8.4], [29, 10.1], [29, 10.7], [25, 9.8]), 0x7b5a96);
    draw(ellipse(22.2, 8.4, 1.25, 1.55), INK);
    draw(ellipse(22.6, 7.6, 0.65), 0xffffff);
    draw(ellipse(20.6, 11, 1.3, 0.75), BLUSH);
  }

  for (const [leg, color] of [[pose.far, 0x7b4a78], [pose.near, INK]]) {
    paint(canvas, stroke(...leg.map(([x, y]) => [x, y, 0.62])), color, scale);
  }
  blit(canvas, body, 0, 0);
  return canvas;
}

// ----------------------------------------------------------------- the crab

export function drawCrab(step) {
  const canvas = createCanvas(24, 20);
  const legs = step
    ? [[8, 15, 4, 16, 3, 19], [11, 16, 9, 17, 8, 19], [16, 16, 18, 17, 17, 19], [18, 15, 21, 15, 22, 19]]
    : [[8, 15, 5, 16, 5, 19], [11, 16, 10, 17, 11, 19], [16, 16, 16, 17, 14, 19], [18, 15, 20, 15, 20, 19]];
  const shell = union(ellipse(13, 12.8, 7.6, 4.6), ellipse(13, 11, 5.6, 3.6));

  // Arms, then pincers. The leading claw is the big one.
  paint(canvas, stroke([7, 13, 1.1], [3.8, 11.5, 1]), CORAL[1]);
  paint(canvas, stroke([19, 13, 1.1], [21.4, 10.5, 0.9]), CORAL[1]);
  paint(canvas, ellipse(4, 7.4, 3.1, 3.4), rounded(4, 7.4, 3.1, 3.4, CORAL, [-0.7, -0.25, 0.35, 0.8]));
  paint(canvas, ellipse(21, 8, 2.1, 2.5), rounded(21, 8, 2.1, 2.5, CORAL, [-0.7, -0.25, 0.35, 0.8]));
  // Eye stalks.
  paint(canvas, stroke([10.5, 9, 0.8], [10, 5, 0.8]), CORAL[2]);
  paint(canvas, stroke([15.5, 9, 0.8], [16, 5, 0.8]), CORAL[2]);
  paint(canvas, union(ellipse(10, 4, 1.8, 2), ellipse(16, 4, 1.8, 2)), 0xffffff);
  paint(canvas, shell, rounded(13, 12, 7.6, 5, CORAL, [-0.72, -0.3, 0.2, 0.68]));
  outline(canvas, INK);
  // Dark notches split the pincers. The leading one snaps wider on each other step.
  stamp(canvas, step ? ["KKK", "KK.", ".KK"] : [".K.", ".K.", ".K."], 2, 4, { K: INK });
  stamp(canvas, ["K", "K"], 21, 6, { K: INK });

  for (const [ax, ay, bx, by, cx, cy] of legs) {
    paint(canvas, stroke([ax + 0.5, ay + 0.5, 0.7], [bx + 0.5, by + 0.5, 0.6], [cx + 0.5, cy + 0.5, 0.6]), INK);
  }
  // Pupils look left over a wide grin, with freckles on the shell.
  stamp(canvas, ["KK....KK", "KK....KK"], 8, 3, { K: INK });
  stamp(canvas, ["K......K", ".KKKKKK."], 9, 12, { K: INK });
  stamp(canvas, ["o..", "..o"], 16, 10, { o: CORAL[4] });
  return canvas;
}

// ------------------------------------------------------------------ effects

export function drawSpark() {
  const canvas = createCanvas(10, 10);
  stamp(canvas, [
    "....gg....",
    "....yy....",
    ".o..yy..o.",
    "..gywwyg..",
    "gyywwwwyyg",
    "gyywwwwyyg",
    "..gywwyg..",
    ".o..yy..o.",
    "....yy....",
    "....gg....",
  ], 0, 0, { o: 0xff8a4c, g: 0xffb638, y: 0xffe58a, w: 0xffffff });
  return canvas;
}

export function drawFlock() {
  const canvas = createCanvas(28, 12);
  const colors = { K: 0x4a2a74, w: 0xfff4e4, s: 0xcdb2dc, o: 0xff9d5c };
  stamp(canvas, [
    ".KKK.........KKK",
    "KwwwKK.....KKwwK",
    ".KKswwK...KwwsK.",
    "...KKswKKKwsKK..",
    ".....KwwwwwKo...",
    "......KKKKK.....",
  ], 10, 1, colors);
  stamp(canvas, ["KK...KK", ".wK.Kw.", "..KwK.."], 1, 0, colors);
  stamp(canvas, ["KK...KK", ".wK.Kw.", "..KwK.."], 3, 8, colors);
  return canvas;
}

export function drawShadow() {
  const canvas = createCanvas(20, 6);
  const rings = [[10, 3, 40], [8, 2.3, 80], [5.5, 1.4, 120]];
  for (const [rx, ry, alpha] of rings) {
    const ring = ellipse(10, 3, rx, ry);
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 20; x++) if (ring(x + 0.5, y + 0.5)) setPixel(canvas, x, y, 0x4a1f55, alpha);
    }
  }
  return canvas;
}
