// node tests/pixels/music.mjs. Play the offline export in Chromium. A tap after the last gain
// records real samples. Only the display clock is ours, so a tick can happen at any point in a fade.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { scripted } from "../../tools/pixels/agent.mjs"
import { root, wasm, web } from "../../tools/pixels/build.mjs"
import { inspect, make } from "../../tools/pixels/export.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { cut, pulse } from "../../tools/pixels/music.mjs"
import { share } from "../../tools/pixels/share.mjs"
import { adaptiveWalk } from "./adaptive-walk.mjs"
import { forget, moth, tidy } from "./moth.mjs"

process.chdir(root)
const require = createRequire(import.meta.url)
const { chromium, webkit, firefox } = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
const rate = 48000

function tone(file, seconds, wave) {
  const count = Math.round(seconds * rate), wav = Buffer.alloc(44 + 4 * count)
  wav.write("RIFF")
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 4, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(4 * count, 40)
  for (let i = 0; i < count; i++) {
    const t = i / rate
    const sample = Math.round(8192 * wave(t))
    wav.writeInt16LE(sample, 44 + 4 * i)
    wav.writeInt16LE(sample, 46 + 4 * i)
  }
  writeFileSync(file, wav)
}

function fixture(more = "", settings = {}) {
  const tracks = [{ file: "a.wav", loopStart: 0.2, loopEnd: 4.4 }, { file: "b.mp3", volume: 0.8 }]
  const project = moth(text => text.replace(/        if w.outcome != 0[^]*?\n    }/, `        w.tick += 1
        if input.keys != 0 { w.passed = input.keys }
    }

    fn music(w: Self) -> u32 { if w.passed == 3 { 0 } else { w.passed } }
${more}`).replace("if w.outcome == 2", "if w.passed == 2"),
    { music: { tracks, fade: 0.12 }, sounds: { table: "sound.mjs" }, ...settings })
  tone(join(project.home, "a.wav"), 4.6, t => Math.cos(2 * Math.PI * t * (t < 0.2 ? 120 : t < 4.4 ? 240 : 960)))
  // Start the MP3 source at a zero crossing. An abrupt start rings in the source itself.
  tone(join(project.home, "b.wav"), 0.25, t => Math.sin(2 * Math.PI * t * 480))
  execFileSync("ffmpeg", ["-v", "error", "-i", "b.wav", "-b:a", "160k", "b.mp3"], { cwd: project.home })
  writeFileSync(join(project.home, "sound.mjs"), "export const cues = { 1: { tone: [960], time: 0.06 } }")
  return project
}

// Keep only a fixed window of samples and weak references to decoded buffers.
function tap() {
  let next, now = 0
  window.requestAnimationFrame = f => { next = f; return 1 }
  window.tick = () => next(now += 1000 / 60)
  window.decoded = []
  window.AudioContext = class extends AudioContext {
    constructor(options) {
      super(options)
      const music = !!options
      window[music ? "song" : "sound"] = this
      this.samples = new Float32Array(this.sampleRate * 6)
      this.count = 0
      this.bus = this.createGain()
      this.bus.connect(super.destination)
      const processor = `registerProcessor("tap", class extends AudioWorkletProcessor {
        process([input]) {
          this.port.postMessage(input[0] ?? new Float32Array(128))
          return true
        }
      })`
      const url = "data:text/javascript," + encodeURIComponent(processor)
      this.audioWorklet.addModule(url).then(() => {
        const node = new AudioWorkletNode(this, "tap", { numberOfOutputs: 0 })
        this.bus.connect(node)
        node.port.onmessage = ({ data }) => {
          for (const x of data) this.samples[this.count++ % this.samples.length] = x
        }
      })
    }
    get destination() { return this.bus }
    async decodeAudioData(bytes) {
      const buffer = await super.decodeAudioData(bytes)
      window.decoded.push(new WeakRef(buffer))
      return buffer
    }
    last(seconds) {
      return Array.from({ length: Math.round(this.sampleRate * seconds) },
        (_, i) => this.samples[(this.count - 1 - i) % this.samples.length]).reverse()
    }
  }
}

