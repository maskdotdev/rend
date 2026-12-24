// Drive the offline HTML with the same orders as the Mac proof. Only the display clock is controlled.
// Read the game's state at the Wasm boundary and the final pixels back from the actual canvas.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { root } from "../../tools/siege/build.mjs"
import { roster } from "../../tools/siege/rosters.mjs"

const hash = bytes => createHash("sha256").update(bytes).digest("hex")
const require = createRequire(import.meta.url)

export function driveClock() {
  const pending = new Map()
  let id = 0, now = 0
  window.requestAnimationFrame = callback => { pending.set(++id, callback); return id }
  window.cancelAnimationFrame = id => { pending.delete(id) }
  window.pulse = (ticks = 0) => {
    do {
      if (pending.size > 1) throw new Error("More than one display loop")
      const run = [...pending.values()]
      pending.clear()
      const step = Math.min(5, ticks)
      now += step * 1000 / 60
      for (const callback of run) callback(now)
      ticks -= step
    } while (ticks > 0)
  }
  const instantiate = WebAssembly.instantiate
  WebAssembly.instantiate = async (module, imports) => {
    const { exports } = await instantiate(module, imports)
    return { exports: {
      ...exports,
      siege_reset(seed, at, length) {
        window.battle = () => new Uint32Array(exports.memory.buffer, at, length)
        return exports.siege_reset(seed, at, length)
      },
    } }
  }
}

async function capture(p, folder, tick) {
  const { words, image, digest } = await p.evaluate(async () => {
    const canvas = document.querySelector("canvas")
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height)
    const digest = await crypto.subtle.digest("SHA-256", data)
    return {
      words: Array.from(window.battle()),
      image: canvas.toDataURL().split(",")[1],
      digest: Array.from(new Uint8Array(digest)),
    }
  })
  assert.equal(words[2], Math.floor(tick))
  const state = Buffer.from(new Uint32Array(words).buffer)
  const base = join(folder, "frame-" + tick)
  writeFileSync(base + ".png", Buffer.from(image, "base64"))
  writeFileSync(base + ".bin", state)
  return { tick, state: hash(state), pixels: Buffer.from(digest).toString("hex"), gate: words[4], kills: words[5] }
}

export function macFrames(folder, samples = [0, 60, 300]) {
  return samples.map(tick => {
    const base = join(folder, "frame-" + tick)
    const state = readFileSync(base + ".bin")
    const pixels = readFileSync(base + ".rgba")
    const version = state.readUInt32LE(0)
    const legion = version > 1
    const { count, words, version: expected } = roster(version === 3 ? "grand" : legion)
    assert.equal(version, expected)
    assert.equal(state.length, words * 4)
    assert.equal(state.readUInt32LE(8), Math.floor(tick))
    assert.equal(pixels.length, 1536 * 864 * 4)
    const units = new Set()
    if (!tick) {
      for (let i = 0; i < count; ++i) {
        const u = (128 + i * (legion ? 3 : 12)) * 4
        const p = state.readUInt32LE(u)
        const x = legion ? (p & 65535) >>> 5 : p >>> 8
        const y = legion ? p >>> 21 : state.readUInt32LE(u + 4) >>> 8
        const hp = legion ? state[u + 4] : state.readUInt32LE(u + 8)
        assert.ok(x >= 180 && x <= 1510 && y >= 144 && y <= 714 && hp > 0)
        units.add(x * 864 + y)
      }
      assert.equal(units.size, count, "every fighter starts alive at a distinct position")
    }
    return { tick, state: hash(state), pixels: hash(pixels), gate: state.readUInt32LE(16), kills: state.readUInt32LE(20) }
  })
}

