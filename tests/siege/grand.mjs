// Keep parity and display pacing separate. The parity run waits for each
// half step. The second run uses the shipped clock and can miss half steps.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { gzipSync, inflateSync } from "node:zlib"
import { demoPage, paths, root } from "../../tools/siege/build.mjs"
import { roster } from "../../tools/siege/rosters.mjs"
import { driveClock, macFrames } from "./clients.mjs"

const MiB = 1024 ** 2
const { words, count } = roster("grand")
const bytes = 4 * words, top = 128 + count * 3
const sha = b => createHash("sha256").update(b).digest("hex")
const read = (dir, name) => readFileSync(join(dir, name))

// Bind the two strips in reverse order to independent slices of a single
// framebuffer. A task writing outside its slice must fail even if the next
// task would cover the mistake. Compare the joined result with a normal draw.
export function checkBands(game, packed) {
  const field = inflateSync(packed.subarray(4), { maxOutputLength: 2 * MiB })
  const n = 1536 * 864, band = n / 2
  const allocations = []
  const allocate = size => {
    const p = game.blood_alloc(size, 16)
    assert.ok(p)
    allocations.push([p, size])
    return p
  }
  try {
    const state = allocate(bytes), art = allocate(field.length)
    const guard = Buffer.alloc(1536 * 4, 0xbd)
    const screen = allocate(4 * n + 2 * guard.length) + guard.length
    const memory = (at, size) => Buffer.from(game.memory.buffer, at, size)
    const frame = memory(screen, n * 4)
    const edges = [memory(screen - guard.length, guard.length), memory(screen + n * 4, guard.length)]
    for (const edge of edges) guard.copy(edge)
    const checkEdges = () => {
      for (const edge of edges) assert.ok(edge.equals(guard), "a draw wrote outside the framebuffer")
    }
    field.copy(memory(art, field.length))
    assert.equal(game.siege_prepare(art, field.length / 4, 0), 1)
    const scene = [state, words, art, field.length / 4]
    const aim = [762, 434]
    assert.equal(game.siege_reset(1234, state, words), 1)
    assert.equal(game.siege_play(180, 0, 0, 0, state, words), 1)
    assert.equal(game.siege_bands(state, words), 1)
    assert.equal(game.siege_band(...scene, 0, 0, 0, screen, band), 0)
    const cameras = [[756, 424], [102, 394], [1472, 716]]
    // Visit each point with the HUD, then without. Key 16 toggles it between visits.
    for (const [x, y] of cameras.flatMap(point => [point, point])) {
      for (const point of [[x, y], [768, 432]]) {
        assert.equal(game.siege_input(10, ...point, state, words), 1)
      }
      assert.equal(game.siege_bands(state, words), 2)
      const before = Buffer.from(memory(state, bytes))
      for (const half of [0, 1]) {
        const whole = half
          ? game.siege_between(...scene, ...aim, screen, n)
          : game.siege_draw(...scene, before.readUInt32LE(80), before.readUInt32LE(84), ...aim, screen, n)
        assert.equal(whole, 1)
        checkEdges()
        const expected = Buffer.from(frame)
        frame.fill(0x35)
        for (const layer of [0, 1]) {
          for (const part of [1, 0]) {
            const other = frame.subarray((1 - part) * band * 4, (2 - part) * band * 4)
            const untouched = Buffer.from(other)
            assert.equal(game.siege_band(...scene, half, layer, part, screen + part * band * 4, band), 1)
            assert.ok(untouched.equals(other), "a band changed its neighbor")
            checkEdges()
          }
          assert.equal(game.siege_finish(...scene, half, layer, ...aim, screen, n), 1)
          checkEdges()
        }
        assert.ok(expected.equals(frame), "split frame changed pixels at " + [x, y, half])
        assert.ok(before.equals(memory(state, bytes)), "drawing modified the battle")
      }
      for (const bad of [[2, 0, 0, band], [0, 2, 0, band], [0, 0, 2, band], [0, 0, 0, band - 1]]) {
        const [half, layer, part, length] = bad
        assert.equal(game.siege_band(...scene, half, layer, part, screen, length), 0)
      }
      assert.equal(game.siege_finish(...scene, 0, 0, ...aim, screen, band), 0)
      checkEdges()
      assert.equal(game.siege_input(10, 768, 432, state, words), 1)
      assert.equal(game.siege_input(16, 0, 0, state, words), 1)
    }
  } finally {
    for (const [p, size] of allocations.reverse()) game.blood_free(p, size)
  }
}
const fighterHash = state => sha(state.subarray(128 * 4, top * 4))