function signal(samples) {
  let peak = 0, jump = 0, quiet = 0, gap = 0
  for (let i = 0; i < samples.length; i++) {
    peak = Math.max(peak, Math.abs(samples[i]))
    if (i) jump = Math.max(jump, Math.abs(samples[i] - samples[i - 1]))
    quiet = Math.abs(samples[i]) < 0.001 ? quiet + 1 : 0
    gap = Math.max(gap, quiet)
  }
  const strength = hz => {
    let x = 0, y = 0
    for (const [i, sample] of samples.entries()) {
      const angle = 2 * Math.PI * i * hz / rate
      x += sample * Math.cos(angle)
      y += sample * Math.sin(angle)
    }
    return 2 * Math.hypot(x, y) / samples.length
  }
  return { peak, jump, gap, strength }
}

const moduleURL = name => "data:text/javascript;base64," + readFileSync("platform/web/" + name + ".mjs").toString("base64")

// Measure the decoder's delay against the source at both sides of a join. A steady tone alone
// cannot distinguish one period from another, so also sweep the frequency across the join.
async function joins(browser, files) {
  const page = await browser.newPage()
  // Adding an introduction to a start time can put the gain a fraction of a sample after the source.
  const peak = await page.evaluate(async ({ url, rate }) => {
    const { schedule } = await import(url)
    const context = new OfflineAudioContext(1, rate / 2, rate), buffer = context.createBuffer(1, rate, rate)
    buffer.getChannelData(0).fill(0.25)
    const piece = { buffer, frames: rate / 5 }
    schedule(context, context.destination, piece, 0.01, true, 0.1)
    schedule(context, context.destination, piece, 0.01 + 0.2, false, 0.1)
    return Math.max(...(await context.startRendering()).getChannelData(0))
  }, { url: moduleURL("music"), rate })
  assert.ok(Math.abs(peak - 0.25) < 0.0001, `the join doubled a sample to ${peak}`)
  for (const { sweep, parts } of files) {
    const result = await page.evaluate(async ({ url, sweep, parts, rate, pulse }) => {
      const { musicOffset, schedule } = await import(url)
      const frames = 4 * rate, context = new OfflineAudioContext(2, frames * 2, rate)
      const offset = await musicOffset(context, Uint8Array.from(atob(pulse), c => c.charCodeAt(0)).buffer)
      const delays = []
      let bytes = 0
      for (const [index, data] of parts.entries()) {
        const buffer = await context.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer)
        bytes += buffer.length * buffer.numberOfChannels * 4
        const samples = buffer.getChannelData(0), at = (index ? 0 : frames) + rate / 10
        let best = Infinity, delay
        for (let shift = 0; shift < rate / 10; shift++) {
          let error = 0
          for (let i = -1000; i < 1000; i += 9) {
            const t = 4 + i / rate
            const phase = t * (sweep ? 120 + 15 * t : 240)
            error += (samples[at + shift + i] - 0.25 * Math.cos(2 * Math.PI * phase)) ** 2
          }
          if (error < best) { best = error; delay = shift }
        }
        delays.push(sweep ? delay : delay % 200)
        schedule(context, context.destination, { buffer, frames }, 4 * index, !index, offset)
      }
      const out = (await context.startRendering()).getChannelData(0)
      let jump = 0
      for (let i = frames - 2; i <= frames + 242; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]))
      return { delays, skipped: Math.round((offset - 0.1) * rate), bytes, jump, first: out[0], join: out[frames] }
    }, { url: moduleURL("music"), sweep, parts, rate, pulse: pulse() })
    console.log(browser.browserType().name(), sweep ? "sweep" : "tone", result)
    const delay = sweep ? result.skipped : result.skipped % 200
    assert.deepEqual(result.delays, [delay, delay])
    assert.ok(result.first > 0.23 && result.join > 0.23, "the music must start and join on the source's peak")
    assert.ok(result.jump > 0.006 && result.jump < 0.01)
  }
  await page.close()
}

