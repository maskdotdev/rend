// node tests/pixels/display.mjs
// Chrome on Android holds a page at 60 pictures a second. Here its page gets every second signal of the display, and the
// game has to get them all, show what it drew, and find its way back when a worker or the graphics card cannot follow.
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { readGame } from "../../tools/export/project.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"

process.chdir(root)
const phone = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36"
const dir = mkdtempSync(join(tmpdir(), "rend-display-")), { chromium } = await loadPlaywright(), browser = await chromium.launch()
// The checks count on a display of 60 Hz. On a faster one only every so many signals count, for the page and for its worker.
const every = await (async () => {
  const page = await browser.newPage(), rate = await page.evaluate(() => new Promise(done => {
    let first, count = 0
    const frame = now => { first ??= now; if (now - first < 500) { count++; requestAnimationFrame(frame) } else done(1000 * count / (now - first)) }
    requestAnimationFrame(frame)
  }))
  await page.close()
  return Math.max(1, Math.round(rate / 60))
})()
/** Runs at the start of a worker. */
function slower(every) {
  const real = requestAnimationFrame.bind(self), asked = []
  let signals = 0
  const signal = now => { real(signal); if (++signals % every === 0) for (const frame of asked.splice(0)) frame(now) }
  real(signal)
  self.requestAnimationFrame = frame => asked.push(frame)
}
/** A page of a phone. `window.calls` counts what the page itself was asked for. */
async function open({ userAgent = phone, policy, spoil } = {}) {
  const context = await browser.newContext({ userAgent, viewport: { width: 320, height: 200 } }), page = await context.newPage(), errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(([every, slower]) => {
    const real = requestAnimationFrame.bind(window), after = (signals, frame) => real(signals > 1 ? () => after(signals - 1, frame) : frame)
    window.calls = 0
    window.requestAnimationFrame = frame => { calls++; return after(2 * every, frame) }
    if (every > 1) window.Worker = class extends Worker { constructor(url) { super(url.replace(",", "," + encodeURIComponent(`(${slower})(${every});`))) } }
  }, [every, String(slower)])
  if (spoil) await page.addInitScript(spoil)
  await page.route("http://display.local/**", route => route.request().url().endsWith("/display.mjs")
    ? route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "platform/web/display.mjs")) })
    : route.fulfill({ contentType: "text/html", headers: policy && { "Content-Security-Policy": policy }, body: "<body style='margin:0;background:#fff'><canvas width=320 height=200></canvas>" }))
  return { page, errors, close: () => context.close() }
}
/** Draws a new color for `ms` and says how many pictures came and what they were. */
async function play(page, ms = 1500) {
  await page.goto("http://display.local/")
  return page.evaluate(async ms => {
    const { followDisplay } = await import("/display.mjs"), display = followDisplay(document.querySelector("canvas")), { surface } = display
    const gl = surface.getContext("webgl2"), times = []
    let until
    window.display = display
    window.frame = now => {
      times.push(now)
      gl.clearColor(times.length % 2, 0.5, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      display.drawn()
      if (now < (until ??= now + ms)) return display.ask(window.frame)
      gl.clearColor(0, 0, 1, 1) // the last picture is blue
      gl.clear(gl.COLOR_BUFFER_BIT)
      display.stop()
      window.ended?.()
    }
    display.ask(window.frame)
    await new Promise(done => { window.ended = done })
    const gaps = times.slice(1).map((time, i) => time - times[i])
    return { rate: 1000 * gaps.length / (times.at(-1) - times[0]), even: gaps.every(gap => gap > 0), near: Math.abs(times.at(-1) - performance.now()) < 200, quick: display.quick(), own: surface !== document.querySelector("canvas"), calls }
  }, ms)
}
const blue = async page => {
  const { decodePng } = await import("../../tools/lib/png.mjs")
  await page.waitForTimeout(100)
  const { data } = decodePng(await page.screenshot(), "screen")
  return data[0] < 10 && data[1] < 10 && data[2] > 245
}
const cases = {
  async "every signal of the display"() {
    const { page, errors, close } = await open(), found = await play(page)
    assert.ok(found.rate > 50 && found.even && found.near && found.quick && found.own, JSON.stringify(found))
    assert.equal(found.calls, 0, "the page's own clock ran too")
    assert.ok(await blue(page), "the canvas does not show the last picture")
    // Two loops would draw twice as often after the page was hidden for a moment.
    const pace = await page.evaluate(async () => {
      let hidden = true, count = 0
      Object.defineProperty(document, "hidden", { get: () => hidden, configurable: true })
      const turn = value => { hidden = value; document.dispatchEvent(new Event("visibilitychange")) }, wait = ms => new Promise(done => setTimeout(done, ms))
      const frame = () => { count++; display.ask(frame) }
      display.ask(frame)
      await wait(200)
      const asleep = count
      for (let i = 0; i < 5; i++) { turn(false); turn(true) }
      turn(false)
      count = 0
      await wait(1000)
      return { asleep, count }
    })
    assert.equal(pace.asleep, 0, "a hidden page went on")
    assert.ok(pace.count > 45 && pace.count < 66, pace.count + " pictures in a second")
    assert.deepEqual(errors, [])
    await close()
  },
  async "other browsers keep their own"() {
    const { page, close } = await open({ userAgent: phone.replace("Linux; Android 10; K", "X11; Linux x86_64") }), found = await play(page, 500)
    assert.ok(!found.quick && !found.own && found.calls > 5 && await blue(page), JSON.stringify(found))
    await close()
  },
  async "a site without workers"() {
    const { page, close } = await open({ policy: "worker-src 'none'" }), found = await play(page)
    assert.ok(!found.quick && found.rate > 20 && found.rate < 40 && await blue(page), JSON.stringify(found))
    await close()
  },
  async "a worker that falls silent"() {
    const { page, close } = await open({ spoil: () => {
      const { postMessage } = Worker.prototype
      let left = 20
      Worker.prototype.postMessage = function (...args) { if (left-- > 0) postMessage.apply(this, args) }
    } })
    const found = await play(page, 5000)
    assert.ok(!found.quick && found.rate > 10 && await blue(page), JSON.stringify(found))
    await close()
  },
  async "a page that was busy for long"() {
    const { page, close } = await open()
    await play(page, 500)
    const quick = await page.evaluate(async () => {
      const frame = () => { display.drawn(); display.ask(frame) }, wait = ms => new Promise(done => setTimeout(done, ms))
      display.ask(frame)
      for (let i = 0; i < 2; i++) {
        await wait(700)
        for (const until = performance.now() + 1600; performance.now() < until;);
      }
      await wait(300)
      return display.quick()
    })
    assert.ok(quick, "a busy page took its worker for broken")
    await close()
  },
  async "a picture that stands still"() {
    const { page, close } = await open()
    await play(page, 500)
    const found = await page.evaluate(async () => {
      const wait = ms => new Promise(done => setTimeout(done, ms))
      let drawing = false, count = 0
      const frame = () => { count++; if (drawing) display.drawn(); display.ask(frame) }
      display.ask(frame)
      await wait(1500)
      const resting = display.quick(), { calls: before } = window
      count = 0
      await wait(1000)
      const rested = [count, calls - before]
      drawing = true
      await wait(200)
      const awake = display.quick()
      count = 0
      await wait(1000)
      return { resting, rested, awake, count }
    })
    assert.ok(!found.resting && found.rested[0] > 20 && found.rested[0] < 40 && Math.abs(found.rested[0] - found.rested[1]) < 3, JSON.stringify(found))
    assert.ok(found.awake && found.count > 45 && found.count < 66, JSON.stringify(found))
    await close()
  },
  async "a processor that just misses"() {
    // Every third picture takes a little longer than the display gives, which looks worse than an even pace.
    const { page, close } = await open()
    await page.goto("http://display.local/")
    const found = await page.evaluate(async () => {
      const { followDisplay } = await import("/display.mjs"), display = followDisplay(document.querySelector("canvas")), old = []
      display.surface.getContext("webgl2")
      let count = 0
      const frame = now => {
        if (count % 3 === 1 && display.quick()) old.push(performance.now() - now)
        for (const until = performance.now() + (count++ % 3 ? 2 : 28); performance.now() < until;);
        display.drawn()
        display.ask(frame)
      }
      display.ask(frame)
      await new Promise(done => setTimeout(done, 1500))
      return { quick: display.quick(), after: old.sort((a, b) => a - b)[old.length >> 1] }
    })
    // A signal from the middle of the long picture would give two pictures to one refresh.
    assert.ok(!found.quick && found.after < 8, JSON.stringify(found))
    await close()
  },
  async "a card that cannot follow"() {
    // Every picture takes the card 90 ms, so three are always waiting.
    const { page, close } = await open({ spoil: () => {
      const { prototype } = WebGL2RenderingContext, made = new WeakMap(), fence = prototype.fenceSync, status = prototype.getSyncParameter
      prototype.fenceSync = function (...args) { const sync = fence.apply(this, args); made.set(sync, performance.now()); return sync }
      prototype.getSyncParameter = function (sync, name) { return performance.now() - made.get(sync) < 90 ? this.UNSIGNALED : status.call(this, sync, name) }
    } })
    const found = await play(page, 6000)
    assert.ok(!found.quick && found.rate > 20 && found.rate < 40 && await blue(page), JSON.stringify(found))
    await close()
  },
  async "a real game"() {
    cpSync("tests/games/walk", join(dir, "walk"), { recursive: true })
    const project = readGame(join(dir, "walk")), { page, errors, close } = await open()
    await page.goto(pathToFileURL(await web(project)).href + "?test&seed=7")
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
    const state = () => page.evaluate(() => { if (!failure.hidden) throw Error(failure.textContent); return { ...rendTest.stats(), world: [...rendTest.snapshot()], calls } })
    await page.keyboard.press("Space") // the first room
    await page.waitForFunction(() => rendTest.snapshot()[2] === 2, undefined, { polling: 25 })
    const before = await state()
    await page.waitForTimeout(1000)
    const after = await state()
    assert.ok(after.ticks - before.ticks > 45 && after.interval < 18, JSON.stringify([before.ticks, after.ticks, after.interval]))
    const { decodePng } = await import("../../tools/lib/png.mjs"), { data } = decodePng(await page.screenshot(), "screen")
    const seen = new Set()
    for (let i = 0; i < data.length; i += 400) seen.add(data[i] << 16 | data[i + 1] << 8 | data[i + 2])
    assert.ok(seen.size > 2, "the page shows nothing")
    assert.deepEqual(errors, [])
    await close()
  },
}
const wanted = process.argv.slice(2), failed = []
try {
  // One after the other, since each of them measures time.
  for (const [name, run] of Object.entries(cases)) if (!wanted.length || wanted.some(part => name.includes(part))) {
    try { await run(); console.log("ok", name) } catch (error) { failed.push(name); console.error("FAILED", name + ":", error.message) }
  }
} finally { await browser.close(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed.length ? 1 : 0)
