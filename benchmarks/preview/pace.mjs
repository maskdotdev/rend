// Rendering cadence of a running preview, for ./tools/check-fractara --live --pace.
// Intervals are between successful SDL_GL_SwapWindow returns, WebGL2 drawArraysInstanced calls and
// requestAnimationFrame timestamps. None of them says when a frame reached the physical screen.
import assert from 'node:assert/strict'
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const WARMUP_MS = 1000
const MIN_INTERVALS = 10
const MIN_SLACK_MS = 200

// Records swaps in a scratch copy of the desktop host. Call before it is built.
export async function instrument(root) {
  const desktop = join(root, 'platform/desktop'), main = join(desktop, 'main.c')
  const source = await readFile(main, 'utf8'), wire = '#include "wire.h"'
  assert.ok(source.includes(wire), 'pace probe needs the desktop wire API')
  await copyFile(new URL('pace.h', import.meta.url), join(desktop, 'pace.h'))
  await writeFile(main, source.replace(wire, wire + '\n#include "pace.h"'))
}

// Measures the frames between start and stop. All times are in ms on the source's own clock.
// Frames must span the whole recording, give or take a few intervals, so a source that starts late
// or stops early fails. A stall in between shows in maxMs.
export function cadence(name, { times, start, stop }, seconds) {
  assert.ok([start, stop, ...times].every(Number.isFinite) && times.every((time, i) => !i || time >= times[i - 1]),
    `${name}: times are damaged`)
  const kept = times.filter(time => time >= start && time <= stop)
  const intervals = kept.slice(1).map((time, i) => time - kept[i]).sort((a, b) => a - b)
  assert.ok(intervals.length >= MIN_INTERVALS, `${name}: ${kept.length} frames are too few`)
  const round = value => Number(value.toFixed(2))
  const percentile = q => intervals[Math.ceil(intervals.length * q) - 1]
  const duration = kept.at(-1) - kept[0], length = Math.max(seconds * 1000, stop - start)
  assert.ok(duration > 0 && length - duration <= Math.max(MIN_SLACK_MS, 3 * percentile(.5)),
    `${name}: frames span only ${round(duration)} of ${round(length)} ms`)
  return { frames: kept.length, durationMs: round(duration), fps: round(intervals.length * 1000 / duration),
    medianMs: round(percentile(.5)), p95Ms: round(percentile(.95)), p99Ms: round(percentile(.99)), maxMs: round(percentile(1)) }
}

// Reads pace.log. The resume and pause at its ends bound the recording and are not frames of it.
export function parseSwaps(text) {
  const [header, ...rows] = text.split('\n')
  assert.ok(rows.pop() === '' && /^\d+ [1-9]\d* [1-9]\d*$/.test(header) && rows.every(row => /^\d+$/.test(row)),
    'pace.log is damaged')
  const [count, ...resolution] = header.split(' ').map(Number)
  assert.ok(count >= 2 && rows.length === count, `pace.log has ${rows.length} of ${count} times`)
  const times = rows.map(ns => Number(ns) / 1e6)
  return { times: times.slice(1, -1), start: times[0] + WARMUP_MS, stop: times.at(-1), resolution }
}

// Runs in the page.
function startRecording() {
  const canvas = document.querySelector('canvas'), gl = canvas?.getContext('webgl2')
  if (!gl || gl.isContextLost()) throw new Error('Cannot time browser draws without a live WebGL 2 context')
  const draws = [], raf = [], start = performance.now()
  let request = requestAnimationFrame(function probe(now) {
    raf.push(now)
    request = requestAnimationFrame(probe)
  })
  // Shadows the prototype's method on this one context until deleted.
  gl.drawArraysInstanced = function (...args) {
    WebGL2RenderingContext.prototype.drawArraysInstanced.apply(this, args)
    draws.push(performance.now())
  }
  window.stopPace = () => {
    const stop = performance.now()
    cancelAnimationFrame(request)
    delete gl.drawArraysInstanced
    delete window.stopPace
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return { draws, raf, start, stop, resolution: [canvas.width, canvas.height],
      renderer: gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) }
  }
}

// The game must already be running, resumed by command. `pause` must send a pause command, on which
// the native host writes `log`, its pace.log. Without a native host there is no `log`.
export async function measurePace({ page, seconds, log, pause }) {
  if (log) await rm(log, { force: true }) // Left by an earlier pause.
  await delay(WARMUP_MS)
  await page.evaluate(startRecording)
  await delay(seconds * 1000)
  const { draws, raf, start, stop, resolution, renderer } = await page.evaluate(() => window.stopPace())
  await pause()
  const result = { seconds }
  if (log) {
    const swaps = parseSwaps(await readFile(log, 'utf8'))
    result.native = { ...cadence('native swaps', swaps, seconds), resolution: swaps.resolution }
  }
  result.web = { ...cadence('browser draws', { times: draws, start, stop }, seconds), resolution, renderer }
  result.raf = cadence('requestAnimationFrame', { times: raf, start, stop }, seconds)
  return result
}