async function settings(browser, file) {
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  await page.goto(pathToFileURL(file).href + "?test")
  await page.waitForFunction(() => window.rendTest && !document.getElementById("note").hidden)
  await page.locator("#settings summary").tap()
  assert.equal(await page.locator("#settings input").count(), 2)
  await page.locator("#settings summary").tap()
  await page.keyboard.press("ArrowLeft")
  await page.waitForFunction(() => !rendTest.waiting() && document.getElementById("settings").hidden)
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => rendTest.waiting() && !document.getElementById("settings").hidden)
  // Stand in for a game with a switch alongside the two sliders.
  await page.evaluate(async url => {
    const { createSettings } = await import(url)
    window.controlsFor = game => {
      document.getElementById("settings").remove()
      const panel = createSettings(game)
      panel.slider("Music", () => {})
      panel.slider("Sounds", () => {})
      panel.toggle("Switch", true, on => { window.on = on })
      document.getElementById("settings").open = true
      return window.on
    }
  }, moduleURL("settings"))
  assert.equal(await page.evaluate(() => controlsFor("one")), true)
  await page.locator("#settings input[type=checkbox]").tap()
  assert.equal(await page.evaluate(() => window.on), false)
  assert.equal(await page.evaluate(() => controlsFor("two")), true)
  assert.equal(await page.evaluate(() => controlsFor("one")), false)
  for (const [width, height] of [[390, 844], [844, 390]]) {
    await page.setViewportSize({ width, height })
    assert.ok(await page.evaluate(() => {
      const a = document.getElementById("settings").getBoundingClientRect()
      const targets = document.querySelectorAll("#note, #pads button")
      return targets.length === 3 && a.right <= innerWidth && a.left >= 0 && a.bottom <= innerHeight &&
        Array.from(targets).every(target => {
          const b = target.getBoundingClientRect()
          return b.width && (a.left >= b.right || a.bottom <= b.top)
        })
    }), "settings cover the overlay at " + width)
  }
  await page.close()
}

// The game draws the button. The page shows its panel only after a press there, in play too.
async function owned(browser) {
  const corner = "x < 40 && y < 40"
  const project = fixture(`    fn pointer(screen: u32, x: u32, y: u32) -> u32 { if ${corner} { 3 } else { 0 } }
    fn touch(rules: rend.play.Rules, screen: u32, x: u32, y: u32) -> u32 {
        if ${corner} { 0 } else { rend.play.touch_sides(rules.controls, rules.width, x) }
    }
`, { settings: "game" })
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 640, height: 360 } })
  await page.goto(pathToFileURL(await web(project)).href + "?test")
  await page.waitForFunction(() => window.rendTest && !document.getElementById("note").hidden)
  const panel = page.locator("#settings"), box = await page.locator("#game").boundingBox()
  assert.ok(await panel.isHidden(), "the page must leave the button to the game")
  await page.touchscreen.tap(box.x + box.width - 10, box.y + box.height / 2)
  await page.waitForFunction(() => !rendTest.waiting())
  assert.ok(await panel.isHidden(), "a touch elsewhere belongs to the game")
  await page.touchscreen.tap(box.x + 10, box.y + 10)
  await panel.locator("input").first().waitFor()
  assert.equal(await panel.locator("input").count(), 2)
  await panel.locator("summary").tap()
  await panel.waitFor({ state: "hidden" })
  await page.close()
}

