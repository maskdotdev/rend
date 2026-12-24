// Drive the offline HTML with the same orders as the Mac proof. Only the display clock is controlled.
// Read the game's state at the Wasm boundary and the final pixels back from the actual canvas.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { root } from "../../tools/siege/build.mjs"

const hash = bytes => createHash("sha256").update(bytes).digest("hex")
const require = createRequire(import.meta.url)

function driveClock() {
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
        window.battle = () => new Uint32Array(exports.memory.buffer, at, 16384)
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
  assert.equal(words[2], tick)
  const state = Buffer.from(new Uint32Array(words).buffer)
  const base = join(folder, "frame-" + tick)
  writeFileSync(base + ".png", Buffer.from(image, "base64"))
  writeFileSync(base + ".bin", state)
  return { tick, state: hash(state), pixels: Buffer.from(digest).toString("hex"), gate: words[4], kills: words[5] }
}

export function macFrames(folder) {
  return [0, 60, 300].map(tick => {
    const base = join(folder, "frame-" + tick)
    const state = readFileSync(base + ".bin")
    const pixels = readFileSync(base + ".rgba")
    assert.equal(state.length, 65536)
    assert.equal(state.readUInt32LE(8), tick)
    assert.equal(pixels.length, 1536 * 864 * 4)
    const units = new Set()
    if (!tick) {
      for (let i = 0; i < 1000; ++i) {
        const u = (128 + i * 12) * 4
        const x = state.readUInt32LE(u) >>> 8, y = state.readUInt32LE(u + 4) >>> 8
        assert.ok(x >= 180 && x <= 1510 && y >= 144 && y <= 714 && state.readUInt32LE(u + 8) > 0)
        units.add(x * 864 + y)
      }
      assert.equal(units.size, 1000, "all 1,000 fighters start alive at distinct positions")
    }
    return { tick, state: hash(state), pixels: hash(pixels), gate: state.readUInt32LE(16), kills: state.readUInt32LE(20) }
  })
}

export async function browserProof(name, file, folder, reference, playback) {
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
    const open = async path => {
      await p.goto(pathToFileURL(path).href)
      await p.waitForFunction(() => document.querySelector("#message").hidden, null, { polling: 25, timeout: 15000 })
        .catch(async error => { throw new Error(await p.locator("#message").innerText() + " " + errors + error.message) })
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
    await spell("3", 850, 500)
    await pulse(120)
    await spell("1", 594, 390)
    await pulse(120)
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
    await p.mouse.click(1350, 798 + 18)
    await p.mouse.move(1, 1)
    await pulse(0)
    await pulse(600)
    const playing = await header()
    assert.equal(playing[22], 1)
    assert.ok(playing[23] > 0)
    const agent = await capture(p, folder, 600)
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
      await p.keyboard.press("Space")
      await pulse(0)
      await pulse(60)
      replay.push(await capture(p, path, 60))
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
      await p.keyboard.press("Space")
      await spell("1", 525, 325)
      await pulse(0)
      await pulse(97)
      assert.equal((await header())[23], 2, "keep frost, replace future orders with a manual rally")
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [])
    return { name, version: browser.version(), frames, replay, agent, branch: handoff[2] }
  } finally {
    await browser.close()
  }
}
