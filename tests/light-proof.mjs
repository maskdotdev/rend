// Usage: node --test tests/light-proof.mjs
import assert from "node:assert/strict"
import { test } from "node:test"
import { verifyLightProof } from "../tools/export/light-proof.mjs"

const memory = {
  namedLimitBytes: 1572864, headlessLimitBytes: 1363148,
  activeLimitBytes: 10485760, peakLimitBytes: 10485760, poolLimitBytes: 114688,
}
const headless = { headlessBytes: 1310720, poolBytes: 114688, rounds: 120, ticks: 36000, elapsedNs: 62900000 }
const ACTIVE = 9437184, PEAK = 9502720

const QUIT = 107 // The first sample after Command-Q.

/**
 * Timing like a real trial: 107 samples about 54 ms apart, growing until 800 ms, then 40 while the game closes.
 * R goes down at 750.722 ms. The median covers samples 19 to 82.
 */
function trial(change = {}) {
  const samples = Array.from({ length: QUIT + 40 }, (_, i) => {
    const early = i < 13, ms = i < QUIT ? 92.27 + i * 54.25 : 5846.9 + (i - QUIT) * 1.1
    return { bytes: early ? 6291456 + i * 16384 : ACTIVE, ms, peakBytes: early ? 6553600 + i * 16384 : PEAK }
  })
  return {
    activeBytes: ACTIVE, beganMs: 820, best: 1, elapsedMs: 5846.342, peakBytes: PEAK, phase: 2, pid: 79711,
    playMs: 5095.62, samples, score: 1, ticks: 302, ...change,
  }
}

/** A trial with edited samples. Claims stay as they were unless given. */
function sampled(edit, change) {
  const run = trial(change)
  return { ...run, samples: edit(run.samples) ?? run.samples }
}

const refuses = (run, why) => assert.throws(() => verifyLightProof(memory, headless, [run]), why)
const accepts = run => verifyLightProof(memory, headless, [run])

test("a headless run alone makes a proof without live figures", () => {
  assert.deepEqual(verifyLightProof(memory, headless), { ...headless, trials: 0 })
})

test("live trials add the highest figures of any run", () => {
  const heavy = bytes => sampled(all => all.map(s => ({ ...s, bytes, peakBytes: PEAK })), { activeBytes: bytes, pid: 2 })
  const spiky = sampled(all => { all.at(-1).peakBytes = PEAK + 16384 }, { peakBytes: PEAK + 16384, pid: 3 })
  const proof = verifyLightProof(memory, headless, [trial(), heavy(ACTIVE + 16384), spiky])
  assert.deepEqual(proof, { ...headless, trials: 3, activeBytes: ACTIVE + 16384, peakBytes: PEAK + 16384 })
  assert.deepEqual(JSON.parse(JSON.stringify(proof)), proof)
})

test("headless memory stays strictly below its limit", () => {
  const measured = headlessBytes => () => verifyLightProof(memory, { ...headless, headlessBytes })
  assert.equal(measured(1363147)().headlessBytes, 1363147)
  assert.throws(measured(1363148), /headlessBytes is 1,363,148 bytes and must stay below 1,363,148/)
  for (const bytes of [0, -1, 1.5, "1310720", null, undefined, NaN]) {
    assert.throws(measured(bytes), /headlessBytes needs a positive whole number/)
  }
})