async function exercise(browser, file) {
  const page = await browser.newPage(), errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(tap)
  await page.goto(pathToFileURL(file).href + "?seed=3&test")
  await page.waitForFunction(() => window.rendTest, null, { polling: 20 })
  await page.evaluate(() => tick())
  assert.equal(await page.evaluate(() => !!window.song), false)
  const press = async key => {
    await page.keyboard.press(key)
    await page.evaluate(() => tick())
  }
  const last = async seconds => signal(await page.evaluate(s => song.last(s), seconds))
  const wait = seconds => page.waitForFunction(s => window.song?.count > s * 48000, seconds, { polling: 25 })
  await press("ArrowLeft")
  await wait(0.4)
  const intro = await page.evaluate(() => song.last(song.count / song.sampleRate))
  assert.ok(signal(intro).strength(120) > 0.01, "the introduction never played")
  await wait(4.95)
  const samples = await page.evaluate(() => song.last(4.7))
  const a = signal(samples)
  console.log("Two pieces and the loop", { peak: a.peak, gap: a.gap, jump: a.jump, tone: a.strength(240) })
  assert.ok(a.strength(240) > 0.23 && a.gap < 3 && a.jump < 0.01)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("HeapProfiler.collectGarbage")
  assert.ok(await page.evaluate(() => !decoded[1].deref()), "the loop held on to the introduction after the timing pulse")
  // Prove both detectors catch a bad join.
  const broken = samples.slice()
  broken.fill(0, 1000, 1100)
  assert.ok(signal(broken).gap >= 100)
  broken[1100] = 1
  assert.ok(signal(broken).jump > 0.01)

  // Delaying the new track must never hold up an event on the same tick.
  await page.evaluate(() => {
    const decode = song.decodeAudioData.bind(song)
    song.decodeAudioData = bytes => {
      song.decodeAudioData = decode
      return new Promise(done => { window.release = () => done(decode(bytes)) })
    }
  })
  await press("ArrowRight")
  await sleep(150)
  assert.ok(await page.evaluate(() => sound.samples.some(x => x > 0.01)), "the event must sound before music is ready")
  assert.ok((await last(0.08)).strength(240) > 0.23)
  const mark = await page.evaluate(() => { release(); return song.count })
  await sleep(250)
  const b = await last(0.08)
  const crossing = await page.evaluate(mark => song.last((song.count - mark) / song.sampleRate), mark)
  const cross = signal(crossing)
  assert.ok(crossing.some((_, i) => {
    if (i % 480 || i + 1440 > crossing.length) return false
    const part = signal(crossing.slice(i, i + 1440))
    return part.strength(240) > 0.06 && part.strength(480) > 0.06
  }), "the tracks never played together")
  console.log("Crossing", { jump: cross.jump, gap: cross.gap, tone: b.strength(480) })
  assert.ok(cross.jump < 0.02 && cross.gap < 20 && b.strength(480) > 0.17)
  await press("m")
  await sleep(200)
  assert.ok((await last(0.08)).peak < 0.00001)
  await press("m")
  await sleep(150)
  assert.ok((await last(0.08)).strength(480) > 0.17)

  const change = async count => {
    for (let i = 0; i < count; i++) {
      await press(i % 2 ? "ArrowRight" : "ArrowLeft")
      await sleep(20)
    }
    await sleep(250)
  }
  const before = await page.evaluate(() => decoded.length)
  await change(10)
  assert.ok((await last(0.08)).strength(480) > 0.17)
  assert.ok((await last(0.55)).jump < 0.025)
  assert.ok(await page.evaluate(() => decoded.length) - before <= 3, "a reversal restarted a track")

  async function memory() {
    await cdp.send("HeapProfiler.collectGarbage")
    return page.evaluate(() => decoded.reduce((bytes, ref) => {
      const buffer = ref.deref()
      return buffer ? bytes + buffer.length * buffer.numberOfChannels * 4 : bytes
    }, 0))
  }
  const start = await memory()
  for (let i = 0; i < 6; i++) await change(10)
  const end = await memory()
  console.log("Live decoded bytes after 10 and 70 changes", start, end)
  assert.ok(start > 0 && end === start)
  const decodes = await page.evaluate(() => decoded.length)
  await page.evaluate(() => dispatchEvent(new Event("blur")))
  await sleep(80)
  const at = await page.evaluate(() => song.currentTime)
  await sleep(100)
  assert.equal(await page.evaluate(() => song.currentTime), at)
  await page.evaluate(() => { dispatchEvent(new Event("focus")); tick(); tick() })
  await press("ArrowRight")
  await sleep(180)
  assert.ok((await last(0.08)).strength(480) > 0.17)
  assert.equal(await page.evaluate(() => decoded.length), decodes, "the pause restarted a track")
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await sleep(100)
  assert.equal(await page.evaluate(() => song.state), "suspended")
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event("visibilitychange"))
    tick(); tick()
  })
  assert.ok(await page.evaluate(() => rendTest.waiting()))
  await page.evaluate(() => {
    document.querySelectorAll("details input").forEach((input, i) => {
      input.value = i ? "0" : "50"
      input.dispatchEvent(new Event("input"))
    })
  })
  await press("ArrowRight")
  await sleep(180)
  assert.ok(Math.abs((await last(0.08)).strength(480) - b.strength(480) / 2) < 0.003)
  assert.equal(await page.evaluate(() => Math.max(...sound.last(0.1))), 0)
  await page.evaluate(() => tick())
  await page.keyboard.down("ArrowLeft")
  await press("ArrowRight")
  await page.keyboard.up("ArrowLeft")
  await sleep(240)
  assert.equal((await last(0.08)).peak, 0, "track zero should be silent")
  await page.reload()
  await page.waitForFunction(() => window.rendTest, null, { polling: 20 })
  assert.deepEqual(await page.locator("details input").evaluateAll(list => list.map(input => input.value)), ["50", "0"])
  assert.deepEqual(errors, [])
  await page.close()
}