export async function browserProof(name, file, folder, reference, playback, fullBattle, demo, seeded) {
  const playwright = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const browser = await playwright[name].launch({ headless: true })
  const errors = [], requests = []
  mkdirSync(folder, { recursive: true })
  try {
    // 18 pixels of letterbox on either side of the stage in the vertical direction.
    const p = await browser.newPage({ viewport: { width: 1536, height: 900 }, deviceScaleFactor: 1 })
    p.on("pageerror", error => errors.push(error.message))
    p.on("request", request => { if (request.url().startsWith("http")) requests.push(request.url()) })
    await p.addInitScript(driveClock)
    // Wasm memory can only grow. Check each game before navigating
    // away, including the half-tick renderer and replay cache.
    const linearBytes = () => p.evaluate(() => window.battle().buffer.byteLength)
    let initial = 0, largest = 0
    const checkMemory = async () => {
      if (initial) assert.equal(await linearBytes(), initial, "Wasm memory grew during play")
    }
    const open = async path => {
      await checkMemory()
      await p.goto(pathToFileURL(path).href)
      await p.waitForFunction(() => document.querySelector("#message").hidden, null, { polling: 25, timeout: 15000 })
        .catch(async error => { throw new Error(await p.locator("#message").innerText() + " " + errors + error.message) })
      initial = await linearBytes()
      largest = Math.max(largest, initial)
      assert.ok(initial > 0 && initial < 10 * 1024 ** 2, "Wasm exceeded the 10 MiB linear memory budget")
    }
    await open(file)

    const pulse = ticks => p.evaluate(n => window.pulse(n), ticks)
    const header = () => p.evaluate(() => Array.from(window.battle().slice(0, 24)))
    const spell = async (key, x, y) => {
      await p.keyboard.press(key)
      await p.mouse.click(x, y + 18)
      await p.mouse.move(1, 1) // no cursor in the reference frame
    }
    const frames = [await capture(p, folder, 0)]
    await p.keyboard.press("Space")
    await spell("2", 790, 420)
    await pulse(0)
    await pulse(60)
    frames.push(await capture(p, folder, 60))
    if ((await header())[0] === 2) {
      await p.keyboard.press("v")
      await p.keyboard.press("ArrowRight")
      await spell("3", 774, 636)
      await pulse(60)
      frames.push(await capture(p, folder, 120))
      assert.equal(await p.evaluate(() => window.battle()[32027]), 850 + (500 << 16))
      await pulse(60)
      await p.mouse.click(920, 410, { button: "right" })
    } else {
      await spell("3", 850, 500)
      await pulse(120)
    }
    await spell("1", 594, 390)
    if (demo) {
      await pulse(20)
      await p.mouse.move(681, 382 + 18)
      await p.keyboard.press("t")
      await p.mouse.move(1, 1)
      const id = await p.evaluate(() => window.battle()[30131])
      assert.ok(id >= 1 && id <= 10000)
      await pulse(20)
      await p.keyboard.press("l")
      await pulse(20)
      assert.equal(await p.evaluate(() => window.battle()[30131]), id)
      assert.equal(await p.evaluate(() => window.battle()[30132]), 1)
      frames.push(await capture(p, folder, 240))
      await pulse(5)
      await p.keyboard.press("l")
      await pulse(15)
      await p.keyboard.press("t")
      assert.equal(await p.evaluate(() => window.battle()[30131]), 0)
      await pulse(40)
    } else await pulse(120)
    frames.push(await capture(p, folder, 300))
    assert.deepEqual(frames, reference, name + " must match native state and pixels")
    assert.equal((await header())[23], 3)

    await p.keyboard.press("z")
    await pulse(0)
    const rewound = await header()
    assert.deepEqual([rewound[2], rewound[20], rewound[23]], [0, 2, 0])
    await p.mouse.click(810, 420) // orders do not pass through the pause screen
    assert.equal((await header())[23], 0)
    await p.keyboard.press(".")
    assert.equal((await header())[2], 1)
    await p.keyboard.press("r")
    // The Legions title button also directs the camera. Use the ordinary
    // commander here, exactly as in the fixed-camera Mac reference.
    if (demo) await p.keyboard.press("a")
    else await p.mouse.click(1350, 798 + 18)
    await p.mouse.move(1, 1)
    await pulse(0)
    await pulse(600)
    const playing = await header()
    assert.equal(playing[22], 1)
    assert.ok(playing[23] > 0)
    const agent = await capture(p, folder, 600)
    const campaign = []
    if (fullBattle) {
      campaign.push(frames[0], agent)
      await pulse(1200)
      campaign.push(await capture(p, folder, 1800))
      await pulse(1800)
      campaign.push(await capture(p, folder, 3600))
      assert.deepEqual(campaign, fullBattle, name + " must match the full native defense")
      assert.equal((await header())[3], 1, "held the gate for a minute")
      // Traverse all eleven checkpoint slots, including a rewind from the victory screen.
      for (let tick = 3300; tick >= 600; tick -= 300) {
        await p.keyboard.press("z")
        assert.equal((await header())[2], tick)
      }
    }
    await p.keyboard.press("z")
    await pulse(0)
    const handoff = await header()
    assert.deepEqual([handoff[2], handoff[20], handoff[22]], [300, 2, 0])
    await p.keyboard.press("Space")
    await pulse(0)
    await pulse(5)
    assert.equal((await header())[2], 305)
    const replay = []
    if (playback) {
      const path = join(folder, "replay")
      mkdirSync(path, { recursive: true })
      await open(playback.file)
      replay.push(await capture(p, path, 0))
      await p.keyboard.press("f")
      await p.keyboard.press("Space")
      await pulse(0)
      await pulse(60)
      replay.push(await capture(p, path, 60))
      await pulse(0.5)
      replay.push(await capture(p, path, 60.5))
      assert.equal(replay[1].state, replay[2].state, "an extra frame cannot advance the battle")
      assert.notEqual(replay[1].pixels, replay[2].pixels, "living fighters move between ticks")
      await pulse(247) // Cross the end within a batch. No extra ticks may leak into the game.
      replay.push(await capture(p, path, 300))
      assert.deepEqual(replay, playback.frames, name + " must match the native recording")
      assert.equal((await header())[20], 2)
      await p.keyboard.press("Space")
      await pulse(0)
      await pulse(3)
      assert.equal((await header())[2], 303)
      await p.keyboard.press("z")
      assert.equal((await header())[2], 3)
      const earlier = (await header())[23]
      await p.keyboard.press("Space")
      await spell("1", 525, 325)
      await pulse(0)
      await pulse(97)
      assert.equal((await header())[23], earlier + 1, "keep the prefix, replace future orders with a manual rally")
    }
    if (seeded) {
      const path = join(folder, "seed")
      mkdirSync(path)
      await open(seeded.file)
      assert.deepEqual(await capture(p, path, 0), seeded.ready)
      await p.keyboard.press("a")
      await pulse(0)
      await pulse(10)
      await p.keyboard.press("r")
      await pulse(0)
      assert.equal((await header())[1], seeded.seed)
      assert.deepEqual(await capture(p, path, 0), seeded.ready)
    }
    const tour = []
    if (demo) {
      const path = join(folder, "demo")
      mkdirSync(path, { recursive: true })
      await open(demo.file)
      assert.equal((await header())[22], 1, "demo starts without a key")
      if (fullBattle) await p.keyboard.press("f")
      let previous = 0
      for (const { tick } of demo.frames) {
        await pulse(tick - previous)
        tour.push(await capture(p, path, tick))
        previous = tick
      }
      assert.deepEqual(tour, demo.frames, name + " must match the Mac spectator view")
      if (fullBattle) {
        // The result is its own replay. Seek both ways without losing
        // the next order, then finish on the original picture.
        const at = async x => {
          await p.mouse.click(x, 87 + 18)
          await pulse(0)
          return header()
        }
        await p.mouse.click(1350, 792 + 18)
        await pulse(0)
        assert.equal((await header())[2], 0, "Replay starts over")
        const half = await at(768)
        assert.deepEqual([half[2], half[4], half[5]], [1800, campaign[2].gate, campaign[2].kills])
        await p.keyboard.press("Space")
        const frost = await at(656)
        assert.deepEqual([frost[2], frost[20], frost[23]], [120, 2, 0])
        await p.keyboard.press(".")
        assert.equal((await header())[23], 1, "the first Frost still fires")
        const last = await at(888)
        assert.deepEqual([last[2], last[3], last[23]], [3600, 1, 26])
        const result = join(folder, "revisit")
        mkdirSync(result)
        assert.equal((await capture(p, result, 3600)).pixels, tour.at(-1).pixels)
        await p.keyboard.press("d")
        assert.equal((await at(748))[2], 1500)
        await p.keyboard.press("a")
        assert.equal((await at(888))[2], 1500, "a live branch has no future orders")
        // Take over during the first close-up of frost, while the battle is still in progress.
        await open(demo.file)
        await pulse(0)
        await pulse(900)
      }
      const closeup = tour.find(frame => frame.tick === 900)
      const camera = () => p.evaluate(() => Array.from(window.battle().slice(30128, 30130)))
      assert.equal((await camera())[1], 1, "the agent still controls the camera")
      await p.keyboard.press("h")
      await pulse(0)
      const hidden = join(path, "hidden")
      mkdirSync(hidden)
      const image = await capture(p, hidden, 900)
      assert.notEqual(image.pixels, closeup.pixels)
      const unlit = join(path, "unlit")
      mkdirSync(unlit)
      await p.keyboard.press("l")
      await pulse(0)
      assert.notEqual((await capture(p, unlit, 900)).pixels, image.pixels)
      await p.keyboard.press("l")
      await pulse(0)
      assert.deepEqual(await capture(p, hidden, 900), image)
      assert.equal((await camera())[1], 1)
      await p.mouse.click(500, 52 + 18) // reveal the controls, avoiding the hidden map
      await pulse(0)
      assert.deepEqual(await capture(p, path, 900), closeup)
      await p.mouse.click(500, 52 + 18) // refocus on the map
      await pulse(60)
      assert.deepEqual(await camera(), [692 + (427 << 16), 0])
      assert.equal((await header())[22], 1, "changing the camera alone keeps the agent playing")
      await p.keyboard.press("a")
      await pulse(80)
      await spell("2", 768, 432)
      const takeover = await header()
      assert.deepEqual([takeover[22], takeover[10], takeover[11]], [0, 692, 427])
      await open(file)
      for (const start of [() => p.keyboard.press("d"), () => p.mouse.click(1350, 795 + 18)]) {
        await start()
        await pulse(0)
        await pulse(300)
        assert.deepEqual(await capture(p, path, 300), tour.find(frame => frame.tick === 300))
        await p.keyboard.press("r")
        await pulse(0)
      }
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [])
    await checkMemory()
    await p.close()
    const rate = await cadence(browser, file, folder)
    return { name, version: browser.version(), frames, replay, agent, campaign, tour, branch: handoff[2],
      wasm_linear_bytes: largest, rate }
  } finally {
    await browser.close()
  }
}