function checkFootprint(report) {
  assert.ok(report.peak_physical_footprint_bytes > 0 && report.peak_physical_footprint_bytes < 30 * MiB,
    "Grand Siege needs a peak below 30 MiB. Measured " + report.peak_physical_footprint_bytes + " bytes")
}

function checkMemory(report) {
  assert.equal(report.state_bytes, bytes)
  assert.ok(report.banded_frames > 0 && report.banded_frames < report.frames_committed,
    "the tour must exercise both the full-frame and two-thread draw paths")
  assert.equal(report.history_capacity_bytes, 11 * bytes)
  assert.equal(report.history_storage, "temporary_file")
  assert.equal(report.frames_by_pool_size.length, 3)
  assert.equal(report.frames_by_pool_size[0], 1)
  assert.ok(report.surfaces >= 2 && report.surfaces <= 3)
  assert.equal(report.surface_allocations, report.surfaces)
  assert.equal(report.surface_bytes, report.surfaces * 1536 * 864 * 4)
  assert.ok(report.mean_active_footprint_bytes >= report.surface_bytes + report.art_bytes + bytes)
  assert.ok(report.mean_active_footprint_bytes <= report.peak_physical_footprint_bytes)
  checkFootprint(report)
  assert.equal(report.steps.draw.samples, report.frames_committed)
  assert.equal(report.steps.commit.samples, report.frames_committed)
  assert.equal(report.active_samples, report.ticks / 60)
  if (report.ticks === 3600) {
    assert.equal(report.idle_surface_bytes, 1536 * 864 * 4)
    assert.ok(report.idle_physical_footprint_bytes < 21 * MiB)
  }
}

function checkControls(dir, prove) {
  mkdirSync(dir)
  prove("--demo", "--smooth", "--proof-controls", dir)
  const r = JSON.parse(read(dir, "proof.json"))
  assert.equal(r.frames, 420)
  assert.equal(r.ticks, 120, "single step and five-second rewind must work after resume")
  assert.equal(r.brief_occlusions, 14)
  assert.ok(r.banded_frames > 0 && r.banded_frames < r.frames)
  assert.ok([2, 3].includes(r.surface_allocations), "the same frame pool must survive every brief occlusion")
  checkFootprint(r)
  assert.ok(r.idle_physical_footprint_bytes >= 1536 * 864 * 4 && r.idle_physical_footprint_bytes < 21 * MiB)
  console.log("Zoom, tracking, pause, rewind and 14 cover/resume cycles, " +
    (r.peak_physical_footprint_bytes / MiB).toFixed(3) + " MiB peak.")
  return r
}