async function failures(browser, project) {
  // The page asks for the selected track alone. Break the first request, then let the second through.
  const { name, home } = project
  const html = readFileSync(await web(project, { playtest: true }), "utf8")
  assert.ok(!html.includes("audio/mpeg"))
  const build = async () => ({ project, html, rules: "a".repeat(24) })
  const server = await share([name], { build, to: () => join(home, "runs"), key: "test", report() {} })
  await server.ready
  const page = await browser.newPage(), requests = []
  try {
    await page.route("**/*.mp3", route => {
      requests.push(route.request().url())
      return requests.length === 1 ? route.fulfill({ status: 404 }) : route.continue()
    })
    await page.goto(server.url + "/" + name + "/?test")
    await page.waitForFunction(() => window.rendTest)
    assert.equal(requests.length, 0)
    const missing = page.waitForEvent("console", msg => msg.text().includes("Cannot play music track 1"))
    await page.keyboard.press("ArrowLeft")
    await missing
    await page.waitForFunction(() => rendTest.stats().recorded >= 10)
    assert.equal(requests.length, 1)
    const response = page.waitForResponse(res => res.url().endsWith(".mp3"))
    await page.keyboard.press("ArrowRight")
    assert.ok((await response).ok())
    await page.waitForFunction(() => rendTest.stats().recorded >= 25)
    assert.equal(requests.length, 2)
  } finally {
    await page.close()
    await server.close()
  }
  const alone = { ...project, sounds: undefined }
  const file = await web(alone)
  for (const fault of ["device", "decode"]) {
    const page = await browser.newPage()
    await page.goto(pathToFileURL(file).href + "?test")
    await page.waitForFunction(() => window.rendTest)
    await page.evaluate(fault => {
      if (fault === "device") window.AudioContext = undefined
      else document.getElementById("music0").textContent = "AAAA"
    }, fault)
    const warned = page.waitForEvent("console", msg => msg.type() === "warning" && /music/i.test(msg.text()))
    await page.keyboard.press("ArrowLeft")
    await warned
    await page.waitForFunction(() => rendTest.stats().recorded >= 10)
    await page.close()
  }
}

async function runs(browser, project) {
  const without = { ...project, music: undefined }
  const inputs = [1, 2, 3].map(keys => ({ ticks: 30, input: [keys, 0, 0] }))
  const run = async project => scripted(await machine(project), 3, inputs)
  const result = await run(project)
  assert.deepEqual(await run(without), result)
  const exports = WebAssembly.Module.exports(new WebAssembly.Module(readFileSync(await wasm(without))))
  assert.ok(!exports.some(e => e.name === "rend_music"))
  const plain = moth(undefined, { music: { tracks: [{ file: "unused.wav" }] } })
  const { instance: { exports: game } } = await WebAssembly.instantiate(readFileSync(await wasm(plain)))
  game.__wasm_call_ctors()
  assert.equal(game.rend_music(game.blood_alloc(game.rend_size(), 16), 1), 0, "the default must be silence")
  const page = await browser.newPage()
  await page.addInitScript(tap)
  await page.goto(pathToFileURL(await web(project, { tape: result.bytes })).href + "?test")
  await page.waitForFunction(() => window.rendTest, null, { polling: 20 })
  await page.keyboard.press("Shift")
  await page.evaluate(() => { for (let i = 0; i < 60; i++) tick() })
  await sleep(100)
  assert.ok(await page.evaluate(() => rendTest.stats().watching && !window.song), "a replay started music")
  await page.close()
}

