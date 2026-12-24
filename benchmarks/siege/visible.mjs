// Count real canvas submissions in an unmodified export. The page owns its
// display clock. This probe never asks the browser to run an extra frame.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { root } from "../../tools/siege/build.mjs"

export const pageOptions = { viewport: { width: 1152, height: 720 }, deviceScaleFactor: 1 }

export function browserType(name) {
  const require = createRequire(import.meta.url)
  return require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))[name]
}

// NSProcessInfo reads the effective mode, even if the laptop is plugged in.
// A missing or restricted probe must not turn into a report that it is off.
function lowPowerMode() {
  if (process.platform !== "darwin") return null
  const read = 'ObjC.import("Foundation"); $.NSProcessInfo.processInfo.isLowPowerModeEnabled'
  const result = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", read], { encoding: "utf8" })
  const value = result.status === 0 && result.stdout.trim()
  return value === "true" ? true : value === "false" ? false : null
}

// A focused, empty top-level document isolates the animation clock from both
// Wasm and canvas work. Reject a run even if focus was restored before its end.
async function refreshRate(page) {
  const hz = await page.evaluate(() => new Promise(resolve => {
    const lost = () => resolve(0)
    window.addEventListener("blur", lost, { once: true })
    document.addEventListener("visibilitychange", lost, { once: true })
    if (!document.hasFocus() || document.hidden) return lost()
    let n = 0
    requestAnimationFrame(start => {
      function count(now) {
        n++
        if (now - start >= 2000) resolve(n * 1000 / (now - start))
        else requestAnimationFrame(count)
      }
      requestAnimationFrame(count)
    })
  }))
  assert.ok(hz > 0, "The browser needs a visible, focused window to measure its animation clock")
  return round(hz)
}

export async function measureBrowser(name, ready, tour, reference, { startSmooth, profile = false } = {}) {
  const low_power_mode = lowPowerMode()
  const browser = await browserType(name).launch({ headless: false })
  try {
    const p = await browser.newPage(pageOptions)
    const errors = []
    p.on("pageerror", e => errors.push(e.message))
    p.on("request", r => { if (r.url().startsWith("http")) errors.push(r.url()) })
    await p.bringToFront()
    await p.mouse.move(1, 1)
    assert.equal(p.url(), "about:blank")
    const result = { name, version: browser.version(), low_power_mode, blank_refresh_hz: await refreshRate(p) }
    if (!ready) return result
    await p.addInitScript(observe, profile)
    const open = async path => {
      await p.goto(pathToFileURL(path).href)
      await p.waitForFunction(() => window.submitted.length, null, { timeout: 15000 })
        .catch(e => { throw new Error(errors.join("\n") || e.message) })
      assert.ok(await p.evaluate(() => document.hasFocus() && document.visibilityState === "visible"),
        "The game needs a visible, focused window")
    }
    await open(ready)
    result.idle_refresh_hz = await refreshRate(p)
    assert.ok(!await p.evaluate(() => window.interrupted), "The window lost focus during the idle measurement")
    // Grand Siege starts in smooth mode. Avoid accidentally timing a 60 Hz
    // run after switching off the half steps.
    const grand = await p.evaluate(() => window.battle()[0] === 3)
    for (const mode of grand ? ["smooth"] : ["normal", "smooth"]) {
      console.error("Playing the " + mode + " tour in " + name + ". Keep its window in focus for one minute.")
      if (mode === "smooth") startSmooth?.()
      await open(tour)
      if (mode === "smooth") {
        if (!grand) await p.keyboard.press("f")
        assert.match(await p.title(), /Smooth$/)
      }
      const bytes = await p.evaluate(() => window.battle().buffer.byteLength)
      await p.waitForFunction(() => window.finished || window.interrupted || window.takenOver, null,
        { polling: 200, timeout: 90000 })
      assert.deepEqual(errors, [])
      assert.ok(!await p.evaluate(() => window.interrupted), "The window lost focus. Repeat the run.")
      assert.ok(!await p.evaluate(() => window.takenOver), "The commander stopped directing the tour. Repeat the run.")
      const { frame, memory, times } = await p.evaluate(readResult)
      assert.deepEqual(frame, reference, mode + " tour differed from the Mac")
      assert.equal(memory, bytes, "Wasm memory grew")
      await p.waitForTimeout(600)
      assert.equal(await p.evaluate(() => window.submitted.length), times.length, "redraw after the result")
      result[mode] = { ...statistics(times), ...(grand && checkSlots(times)), wasm_linear_bytes: bytes, frame }
      if (profile) result[mode].work = frameWork(times)
    }
    assert.deepEqual(errors, [])
    return result
  } finally {
    await browser.close()
  }
}

