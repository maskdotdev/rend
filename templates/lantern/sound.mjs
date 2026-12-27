// How Lantern sounds. The numbers are the events at the top of src/lantern.blood. platform/web/sound.mjs in Rend
// explains the parts. Everything is made while you play, so there are no recordings to load.

// A pentatonic step up for each level, so a long chain climbs a scale.
const SCALE = [1, 1.122, 1.26, 1.498, 1.682, 2, 2.245, 2.52]

export const cues = {
  // A spark, like a small glass bell.
  1: [
    { tone: [587], time: 0.32, gain: 0.13, pitch: SCALE },
    { tone: [1762], time: 0.16, gain: 0.035, after: 0.012, pitch: SCALE },
  ],
  // The chain is worth more.
  2: [
    { tone: [880], wave: "triangle", time: 0.22, gain: 0.08, after: 0.06 },
    { tone: [1320], wave: "triangle", time: 0.4, gain: 0.07, after: 0.14 },
  ],
  // A thorn.
  3: [
    { noise: [1400, 90], time: 0.32, gain: 0.3 },
    { tone: [196, 73], wave: "triangle", time: 0.38, gain: 0.22 },
  ],
  // A chain is lost with the spark that got away.
  4: { tone: [330, 220], time: 0.24, gain: 0.06 },
  // The night is over.
  5: [
    { tone: [440], wave: "triangle", time: 0.8, gain: 0.12 },
    { tone: [659], wave: "triangle", time: 0.9, gain: 0.12, after: 0.13 },
    { tone: [880], wave: "triangle", time: 1.3, gain: 0.12, after: 0.26 },
  ],
  // The last light went out.
  6: [
    { tone: [294, 277], time: 0.6, gain: 0.13, after: 0.12 },
    { tone: [220, 196], time: 1.1, gain: 0.13, after: 0.42 },
  ],
}