function paced(dir, prove) {
  mkdirSync(dir)
  prove("--demo", "--smooth", "--proof-realtime", dir)
  const r = JSON.parse(read(dir, "proof.json"))
  assert.equal(r.clock, "display_timestamps")
  assert.equal(r.ticks, 3600)
  assert.deepEqual(r.captured_ticks, [])
  assert.ok(r.frames_committed <= 7201 && r.frames_committed + r.busy_retries <= r.refreshes)
  const wait = r.surface_wait
  assert.ok(r.busy_retries <= wait.attempts && wait.attempts <= r.frames_committed + r.busy_retries)
  assert.ok(0 <= wait.longest_retry_streak && wait.longest_retry_streak <= r.busy_retries)
  assert.equal(wait.longest_retry_streak > 0, r.busy_retries > 0)
  assert.ok(0 <= wait.abandoned_ms && wait.abandoned_ms <= wait.total_ms)
  assert.ok(0 <= wait.max_ms && wait.max_ms <= wait.total_ms)
  assert.ok(0 <= r.commits_past_target && r.commits_past_target <= r.frames_committed)
  const lead = r.callback_lead
  const groups = [lead.already_past, lead.under_half_interval, lead.at_least_half_interval]
  const total = field => groups.reduce((sum, g) => sum + g[field], 0)
  assert.equal(lead.already_past.on_time, 0)
  assert.equal(total("busy_retries"), r.busy_retries)
  assert.equal(total("past_target"), r.commits_past_target)
  assert.equal(total("on_time") + total("past_target"), r.frames_committed)
  assert.equal(r.steps.interval.samples, r.frames_committed - 1)
  assert.equal(r.steps.work.samples, r.frames_committed)
  assert.ok(Math.abs(r.steps.interval.total_ms - r.wall_ms) < 0.001)
  checkMemory(r)
  const rate = 1000 * (r.frames_committed - 1) / r.wall_ms
  console.log(rate.toFixed(3) + " unique frame submissions/s, " + (7201 - r.frames_committed) +
    " missed half steps, " + (r.peak_physical_footprint_bytes / MiB).toFixed(3) + " MiB peak.")
  console.log(wait.attempts + " surface waits (" + wait.total_ms.toFixed(2) + " ms), " +
    r.busy_retries + " retries, " + r.commits_past_target + " commits past the display link target.")
  return { ...r, submitted_per_second: rate, missed_half_steps: 7201 - r.frames_committed }
}

// Save the whole run, including browser parity, before enforcing the optional
// display gate. A missed refresh should leave enough evidence to diagnose it.
export function requireCadence(r) {
  const failures = []
  if (!(Math.abs(r.wall_ms - 60000) < 100)) failures.push("duration outside 60 s ± 100 ms")
  if (!(r.submitted_per_second >= 119.4 && r.submitted_per_second <= 120.2)) failures.push("rate outside 119.4–120.2 Hz")
  if (!(r.steps.work.p95_ms < 1000 / 120)) failures.push("p95 processing time reached one refresh")
  assert.equal(failures.length, 0, failures.join(", "))
}

