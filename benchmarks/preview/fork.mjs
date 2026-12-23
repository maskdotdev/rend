// Time the same JSON interface agents use. Includes encoding, pipes, parsing,
// validation, simulation and the reply. No live preview or GPU is involved.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const [file, count = '21'] = process.argv.slice(2)
const samples = Number(count)
if (!file || process.argv.length > 4 || !Number.isSafeInteger(samples) || samples < 1 || samples > 100) {
  console.error('Usage: node benchmarks/preview/fork.mjs VERIFY.png [samples=21]')
  process.exit(2)
}

const rend = fileURLToPath(new URL('../../rend', import.meta.url))
const start = performance.now()
const child = spawn(rend, ['live', 'fork', file], { stdio: ['pipe', 'pipe', 'inherit'] })
const done = once(child, 'close')
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
async function play(request) {
  child.stdin.write(JSON.stringify(request) + '\n')
  const reply = await lines.next()
  assert.ok(!reply.done, 'the fork closed before sending a result')
  const result = JSON.parse(reply.value)
  assert.ok(result.ok, result.error)
  return result
}

const milliseconds = n => Number(n.toFixed(2))
function summary(times) {
  times.sort((a, b) => a - b)
  const percentile = fraction => milliseconds(times[Math.ceil(times.length * fraction) - 1])
  return { p50_ms: percentile(0.5), p95_ms: percentile(0.95), max_ms: percentile(1) }
}

async function measure(saved, actions) {
  const times = { all: [], last: [] }
  let expected
  // Reverse the order on every run, including the three warmup pairs.
  for (let sample = -3; sample < samples; sample++) {
    for (const draw of sample % 2 ? ['last', 'all'] : ['all', 'last']) {
      assert.deepEqual(await play({ op: 'rewind' }), saved)
      const before = performance.now()
      const frame = await play({ op: 'batch', expected: saved.tick, draw, actions })
      const elapsed = performance.now() - before
      if (sample >= 0) times[draw].push(elapsed)
      if (!expected) expected = frame
      assert.deepEqual(frame, expected, 'every run must produce the same state, commands and draw hash')
    }
  }
  return {
    actions: actions.length, tick: expected.tick, hash: expected.hash,
    all: summary(times.all), last: summary(times.last),
  }
}

try {
  const saved = await play({ op: 'inspect' })
  const startup_ms = milliseconds(performance.now() - start)
  assert.ok(!saved.help && !saved.held && !saved.suspended, 'Capture a playing frame with no held contact or panel.')
  const ticks = await measure(saved, Array(10000).fill({ op: 'step' }))
  assert.equal(ticks.tick, Math.min(saved.tick + 10000, 0xfffffffe))
  const mixed = await measure(saved, Array.from({ length: 10000 }, (_, i) =>
    i % 2 ? { op: 'step', ticks: 8 } : { op: 'tap', spirit: 1 + (i % 4) / 2 }))
  assert.equal(mixed.tick, Math.min(saved.tick + 40000, 0xfffffffe))
  child.stdin.end()
  assert.equal((await done)[0], 0)
  console.log(JSON.stringify({ revision: saved.revision, samples, startup_ms, ticks, mixed }, null, 2))
} finally {
  if (child.exitCode === null) child.kill()
}
