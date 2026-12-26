// How Foxfire sounds. `cues` answers the events named at the top of src/trail.blood. platform/web/sound.mjs
// explains the parts, and export.json says where the recordings are.

// A pentatonic step up for each event level.
const SCALE = [1, 1.122, 1.26, 1.498, 1.682, 2, 2.245, 2.52]

export const cues = {
  1: { sound: "jump", pitch: [1, 1.21] },
  2: { sound: "wisp", gain: 0.3, pitch: [0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.26] },
  3: [{ sound: "impact", gain: 0.58 }, { noise: [1800, 120], time: 0.35, gain: 0.25 }],
  4: [
    { tone: [392, 588], wave: "triangle", time: 0.2, gain: 0.2, pitch: SCALE },
    { tone: [1176], wave: "sine", time: 0.34, gain: 0.07, after: 0.05, pitch: SCALE },
  ],
  5: [
    { noise: [500, 5600], time: 0.36, gain: 0.26 },
    { tone: [160, 420], wave: "sawtooth", time: 0.24, gain: 0.05 },
  ],
  6: [
    { noise: [4200, 260], time: 0.24, gain: 0.3 },
    { tone: [294], wave: "triangle", time: 0.18, gain: 0.16, pitch: SCALE },
  ],
  7: [
    { tone: [659], wave: "triangle", time: 0.14, gain: 0.14 },
    { tone: [988], wave: "triangle", time: 0.32, gain: 0.14, after: 0.09 },
  ],
  8: { noise: [900, 200], time: 0.16, gain: 0.22 },
  9: [
    { tone: [392], wave: "triangle", time: 0.9, gain: 0.15 },
    { tone: [588], wave: "triangle", time: 0.9, gain: 0.15, after: 0.12 },
    { tone: [784], wave: "triangle", time: 1.2, gain: 0.15, after: 0.24 },
  ],
}
