// Checks memory measurements of the light player against the budget from cartridge_light.blood. The headless numbers come
// from the player without a window, the live trials from tests/light-play.swift. How many trials are enough is
// up to the caller.
const ROUNDS = 120, TICKS = 36000 // The headless run: five seconds a round.
const PLAY_MS = [5000, 6000]      // R to Command-Q takes a little over five seconds.
const START_MS = [400, 11000]     // Launch to R: up to ten seconds to appear, then 0.4 to settle.
const SPACE_MS = 60               // R to Space takes at least this long, and Space to Command-Q five seconds.
const TICK_SLACK = 16             // The trial allows 15 after rounding down.
const ACTIVE_MS = [250, 3750]     // Active memory counts here after Space. The round ends at about 4000 ms.
const MIN_ACTIVE = 53             // As in the trial, over 75% of the 70 samples due.
const MAX_GAP_MS = 250            // Five missed samples. Real ones are about 55 ms apart, then 1 ms while it closes.
const EXIT_MS = [-1, 5100]        // Command-Q to the last sample: rounding, and up to five seconds to close.

const positive = n => Number.isSafeInteger(n) && n > 0
const within = (n, [low, high], from = 0) => Number.isFinite(n) && n >= from + low && n <= from + high
const count = n => n.toLocaleString("en-US")

/** Limits are strict: a measurement equal to its limit fails. */
function checkBelow(name, bytes, limit) {
  if (!positive(bytes)) throw Error(`${name} needs a positive whole number of bytes`)
  if (!(bytes < limit)) throw Error(`${name} is ${count(bytes)} bytes and must stay below ${count(limit)}`)
}

function checkHeadless(memory, headless) {
  const { headlessBytes, poolBytes, rounds, ticks, elapsedNs } = headless ?? {}
  checkBelow("headlessBytes", headlessBytes, memory.headlessLimitBytes)
  // The pool has a fixed size, so another number means another build.
  if (poolBytes !== memory.poolLimitBytes) {
    throw Error(`poolBytes is ${poolBytes}, expected the budget's ${memory.poolLimitBytes}`)
  }
  if (rounds !== ROUNDS || ticks !== TICKS) {
    throw Error(`The headless run has ${rounds} rounds and ${ticks} ticks, expected ${ROUNDS} and ${TICKS}`)
  }
  if (!positive(elapsedNs)) throw Error("elapsedNs needs a positive whole number")
  return { headlessBytes, poolBytes, rounds, ticks, elapsedNs }
}

/** Recomputes both memory figures from the raw samples. */
function measure(name, { samples, beganMs, elapsedMs }) {
  if (!Array.isArray(samples)) throw Error(`${name} has no samples`)
  const active = []
  let last = 0, peak = 0
  for (const [i, sample] of samples.entries()) {
    const { ms, bytes, peakBytes } = sample ?? {}
    if (!Number.isFinite(ms) || ms <= last) throw Error(`${name} has sample ${i} at ${ms} ms, not after ${last} ms`)
    if (ms - last > MAX_GAP_MS) throw Error(`${name} has no samples from ${last} to ${ms} ms`)
    if (!positive(bytes) || !positive(peakBytes) || bytes > peakBytes) {
      throw Error(`${name} has ${bytes} bytes with a peak of ${peakBytes} at ${ms} ms`)
    }
    if (peakBytes < peak) throw Error(`${name} has a lifetime peak that falls from ${peak} to ${peakBytes} at ${ms} ms`)
    if (sample.recheck !== undefined) {
      // The Swift monitor only rereads a peak that trailed the current footprint.
      // The original bytes still count toward the median and the final peak must cover both.
      const { firstPeakBytes, secondBytes } = sample.recheck ?? {}
      if (!positive(firstPeakBytes) || firstPeakBytes < peak || firstPeakBytes >= bytes ||
          !(positive(secondBytes) || (ms >= elapsedMs && secondBytes === 0)) || secondBytes > peakBytes) {
        throw Error(`${name} has an inconsistent peak recheck at ${ms} ms`)
      }
    }
    if (within(ms, ACTIVE_MS, beganMs)) active.push(bytes)
    last = ms
    peak = peakBytes
  }
  if (!within(last, EXIT_MS, elapsedMs)) {
    throw Error(`${name} has its last sample at ${last} ms, which does not fit Command-Q at ${elapsedMs} ms`)
  }
  if (active.length < MIN_ACTIVE) {
    throw Error(`${name} has ${active.length} samples during the round, expected at least ${MIN_ACTIVE}`)
  }
  active.sort((a, b) => a - b)
  const middle = active.length >> 1
  const median = active.length % 2 ? active[middle] : Math.floor((active[middle - 1] + active[middle]) / 2)
  return { activeBytes: median, peakBytes: peak } // Peaks never fall, so the last is the highest.
}