// An adaptive game plays before its page has been read. Hold the music back after the first press.
async function arriving(browser) {
  const { dir, project } = adaptiveWalk({ after() {} })
  forget(dir)
  tone(join(dir, "walk/line.wav"), 4, t => Math.cos(2 * Math.PI * t * 240))
  const rules = join(dir, "walk/src/walk.blood")
  writeFileSync(rules, readFileSync(rules, "utf8").replace("    fn outcome(", "    fn music(w: Self) -> u32 { if w.rooms == 0 { 0 } else { 1 } }\n    fn outcome("))
  const html = readFileSync(await web({ ...project, music: { fade: 0.12, tracks: [{ file: join(dir, "walk/line.wav"), volume: 1 }] } })), cut = html.indexOf('id="music0"') + 100
  assert.ok(cut > 100 && html.indexOf("decoder.open()") < cut)
  let body
  const server = createServer((request, response) => {
    if (!request.url.startsWith("/?")) return response.writeHead(404).end()
    response.writeHead(200, { "Content-Type": "text/html" })
    response.write(html.subarray(0, cut))
    body = response
  })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  const page = await browser.newPage(), warnings = []
  page.on("console", msg => { if (/Cannot play music/.test(msg.text())) warnings.push(msg.text()) })
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start
    window.started = 0
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer.duration > 1) started++
      return start.apply(this, args)
    }
  })
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?test`, { waitUntil: "commit" })
    await page.waitForFunction(() => window.rendTest)
    await page.keyboard.press("Space")
    await page.waitForFunction(() => rendTest.stats().recorded >= 20)
    await sleep(200)
    assert.deepEqual(await page.evaluate(() => [document.readyState, started]), ["loading", 0])
    body.end(html.subarray(cut))
    await page.waitForFunction(() => started > 0, null, { timeout: 5000 })
    assert.deepEqual(warnings, [])
  } finally {
    await page.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

const browser = await chromium.launch()
try {
  const project = fixture(), file = join(project.home, "game.html"), target = { name: "web", arch: "wasm32" }
  const sizes = await make(project, target, 1, file)
  const ordinary = readFileSync(await web({ ...project, music: undefined }))
  const music = readFileSync(file, "utf8").match(/<script type="audio\/mpeg"[^]*?<\/script>\n/g).join("")
  assert.ok(sizes.downloadBytes > ordinary.length + music.length)
  console.log("Page", sizes.downloadBytes, "bytes, including", music.length, "of music. Without music or the export stamp", ordinary.length)
  assert.throws(() => inspect({ ...project, downloadLimit: sizes.downloadBytes },
    { target: "web", arch: target.arch, version: 1, artifact: file }), /download has/)
  const broken = track => web({ ...project, music: { ...project.music, tracks: [track] } })
  await assert.rejects(broken({ file: join(project.home, "absent.wav") }), /Supply a music file/)
  await assert.rejects(broken({ ...project.music.tracks[0], loopEnd: 10 }), /Set the loop inside/)
  const files = [false, true].map(sweep => {
    const file = join(project.home, "join.wav")
    tone(file, 8, t => Math.cos(2 * Math.PI * t * (sweep ? 120 + 15 * t : 240)))
    const { lengths } = cut({ file, loopStart: 0 }, project.home)
    assert.deepEqual(lengths, [rate * 4, rate * 4])
    const parts = lengths.map((_, i) => {
      const path = join(project.home, i + ".mp3")
      const bytes = readFileSync(path)
      unlinkSync(path)
      return bytes.toString("base64")
    })
    return { sweep, parts }
  })
  await joins(browser, files)
  for (const engine of [webkit, firefox]) {
    const other = await engine.launch()
    try { await joins(other, files) } finally { await other.close() }
  }
  await settings(browser, file)
  await owned(browser)
  await exercise(browser, file)
  await failures(browser, project)
  await arriving(browser)
  await runs(browser, project)
  console.log("Music, event sounds, pauses, settings, missing tracks, a slow page, device failures and silent replays passed")
} finally {
  await browser.close()
  tidy()
}
