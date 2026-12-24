// Variable-width adaptive differential PCM for short mono 16-bit sound cues.
//
// Layout: i16le first sample, u16le initial step, then (count - 1) codes
// packed LSB first. The high bit marks a negative difference.
//
//   delta = ((2 * mag + 1) * step) >> width       pred = clamp16(pred +/- delta)
//   step  = clamp((step * SCALE[mag >> (width - 5)] + 128) >> 8, half, 65535)
//
// All decoder maths fits in signed 32-bit integers. At the minimum step the
// deltas are exact integers, so silence and very quiet tails are lossless.


const STEP_MAX = 65535;
const HEADER = 4;

// Step multipliers in 1/256ths: gentle decay, fast attack for impact transients.
const SCALE = [
  242, 242, 243, 244, 246, 248, 251, 254,
  264, 274, 290, 320, 360, 430, 510, 620,
];

const BEAM = 16;

export function decodeCue(buf, count, width) {
  if (![5, 6, 7].includes(width)) throw Error("Unsupported cue width")
  const half = 1 << (width - 1)
  const STEP_MIN = half
  const out = Buffer.alloc(count * 2);
  if (count === 0) return out;
  let pred = buf.readInt16LE(0);
  let step = buf.readUInt16LE(2);
  let pos = HEADER, acc = 0, bits = 0;
  out.writeInt16LE(pred, 0);
  for (let i = 1; i < count; i++) {
    if (bits < width) { acc |= buf[pos++] << bits; bits += 8; }
    const mag = acc & (half - 1);
    const delta = ((2 * mag + 1) * step) >> width;
    pred += (acc & half) ? -delta : delta;
    if (pred > 32767) pred = 32767; else if (pred < -32768) pred = -32768;
    step = (step * SCALE[mag >> (width - 5)] + 128) >> 8;
    if (step < STEP_MIN) step = STEP_MIN; else if (step > STEP_MAX) step = STEP_MAX;
    out.writeInt16LE(pred, i * 2);
    acc >>= width;
    bits -= width;
  }
  return out;
}

// Beam search minimising total squared error. The beam is seeded with a geometric
// spread of initial steps, so the best starting step falls out of the same search.
export function encodeCue(pcm, width) {
  if (![5, 6, 7].includes(width)) throw Error("Unsupported cue width")
  const half = 1 << (width - 1)
  const STEP_MIN = half
  if (pcm.length & 1) throw new RangeError('encodeCue: PCM16 length must be even');
  const count = pcm.length >> 1;
  const codes = Math.max(0, count - 1);
  const out = Buffer.alloc(HEADER + Math.ceil(codes * width / 8));
  out.writeUInt16LE(STEP_MIN, 2);
  if (count === 0) return out;
  const first = pcm.readInt16LE(0);
  out.writeInt16LE(first, 0);
  if (codes === 0) return out;

  let P = new Int32Array(BEAM), nP = new Int32Array(BEAM);     // predictor
  let S = new Int32Array(BEAM), nS = new Int32Array(BEAM);     // step
  let C = new Float64Array(BEAM), nC = new Float64Array(BEAM); // squared error
  const trace = new Uint16Array(codes * BEAM);                 // parent << width | code
  const seeds = new Int32Array(BEAM);
  for (let j = 0; j < BEAM; j++) {
    seeds[j] = Math.min(STEP_MAX, Math.round(STEP_MIN * 2 ** (12 * j / (BEAM - 1))));
  }
  P.fill(first);
  S.set(seeds);

  let live = BEAM;
  for (let i = 0; i < codes; i++) {
    const x = pcm.readInt16LE((i + 1) * 2);
    const row = i * BEAM;
    let kept = 0;
    for (let s = 0; s < live; s++) {
      const p = P[s], st = S[s];
      // Check the nearest three difference levels per surviving path.
      const q = Math.max(-half, Math.min(half - 1, Math.floor((x - p) * half / st)));
      const hi = Math.min(half - 1, q + 1);
      for (let k = Math.max(-half, q - 1); k <= hi; k++) {
        const mag = k < 0 ? ~k : k;
        const delta = ((2 * mag + 1) * st) >> width;
        let pred = k < 0 ? p - delta : p + delta;
        if (pred > 32767) pred = 32767; else if (pred < -32768) pred = -32768;
        const cost = C[s] + (x - pred) * (x - pred);
        if (kept === BEAM && cost >= nC[BEAM - 1]) continue;
        let step = (st * SCALE[mag >> (width - 5)] + 128) >> 8;
        if (step < STEP_MIN) step = STEP_MIN; else if (step > STEP_MAX) step = STEP_MAX;

        // Merge paths that reach an identical decoder state; keep the cheaper one.
        let at = 0;
        while (at < kept && (nP[at] !== pred || nS[at] !== step)) at++;
        if (at < kept) {
          if (nC[at] <= cost) continue;
        } else if (kept < BEAM) {
          kept++;
        } else {
          at = BEAM - 1;
        }
        // Insertion keeps the beam sorted, cheapest path first.
        for (; at > 0 && nC[at - 1] > cost; at--) {
          nP[at] = nP[at - 1];
          nS[at] = nS[at - 1];
          nC[at] = nC[at - 1];
          trace[row + at] = trace[row + at - 1];
        }
        nP[at] = pred;
        nS[at] = step;
        nC[at] = cost;
        trace[row + at] = (s << width) | (k < 0 ? half | mag : mag);
      }
    }
    live = kept;
    let t = P; P = nP; nP = t;
    t = S; S = nS; nS = t;
    t = C; C = nC; nC = t;
  }

  // Walk back from the cheapest path, writing each code at its bit offset.
  let slot = 0;
  for (let i = codes - 1; i >= 0; i--) {
    const entry = trace[i * BEAM + slot];
    const bit = i * width, at = HEADER + (bit >> 3);
    const packed = (entry & (half * 2 - 1)) << (bit & 7);
    out[at] |= packed & 255;
    if (packed > 255) out[at + 1] |= packed >> 8;
    slot = entry >> width;
  }
  out.writeUInt16LE(seeds[slot], 2);
  return out;
}