// A second, normally paced page. The deterministic clock above cannot provide a frame rate.
// Count canvas submissions and refresh callbacks separately. Neither proves scan-out at the panel.
async function cadence(browser, file, folder) {
  const p = await browser.newPage({ viewport: { width: 1152, height: 720 }, deviceScaleFactor: 1 })
  const errors = []
  p.on("pageerror", error => errors.push(error.message))
  await p.addInitScript(() => {
    const puts = []
    const context = CanvasRenderingContext2D.prototype
    const put = context.putImageData
    context.putImageData = function (...args) {
      const result = put.apply(this, args)
      puts.push(performance.now())
      return result
    }
    window.submissions = puts
  })
  await p.goto(pathToFileURL(file).href)
  await p.waitForFunction(() => window.submissions.length === 1)
  // Measure this browser's own pacing when the game is idle, for context on throttled machines.
  const idle = await p.evaluate(() => new Promise(resolve => {
    const first = performance.now()
    let n = 0
    function sample(now) {
      if (now - first < 1000) { ++n; requestAnimationFrame(sample) }
      else resolve({ hz: n * 1000 / (now - first), frames: window.submissions.length })
    }
    requestAnimationFrame(sample)
  }))
  assert.equal(idle.frames, 1)
  await p.keyboard.press("a")
  const round = n => Math.round(n * 10) / 10
  const sample = async first => {
    await p.waitForFunction(i => window.submissions.at(-1) - window.submissions[i] >= 3000, first)
    const times = await p.evaluate(i => window.submissions.slice(i), first)
    const elapsed = times.at(-1) - times[0]
    const intervals = times.slice(1).map((time, index) => time - times[index]).sort((a, b) => a - b)
    return {
      canvas_submissions_per_second: round(intervals.length * 1000 / elapsed),
      sample_ms: round(elapsed), p95_interval_ms: round(intervals[Math.ceil(intervals.length * .95) - 1]),
    }
  }
  const normal = await sample(5)
  const first = await p.evaluate(() => window.submissions.length)
  await p.keyboard.press("f")
  const smooth = await sample(first + 5)
  await p.keyboard.press("Space")
  await p.waitForTimeout(150)
  const paused = await p.evaluate(() => window.submissions.length)
  await p.mouse.move(600, 340)
  await p.waitForTimeout(150)
  assert.equal(await p.evaluate(() => window.submissions.length), paused, "paused pages must not redraw")
  await p.screenshot({ path: join(folder, "paused.png") })
  assert.deepEqual(errors, [])
  return {
    navigation_to_first_canvas_ms: round(await p.evaluate(() => window.submissions[0])),
    idle_refresh_hz: round(idle.hz), normal, smooth,
  }
}
