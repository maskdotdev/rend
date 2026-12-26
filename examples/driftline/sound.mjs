// How Driftline sounds. `cues` answers the events named at the top of src/road.blood and `voice`
// makes the sounds that never stop. platform/web/sound.mjs explains the parts, and export.json says where
// the recordings are.

// A pentatonic step up for each event level.
const SCALE = [1, 1.122, 1.26, 1.498, 1.682, 2, 2.245, 2.52]

export const cues = {
  1: { sound: "pass", gain: 0.26 },
  2: [
    { sound: "pass", gain: 0.42, pitch: [1.1, 1.14, 1.18, 1.22, 1.26, 1.3, 1.34, 1.4] },
    { tone: [784], wave: "triangle", time: 0.16, gain: 0.13, pitch: SCALE },
  ],
  3: [
    { noise: [500, 5200], time: 0.42, gain: 0.2 },
    { tone: [330, 990], wave: "sawtooth", time: 0.26, gain: 0.06 },
  ],
  4: [{ sound: "impact", gain: 0.62 }, { noise: [2600, 120], time: 0.5, gain: 0.3 }],
  5: { noise: [3800, 1500], band: 3, time: 0.16, gain: 0.2 },
  6: { noise: [2400, 700], band: 9, time: 0.75, gain: 0.5 },
  7: { noise: [1300, 2300], band: 7, time: 0.14, gain: 0.3 },
  8: [
    { noise: [300, 4200], time: 0.5, gain: 0.3 },
    { tone: [70, 190], wave: "sawtooth", time: 0.4, gain: 0.12 },
  ],
  9: [
    { tone: [659], wave: "triangle", time: 0.12, gain: 0.15, pitch: SCALE },
    { tone: [988], wave: "triangle", time: 0.24, gain: 0.15, after: 0.08, pitch: SCALE },
  ],
  10: [
    { tone: [523], wave: "square", time: 0.12, gain: 0.07 },
    { tone: [784], wave: "square", time: 0.12, gain: 0.07, after: 0.1 },
    { tone: [1047], wave: "square", time: 0.34, gain: 0.07, after: 0.2 },
  ],
  11: { tone: [1320], wave: "square", time: 0.07, gain: 0.07 },
  12: [
    { tone: [523], wave: "triangle", time: 0.9, gain: 0.16 },
    { tone: [659], wave: "triangle", time: 0.9, gain: 0.16, after: 0.12 },
    { tone: [784], wave: "triangle", time: 1.1, gain: 0.16, after: 0.24 },
    { tone: [1047], wave: "triangle", time: 1.3, gain: 0.16, after: 0.36 },
  ],
  13: { tone: [1900, 1500], wave: "square", time: 0.03, gain: 0.03 },
}

/** The fields of World that `voice` reads. */
export const reads = ["outcome", "speed", "slide", "burning"]

// Four gears, each pulling from low revs again. The tires sing louder the further the tail is out.
export function voice(car) {
  if (car.outcome) return {}
  const speed = car.speed / 3700
  const gear = Math.min(3, Math.floor(speed * 4))
  const slide = Math.abs(car.slide) / 1000
  const boost = car.burning ? 1 : 0
  const revs = 52 + (speed * 4 - gear) * 58 + gear * 9
  return {
    engine: { tone: revs, wave: "sawtooth", gain: 0.045 + boost * 0.02 },
    block: { tone: revs / 2, wave: "square", gain: 0.035 },
    wind: { noise: 300 + speed * speed * 1500, gain: speed * speed * 0.09 + boost * 0.08 },
    ...(slide > 0.08 && { tires: { noise: 1500 + slide * 900, band: 8, gain: 0.08 + slide * 0.32 } }),
  }
}