// Save the actual canvas and hash state inside the page instead of sending
// an array of 301,056 numbers to Playwright for each picture.
async function compareBrowser(name, file, folder, reference, rewound, replay) {
  const require = createRequire(import.meta.url)
  const playwright = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const browser = await playwright[name].launch({ headless: true })
  const errors = []
  if (folder) mkdirSync(folder)
  try {
    const page = await browser.newPage({ viewport: { width: 1536, height: 864 } })
    page.on("pageerror", error => errors.push(error.message))
    page.on("request", request => { if (/^https?:/.test(request.url())) errors.push(request.url()) })
    await page.addInitScript(driveClock)
    await page.goto(pathToFileURL(file).href)
    await page.waitForFunction(() => window.battle && window.battle()[22] === 1, null, { polling: 25, timeout: 15000 })
    assert.match(await page.title(), /Grand Siege · Smooth$/)
    const linear = await page.evaluate(() => window.battle().buffer.byteLength)
    assert.ok(linear > bytes && linear < 24 * MiB)
    let previous = 0
    for (const { tick, pixels, state } of reference) {
      const frame = await page.evaluate(async elapsed => {
        window.pulse(elapsed)
        const s = window.battle()
        const c = document.querySelector("canvas")
        const image = c.getContext("2d").getImageData(0, 0, c.width, c.height).data
        const hash = async data => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)))
        return { tick: s[2], bytes: s.buffer.byteLength, state: await hash(s), pixels: await hash(image),
          image: c.toDataURL().split(",")[1] }
      }, tick - previous)
      if (folder) writeFileSync(join(folder, "frame-" + tick + ".png"), Buffer.from(frame.image, "base64"))
      assert.equal(frame.tick, Math.floor(tick))
      assert.equal(frame.bytes, linear)
      assert.equal(Buffer.from(frame.state).toString("hex"), state, name + " state at " + tick)
      assert.equal(Buffer.from(frame.pixels).toString("hex"), pixels, name + " pixels at " + tick)
      previous = tick
    }

    // Both hosts must reach the exact same branch through the public
    // rewind control, whether their checkpoints live in a file or in Wasm.
    await page.keyboard.press("z")
    const restored = await page.evaluate(async () => {
      window.pulse()
      return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", window.battle())))
    })
    assert.equal(Buffer.from(restored).toString("hex"), rewound)
    // A detail view, tracking an ID above 65535 and panning near the
    // right boundary must not modify any of the three words per fighter.
    await page.keyboard.press("r")
    await page.keyboard.press("Space")
    const rosterAt = () => page.evaluate(async end => {
      window.pulse()
      const s = window.battle()
      return { bytes: s.buffer.byteLength, lens: s[end], tracked: s[end + 3], tick: s[2],
        hash: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", s.subarray(128, end)))) }
    }, top)
    const original = await rosterAt()
    const last = await page.evaluate(end => window.battle()[end - 3], top)
    await page.mouse.move((last & 65535) >>> 5, last >>> 21)
    await page.keyboard.press("t")
    assert.equal((await rosterAt()).tracked, count)
    await page.keyboard.press("t")
    await page.keyboard.press("v")
    assert.ok((await rosterAt()).lens > 0)
    await page.keyboard.press("v")
    assert.ok((await rosterAt()).lens >= 0x80000000)
    await page.keyboard.press("ArrowRight")
    await page.mouse.click(605, 21)
    assert.equal((await rosterAt()).lens & 65535, 1472)
    await page.keyboard.press("v")
    assert.deepEqual(await rosterAt(), original)
    if (replay) {
      // This is the actual winning branch from the current search. Run past
      // its last order. Only the player can release the clock at its end.
      await page.goto(pathToFileURL(replay.file).href)
      await page.waitForFunction(() => window.battle && window.battle()[24] > 0, null, { polling: 25 })
      await page.keyboard.press("Space")
      const stopped = await page.evaluate(tick => {
        window.pulse()
        window.pulse(tick + 7)
        const s = window.battle()
        return [s[2], s[4], s[5], s[6], s[20]]
      }, replay.expect.tick)
      const { tick, gate, kills, losses } = replay.expect
      assert.deepEqual(stopped, [tick, gate, kills, losses, 2])
      await page.keyboard.press("Space")
      assert.equal(await page.evaluate(() => {
        window.pulse()
        window.pulse(5)
        return window.battle()[2]
      }), tick + 5)
    }
    assert.deepEqual(errors, [])
    return { name, linear_bytes: linear, checkpoints: reference.length, rewind: rewound, tracked_id: count }
  } finally { await browser.close() }
}

