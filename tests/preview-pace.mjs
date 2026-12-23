// Interval math and log parsing for the live cadence benchmark. No window or browser.
// Usage: node --test tests/preview-pace.mjs
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { cadence, parseSwaps } from '../benchmarks/preview/pace.mjs'

const from = (start, intervals) => intervals.reduce((times, ms) => [...times, times.at(-1) + ms], [start])
// A recording of whole seconds from time 0, with a frame every `ms` from `first` to `last`.
const steady = (ms, seconds, first = 0, last = seconds * 1000) =>
  ({ times: from(first, Array(Math.floor((last - first) / ms)).fill(ms)), start: 0, stop: seconds * 1000 })

test('reports nearest-rank percentiles of the intervals', () => {
  const intervals = Array(100).fill(10)
  for (const i of [3, 20, 41, 77]) intervals[i] = 20
  intervals[60] = 50
  intervals[8] = 30
  assert.deepEqual(cadence('test', { times: from(500, intervals), start: 500, stop: 1600 }, 1), {
    frames: 101, durationMs: 1100, fps: 90.91, medianMs: 10, p95Ms: 20, p99Ms: 30, maxMs: 50,
  })
})

test('sorts intervals as numbers', () => {
  const times = from(0, [100, ...Array(10).fill(9)])
  const { medianMs, maxMs } = cadence('test', { times, start: 0, stop: 200 }, 0.2)
  assert.deepEqual([medianMs, maxMs], [9, 100])
})

test('measures only frames inside the recording', () => {
  const times = from(-500, Array(200).fill(10))
  const { frames, durationMs } = cadence('test', { times, start: 0, stop: 1000 }, 1)
  assert.deepEqual([frames, durationMs], [101, 1000])
})

test('refuses too few frames', () => {
  assert.throws(() => cadence('none', { times: [], start: 0, stop: 1000 }, 1), /none: 0 frames/)
  assert.throws(() => cadence('few', steady(110, 1), 1), /few: 10 frames/)
  assert.equal(cadence('slow', steady(100, 1), 1).fps, 10)
})

test('refuses frames that miss part of the recording', () => {
  assert.throws(() => cadence('half', steady(16, 30, 0, 16500), 30), /half: frames span only 16496 of 30000 ms/)
  assert.throws(() => cadence('late', steady(16, 30, 13500), 30), /late: frames span only/)
  assert.throws(() => cadence('slow half', steady(50, 1, 0, 550), 1), /slow half: frames span only 550 of 1000 ms/)
  // The recording itself was cut short, or ran on after the frames stopped.
  assert.throws(() => cadence('short', steady(16, 16), 30), /short: frames span only/)
  assert.throws(() => cadence('long', { ...steady(16, 30), stop: 31000 }, 30), /long: frames span only/)
})

test('allows a few missing intervals at the actual cadence', () => {
  cadence('fast', steady(16, 10, 90, 9910), 10)
  assert.throws(() => cadence('fast', steady(16, 10, 110, 9890), 10), /fast: frames span only/)
  cadence('slow', steady(200, 10, 200, 9800), 10)
})

test('refuses damaged times', () => {
  for (const value of [NaN, Infinity, -Infinity, undefined, 0]) {
    const recording = steady(16, 1)
    recording.times[20] = value
    assert.throws(() => cadence('test', recording, 1), /test: times are damaged/)
  }
  assert.throws(() => cadence('test', { ...steady(16, 1), stop: NaN }, 1), /test: times are damaged/)
})

test('reads swaps between the resume and the pause, after a warmup', () => {
  assert.deepEqual(parseSwaps('4 1152 648\n1000000\n17500000\n34000000\n50500000\n'),
    { times: [17.5, 34], start: 1001, stop: 50.5, resolution: [1152, 648] })
})

test('refuses a damaged, cut or overflowed log', () => {
  for (const text of ['', '\n', '2 960 540\n1\n2', '2 960 540\n1\n\n', '2 960 540\n1\nx\n', '2 960 540\n1\n-2\n',
    '2 960 540\n1\n2 3\n', '2 0 0\n1\n2\n', '2 960\n1\n2\n']) {
    assert.throws(() => parseSwaps(text), /pace\.log is damaged/, JSON.stringify(text))
  }
  assert.throws(() => parseSwaps('0 960 540\n'), /has 0 of 0 times/)
  assert.throws(() => parseSwaps('3 960 540\n1\n2\n'), /has 2 of 3 times/)
})
