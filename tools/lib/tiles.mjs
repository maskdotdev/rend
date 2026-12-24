import { Writer } from "./rans.mjs";

const EMPTY = [0, 0, 0, 0];

const median = (a, b, c) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

const alphaTable = (l, u) => (l % 15 || u % 15 ? 3 : l !== u ? 2 : l ? 1 : 0);

const greenTable = (L, U) => (L[3] && U[3] ? (Math.abs(L[1] - U[1]) <= 1 ? 4 : 5) : 6);

function predict(L, U, UL, last) {
  if (L[3] && U[3] && UL[3]) return [0, 1, 2].map((c) => median(L[c], U[c], L[c] + U[c] - UL[c]));
  return L[3] ? L : U[3] ? U : last;
}

function packTile(w, { width, height, rgba }) {
  const at = (x, y) => {
    if (x < 0 || y < 0) return EMPTY;
    const i = (y * width + x) * 4;
    return rgba.subarray(i, i + 4);
  };
  let last = EMPTY;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [L, U, UL] = [at(x - 1, y), at(x, y - 1), at(x - 1, y - 1)];
      const pixel = at(x, y);
      const [r, g, b, a] = pixel;
      w.put(alphaTable(L[3], U[3]), a);
      if (!a) continue;
      const P = predict(L, U, UL, last);
      const dg = (g - P[1] + 16) % 16;
      w.put(greenTable(L, U), dg);
      w.put(7, (r - P[0] - dg + 32) % 16);
      w.put(8, (b - P[2] - dg + 32) % 16);
      last = pixel;
    }
  }
}

export function packTiles(tiles) {
  const w = new Writer(9);
  for (const tile of tiles) packTile(w, tile);
  return w.finish();
}