export async function checkGrand({ values, files, folder, summary, art, cli, prove }) {
  const dir = join(folder, "native")
  mkdirSync(dir)
  prove("--demo", "--smooth", values.full ? "--proof-agent" : "--proof", dir)
  const r = JSON.parse(read(dir, "proof.json"))
  assert.equal(r.clock, "one_frame_per_refresh")
  assert.equal(r.ticks, values.full ? 3600 : 900)
  assert.equal(r.frames_committed, 1 + 2 * r.ticks)
  assert.equal(r.steps.play.samples, r.ticks)
  assert.equal(r.frames_committed + r.busy_retries, r.refreshes)
  assert.deepEqual(r.captured_ticks, [0, 145, 160, 300, 300.5, 600, 748, 748.5, 900,
    ...(values.full ? [1650, 1950, 2540, 3100, 3159, 3159.5, 3300, 3445, 3600] : [])])
  checkMemory(r)
  const frames = macFrames(dir, r.captured_ticks)
  const restored = read(dir, "rewound.bin")
  assert.equal(restored.length, bytes)
  assert.equal(restored.readUInt32LE(2 * 4), r.ticks - 300)
  assert.equal(restored.readUInt32LE(20 * 4), 2)
  assert.equal(fighterHash(restored), fighterHash(read(dir, "frame-" + (r.ticks - 300) + ".bin")))
  for (const frame of frames.filter(f => f.tick % 1)) {
    const full = frames.find(f => f.tick === Math.floor(frame.tick))
    assert.equal(frame.state, full.state)
    assert.notEqual(frame.pixels, full.pixels)
  }
  if (values.full) {
    const { gate, kills } = frames.at(-1)
    assert.deepEqual([gate, kills], [summary.agent.gate, summary.agent.kills])
    summary.realtime = paced(join(folder, "realtime"), prove)
  }
  summary.controls = checkControls(join(folder, "controls"), prove)
  const field = read(files.native, "Contents/Resources/field.rpk")
  assert.ok(field.equals(read(paths("grand").out, "field.rpk")))
  assert.equal(field.length, art.stored_bytes)
  assert.equal(r.art_bytes, art.resident_bytes)
  assert.ok(field.length < MiB && r.art_bytes < 1.5 * MiB)
  const bundle = readdirSync(files.native, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).reduce((n, x) => n + statSync(join(x.parentPath, x.name)).size, 0)
  const shell = statSync(join(files.native, "Contents/MacOS/FractaraSiege")).size
  const page = readFileSync(files.web)
  const transfer = gzipSync(page, { level: 9 }).length
  assert.ok(shell < MiB / 2 && bundle < 1.5 * MiB && page.length < 1.5 * MiB)
  assert.ok(transfer < MiB, "Grand Siege exceeds 1 MiB compressed")
  const demo = join(folder, "tour.html")
  const saved = cli("demo", "--save", demo)
  assert.deepEqual(saved, { ok: true, file: demo, bytes: statSync(demo).size })
  assert.deepEqual(readFileSync(demo), readFileSync(demoPage("grand")))
  const replay = { file: join(folder, "winner.html"), expect: JSON.parse(read(folder, "winner.json")).expect }
  const exported = cli("watch", join(folder, "winner.json"), "--save", replay.file)
  assert.deepEqual(exported, { ok: true, file: replay.file, bytes: statSync(replay.file).size })
  summary.art = art
  summary.native = { ...r, shell_bytes: shell, bundle_bytes: bundle, frames,
    field_sha256: sha(field), page_sha256: sha(readFileSync(demo)) }
  summary.web = { bytes: page.length, sha256: sha(page), gzip_bytes: transfer, browsers: [] }
  for (const name of ["chromium", "webkit"]) {
    const result = await compareBrowser(name, demo, join(folder, name), frames, sha(restored), replay)
    summary.web.browsers.push(result)
    console.log(name + " matched " + result.checkpoints + " Mac checkpoints, rewound and took over the exported winner.")
  }
}

// An extracted ZIP can use different deflate streams. Compare both decoded
// payloads with the tested game, then exercise the actual file in each engine.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [page, folder] = process.argv.slice(2)
  if (!folder || process.argv.length !== 4) throw new Error("Usage: node tests/siege/grand.mjs PAGE RUN_DIR")
  const proof = JSON.parse(read(folder, "summary.json"))
  assert.ok(proof.fighters === count && proof.native?.frames?.at(-1).tick === 3600, "Use a full Grand Siege run")
  const html = readFileSync(page, "utf8")
  const payload = name => {
    const tag = '<script type="application/octet-stream" id="' + name + '">'
    const body = html.split(tag)
    assert.equal(body.length, 2, "expected one " + name + " payload")
    return Buffer.from(body[1].split("</script>")[0], "base64")
  }
  const field = read(paths("grand").out, "field.rpk")
  const shipped = payload("field")
  assert.equal(sha(field), proof.native.field_sha256)
  assert.equal(sha(inflateSync(payload("battle"), { maxOutputLength: 512 * 1024 })), proof.wasm.sha256)
  assert.equal(shipped.readUInt32LE(), field.readUInt32LE())
  assert.equal(sha(inflateSync(shipped.subarray(4), { maxOutputLength: 2 * MiB })), sha(inflateSync(field.subarray(4))))
  for (const { name, rewind } of proof.web.browsers) {
    console.log(JSON.stringify(await compareBrowser(name, page, null, proof.native.frames, rewind)))
  }
}