function observe(profile) {
  let half = false, play, paint
  const instantiate = WebAssembly.instantiate
  WebAssembly.instantiate = async (module, imports) => {
    const { exports } = await instantiate(module, imports)
    const game = {
      ...exports,
      // Keep the exact signatures checked by the player at startup.
      siege_draw(s, n, art, size, mode, selected, x, y, pixels, length) {
        half = false
        if (profile) paint = performance.now()
        return exports.siege_draw(s, n, art, size, mode, selected, x, y, pixels, length)
      },
      siege_between(s, n, art, size, x, y, pixels, length) {
        half = true
        if (profile) paint = performance.now()
        return exports.siege_between(s, n, art, size, x, y, pixels, length)
      },
      siege_reset(seed, at, length) {
        window.battle = () => new Uint32Array(exports.memory.buffer, at, length)
        return exports.siege_reset(seed, at, length)
      },
    }
    if (profile) {
      game.siege_tick = function (ticks, s, n, cache, size) {
        play = performance.now()
        return exports.siege_tick(ticks, s, n, cache, size)
      }
    }
    return { exports: game }
  }
  const ctx = CanvasRenderingContext2D.prototype
  const submit = ctx.putImageData
  window.submitted = []
  ctx.putImageData = function (...args) {
    const write = profile && performance.now()
    const result = submit.apply(this, args)
    const end = performance.now()
    const state = window.battle()
    const row = [end, state[2], half]
    if (profile) {
      row.push(paint - (play ?? paint), write - paint, end - write)
      play = paint = undefined
    }
    window.submitted.push(row)
    if (state[0] === 3 && state[20] === 1 && !state[3] && !state[22]) window.takenOver = true
    if (state[3]) window.finished = true
    return result
  }
  const stop = () => { window.interrupted = true }
  window.addEventListener("blur", stop)
  document.addEventListener("visibilitychange", () => { if (document.hidden) stop() })
}

async function readResult() {
  const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map(n => n.toString(16).padStart(2, "0")).join("")
  const s = window.battle()
  const canvas = document.querySelector("canvas")
  const picture = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height)
  return { frame: { state: await hash(s), pixels: await hash(picture.data), tick: s[2], gate: s[4], kills: s[5] },
    memory: s.buffer.byteLength, times: window.submitted }
}

const round = n => Number(n.toFixed(3))
// The opening picture is the time origin. Count intervals to the actual
// final canvas write, even when a slow browser skips multiple ticks.
function checkSlots(times) {
  const slots = times.map(([, tick, half]) => 2 * tick + Number(half))
  assert.equal(slots[0], 0)
  assert.equal(slots.at(-1), 7200)
  for (let i = 1; i < slots.length; i++) {
    assert.ok(slots[i] > slots[i - 1], "Repeated or out-of-order frame at slot " + slots[i])
  }
  const elapsed = times.at(-1)[0] - times[0][0]
  return { missed_half_steps: 7201 - slots.length, full_run_submissions_per_second: round((slots.length - 1) * 1000 / elapsed) }
}

// A browser may advance multiple ticks before a picture, or paint a half
// step with no simulation. Attribute the work to the picture it produced.
// No extra callbacks or canvas reads. Exclude the initial canvas setup.
function frameWork(times) {
  const tickCounts = {}
  const rows = times.slice(1).map(([, tick, , play, draw, write], i) => {
    const n = tick - times[i][1]
    assert.ok(Number.isInteger(n) && n >= 0)
    tickCounts[n] = (tickCounts[n] || 0) + 1
    assert.ok(play >= 0 && draw >= 0 && write >= 0)
    return [play, draw, write, play + draw + write]
  })
  const summary = i => {
    const xs = rows.map(r => r[i]).sort((a, b) => a - b)
    const quantile = p => round(xs[Math.ceil(p * xs.length) - 1])
    return { mean_ms: round(xs.reduce((a, x) => a + x, 0) / xs.length),
      p50_ms: quantile(0.5), p95_ms: quantile(0.95), p99_ms: quantile(0.99), max_ms: quantile(1) }
  }
  return { samples: rows.length, ticks_per_picture: tickCounts,
    play: summary(0), draw: summary(1), canvas: summary(2), total: summary(3) }
}

function statistics(times) {
  // Count all writes. Allow half a second at either end for the opening
  // and the result when computing cadence and inter-frame percentiles.
  const active = times.filter(([, tick]) => tick >= 30 && tick < 3570).map(([time]) => time)
  assert.ok(active.length > 1 && active.at(-1) > active[0])
  const intervals = active.slice(1).map((x, i) => x - active[i]).sort((a, b) => a - b)
  const percentile = p => round(intervals[Math.ceil(p * intervals.length) - 1])
  return {
    submissions: times.length, wall_ms: round(times.at(-1)[0] - times[0][0]),
    canvas_submissions_per_second: round(intervals.length * 1000 / (active.at(-1) - active[0])),
    p50_interval_ms: percentile(.5), p95_interval_ms: percentile(.95), p99_interval_ms: percentile(.99),
    max_interval_ms: percentile(1),
  }
}