test("the headless run has the fixed pool and the full workload", () => {
  const refused = (change, why) => assert.throws(() => verifyLightProof(memory, { ...headless, ...change }), why)
  for (const poolBytes of [114687, 114689, "114688", undefined]) refused({ poolBytes }, /poolBytes is .* expected the budget's 114688/)
  for (const rounds of [119, 121, "120", undefined]) refused({ rounds }, /expected 120 and 36000/)
  for (const ticks of [35999, 36001, undefined]) refused({ ticks }, /expected 120 and 36000/)
  for (const elapsedNs of [0, -1, 0.5, "1", undefined]) refused({ elapsedNs }, /elapsedNs needs a positive whole number/)
  for (const missing of [null, undefined, {}]) assert.throws(() => verifyLightProof(memory, missing), /headlessBytes needs/)
})

test("active and peak memory each stay strictly below their limits in every run", () => {
  const limits = { ...memory, activeLimitBytes: ACTIVE + 1, peakLimitBytes: PEAK + 1 }
  assert.equal(verifyLightProof(limits, headless, [trial()]).trials, 1)
  assert.throws(() => verifyLightProof({ ...limits, activeLimitBytes: ACTIVE }, headless, [trial()]),
    /Live trial 1 activeBytes is 9,437,184 bytes and must stay below 9,437,184/)
  assert.throws(() => verifyLightProof({ ...limits, peakLimitBytes: PEAK }, headless, [trial()]),
    /Live trial 1 peakBytes is 9,502,720 bytes and must stay below 9,502,720/)
  const over = sampled(all => { all.at(-1).peakBytes = PEAK + 1 }, { peakBytes: PEAK + 1, pid: 2 })
  assert.throws(() => verifyLightProof(limits, headless, [trial(), over, trial({ pid: 3 })]), /Live trial 2 peakBytes/)
})

test("the save shows a cleared crab and a finished round", () => {
  for (const change of [{ score: 0 }, { score: 2, best: 2 }, { best: 2 }, { best: 0 }, { phase: 1 }, { score: "1" }]) {
    refuses(trial(change), /Live trial 1 saved score .* expected 1, 1 and 2/)
  }
})

test("play lasts about five seconds and the ticks agree", () => {
  for (const ticks of [290, 305, 321]) accepts(trial({ ticks }))
  for (const ticks of [0, 242, 289, 322, 302.5, "302", undefined]) refuses(trial({ ticks }), /saved tick .* expected about 305/)
  for (const playMs of [4999, 6001, "5095", NaN, undefined]) refuses(trial({ playMs }), /played for .* expected 5000 to 6000/)
  for (const elapsedMs of [5095.62, 5495, 16096, "5846", null]) refuses(trial({ elapsedMs }), /ran for .* expected 400 to 11000 more/)
})

test("Space follows R and leaves five seconds before Command-Q", () => {
  for (const beganMs of [811, 846]) accepts(trial({ beganMs }))
  for (const beganMs of [undefined, null, NaN, "820", -1, 0, 750.722, 810, 847, 5846.342]) {
    refuses(trial({ beganMs }), /Live trial 1 pressed Space at .* does not fit R at .* and Command-Q at 5846.342 ms/)
  }
})

test("samples cover the run from launch to exit", () => {
  const gap = /Live trial 1 has no samples from/
  refuses(sampled(all => all.slice(3)), gap)
  // Before R, during the round, after it, up to Command-Q and while closing.
  for (const at of [5, 50, 90]) refuses(sampled(all => all.toSpliced(at, 4)), gap)
  refuses(sampled(all => all.toSpliced(QUIT - 5, 5)), gap)
  refuses(sampled(all => { all.at(-1).ms += 250 }), gap)
  // Brief stalls are fine.
  accepts(sampled(all => all.slice(2)))
  for (const at of [5, 50, 90]) accepts(sampled(all => all.toSpliced(at, 3)))
  accepts(sampled(all => all.toSpliced(QUIT - 4, 4)))
  accepts(sampled(all => { all[60].ms += 40 }))
})

test("the last sample is no earlier than Command-Q, give or take rounding", () => {
  const unfit = /Live trial 1 has its last sample at .* does not fit Command-Q at 5846.342 ms/
  const endsAt = ms => sampled(all => [...all.slice(0, QUIT), { ...all[QUIT], ms }])
  for (const ms of [5845.343, 5846.342, 5847]) accepts(endsAt(ms))
  refuses(endsAt(5845.341), unfit)
  refuses(sampled(all => all.slice(0, QUIT)), unfit)
  refuses(trial({ samples: [] }), /has its last sample at 0 ms/)
  // Closing takes at most five seconds.
  const closes = n => sampled(all => [
    ...all.slice(0, QUIT), ...Array.from({ length: n }, (_, i) => ({ ...all[QUIT], ms: 5846.342 + (i + 1) * 100 })),
  ])
  accepts(closes(50))
  refuses(closes(52), unfit)
})

test("samples are in order and frequent enough", () => {
  refuses(sampled(all => { all[50].ms = all[49].ms }), /sample 50 at .* not after/)
  refuses(sampled(all => { [all[50], all[51]] = [all[51], all[50]] }), /sample 51 at .* not after/)
  refuses(sampled(all => { all.at(-1).ms = all.at(-2).ms }), /sample 146 at .* not after/)
  for (const ms of [0, -1]) refuses(sampled(all => { all[0].ms = ms }), /sample 0 at -?\d ms/)
  refuses(sampled(all => all.filter((_, i) => i % 2 === 0)), /has 32 samples during the round, expected at least 53/)
  // The round has 64, so 11 can go and 12 cannot. The many while closing do not make up for them.
  const without = n => sampled(all => all.filter((_, i) => i < 20 || i >= 20 + n * 5 || i % 5))
  accepts(without(11))
  refuses(without(12), /has 52 samples during the round, expected at least 53/)
  for (const samples of [undefined, null, {}]) refuses(trial({ samples }), /has no samples/)
  for (const bad of [null, {}, { ms: "146.52", bytes: 1, peakBytes: 1 }]) refuses(sampled(all => { all[1] = bad }), /sample 1 at/)
})

test("each sample has a possible footprint and lifetime peaks never fall", () => {
  // A closing process is no exception.
  for (const at of [50, QUIT + 39]) {
    for (const bytes of [0, -1, 1.5, "9437184", PEAK + 1, NaN, undefined]) {
      refuses(sampled(all => { all[at].bytes = bytes }), /bytes with a peak of 9502720 at/)
    }
    refuses(sampled(all => { all[at].peakBytes = 0 }), /bytes with a peak of 0 at/)
    refuses(sampled(all => { all[at].peakBytes = PEAK - 1 }), /lifetime peak that falls from 9502720 to 9502719/)
  }
})

test("a second kernel read must confirm the footprint of both readings without hiding a peak", () => {
  const original = ACTIVE - 16384
  const reading = (firstPeakBytes, secondBytes) => sampled(all => {
    all[13].recheck = { firstPeakBytes, secondBytes }
  })
  accepts(reading(original, ACTIVE + 1))
  refuses(reading(original, PEAK + 1), /recheck/)
  refuses(reading(ACTIVE, ACTIVE), /recheck/)
  refuses(reading(1, ACTIVE), /recheck/)
  refuses(reading(original, -1), /recheck/)
  refuses(reading(original, "1"), /recheck/)
  refuses(sampled(all => { all[13].recheck = null }), /recheck/)
})

test("claimed figures match the samples", () => {
  refuses(trial({ activeBytes: ACTIVE - 1 }), /claims activeBytes 9437183, but its samples give 9437184/)
  refuses(trial({ peakBytes: PEAK - 1 }), /claims peakBytes 9502719, but its samples give 9502720/)
  refuses(trial({ activeBytes: undefined }), /claims activeBytes undefined/)
  refuses(sampled(all => { for (const s of all.slice(40)) s.bytes -= 4096 }), /claims activeBytes/)
})

test("launch, game over and exit count toward the peak but not the median", () => {
  const outside = sampled(all => { for (const s of [...all.slice(0, 19), ...all.slice(83)]) s.bytes = 1 })
  assert.equal(accepts(outside).activeBytes, ACTIVE)
  for (const at of [0, 90, QUIT, QUIT + 39]) {
    const spike = peakBytes => sampled(all => { for (const s of all.slice(at)) s.peakBytes = PEAK + 1 }, { peakBytes })
    assert.equal(accepts(spike(PEAK + 1)).peakBytes, PEAK + 1)
    refuses(spike(PEAK), /claims peakBytes 9502720, but its samples give 9502721/)
  }
})

test("the median covers 250 to 3750 ms after Space and rounds down between two samples", () => {
  // Of the 64 samples, half are low and half are high. A 65th at either edge decides the median.
  const split = (at, ms, bytes, activeBytes) => sampled(all => {
    for (const [i, s] of all.entries()) Object.assign(s, { bytes: i < 51 ? 9000001 : 9000004, peakBytes: PEAK })
    Object.assign(all[at], { ms, bytes })
  }, { activeBytes })
  accepts(split(18, 1070, 9000004, 9000004))
  accepts(split(18, 1069.999, 9000004, 9000002))
  accepts(split(83, 4570, 9000001, 9000001))
  accepts(split(83, 4570.001, 9000001, 9000002))
})

test("one run counts once and malformed trials are named", () => {
  assert.throws(() => verifyLightProof(memory, headless, [trial(), trial()]), /Live trial 2 repeats an earlier one/)
  const retimed = trial({ elapsedMs: 5846.343 })
  assert.throws(() => verifyLightProof(memory, headless, [trial(), retimed]), /repeats an earlier one/)
  const copied = trial({ pid: 2, elapsedMs: 5846.343 })
  assert.throws(() => verifyLightProof(memory, headless, [trial(), copied]), /repeats an earlier one/)
  for (const trials of [null, {}]) assert.throws(() => verifyLightProof(memory, headless, trials), /Live trials need an array/)
  for (const bad of [null, undefined, {}, { pid: 0 }]) {
    assert.throws(() => verifyLightProof(memory, headless, [trial(), bad]), /Live trial 2 has no process ID/)
  }
})