function checkTrial(memory, trial, name) {
  const { pid, score, best, phase, ticks, beganMs, elapsedMs, playMs } = trial ?? {}
  if (!positive(pid)) throw Error(`${name} has no process ID`)
  // One point, then over: the jump cleared the first crab and the second ended the round.
  if (score !== 1 || best !== 1 || phase !== 2) {
    throw Error(`${name} saved score ${score}, best ${best}, phase ${phase}, expected 1, 1 and 2 (over)`)
  }
  if (!within(playMs, PLAY_MS)) throw Error(`${name} played for ${playMs} ms, expected ${PLAY_MS.join(" to ")}`)
  if (!within(elapsedMs, START_MS, playMs)) {
    throw Error(`${name} ran for ${elapsedMs} ms, expected ${START_MS.join(" to ")} more than its ${playMs} ms of play`)
  }
  const restartedMs = elapsedMs - playMs
  if (!within(beganMs, [SPACE_MS, playMs - PLAY_MS[0]], restartedMs)) {
    throw Error(`${name} pressed Space at ${beganMs} ms, which does not fit R at ${restartedMs} and Command-Q at ${elapsedMs} ms`)
  }
  const expected = playMs * 60 / 1000
  if (!positive(ticks) || Math.abs(ticks - expected) > TICK_SLACK) {
    throw Error(`${name} saved tick ${ticks}, expected about ${Math.trunc(expected)}`)
  }
  const measured = measure(name, trial)
  for (const [key, bytes] of Object.entries(measured)) {
    if (trial[key] !== bytes) throw Error(`${name} claims ${key} ${trial[key]}, but its samples give ${bytes}`)
  }
  checkBelow(`${name} activeBytes`, measured.activeBytes, memory.activeLimitBytes)
  checkBelow(`${name} peakBytes`, measured.peakBytes, memory.peakLimitBytes)
  return measured
}

/**
 * Throws unless the headless run and every live trial are complete and within budget. Returns plain JSON for the
 * receipt. With trials, activeBytes and peakBytes are each the highest of any trial.
 */
export function verifyLightProof(memory, headless, trials = []) {
  if (!Array.isArray(trials)) throw Error("Live trials need an array")
  const proof = { ...checkHeadless(memory, headless), trials: trials.length }
  const processes = new Set(), traces = new Set()
  for (const [i, trial] of trials.entries()) {
    const name = `Live trial ${i + 1}`
    const { activeBytes, peakBytes } = checkTrial(memory, trial, name)
    // Changing the PID or quit time on a copied trial cannot turn one launch into two.
    const trace = JSON.stringify(trial.samples.map(({ ms, bytes, peakBytes }) => [ms, bytes, peakBytes]))
    if (processes.has(trial.pid) || traces.has(trace)) throw Error(`${name} repeats an earlier one`)
    processes.add(trial.pid)
    traces.add(trace)
    proof.activeBytes = Math.max(proof.activeBytes ?? 0, activeBytes)
    proof.peakBytes = Math.max(proof.peakBytes ?? 0, peakBytes)
  }
  return proof
}
