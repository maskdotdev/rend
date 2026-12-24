// Drive a real export. Only the full siege uses a controlled clock.
// The one-spell fork starts from a different host with its own live clock.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync } from "node:zlib"
import { paths, root } from "../../tools/siege/build.mjs"
import { driveClock } from "./clients.mjs"
import { observe } from "./drill.mjs"

const sha = bytes => createHash("sha256").update(bytes).digest("hex")

// Point this at an extracted release and its matching full QA folder.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, folder] = process.argv.slice(2)
  if (!folder || process.argv.length !== 4) throw new Error("Usage: node tests/siege/showcase.mjs PAGE RUN_DIR")
  const proof = JSON.parse(readFileSync(join(folder, "summary.json")))
  assert.ok(proof.fighters === 10000 && proof.mac?.demo?.frames && proof.web?.drill, "Use a full Legions run")
  console.log(JSON.stringify(await checkShowcase(file, proof)))
}

export async function checkShowcase(file, proof) {
  const source = readFileSync(file), html = source.toString()
  assert.ok(source.length < 1536 * 1024)
  // A release ZIP can encode either stream more tightly. The decompressed
  // bytes must be identical to the module and assets in the regular export.
  const blocks = [...html.matchAll(/<script type="application\/octet-stream" id="(program|art)">([\w+/=]+)<\/script>/g)]
  assert.deepEqual(blocks.map(m => m[1]), ["program", "art"])
  assert.equal(sha(inflateSync(Buffer.from(blocks[0][2], "base64"))), proof.wasm.sha256)
  const field = readFileSync(join(paths(true).out, "field.rpk"))
  const art = Buffer.from(blocks[1][2], "base64")
  assert.equal(sha(field), proof.mac.field_sha256)
  assert.equal(art.readUInt32LE(), field.readUInt32LE())
  assert.equal(sha(inflateSync(art.subarray(4))), sha(inflateSync(field.subarray(4))))

  const require = createRequire(import.meta.url)
  const playwright = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const browsers = []
  for (const name of ["chromium", "webkit"]) {
    const browser = await playwright[name].launch({ headless: true })
    try {
      browsers.push(await playShowcase(browser, name, pathToFileURL(file), proof))
    } finally {
      await browser.close()
    }
  }
  assert.deepEqual(browsers[0].replays, browsers[1].replays)
  return { bytes: source.length, sha256: sha(source), browsers }
}

export async function playShowcase(browser, name, url, { mac, web }) {
  const localTLS = url.protocol === "https:" && url.hostname === "127.0.0.1"
  assert.ok(url.protocol === "file:" || localTLS)
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 },
    hasTouch: true, acceptDownloads: true, ignoreHTTPSErrors: localTLS })
  const errors = []
  p.setDefaultTimeout(15000)
  p.on("pageerror", e => errors.push(e.message))
  p.on("request", request => {
    if (new URL(request.url()).origin !== url.origin && !request.url().startsWith("blob:")) errors.push(request.url())
  })
  if (!localTLS) await p.route(/^https?:/, route => route.abort())
  await p.addInitScript({ content: `if (location.hash === "#spell") (${observe})(); else (${driveClock})();` })
  const wait = async mode => {
    await p.waitForFunction(mode => {
      const id = mode === "spell" ? "#loading" : "#message"
      if ((location.hash.slice(1) || "watch") !== mode || !document.querySelector(id)?.hidden) return false
      return !!window.battle && (mode === "spell" || document.title !== "Emberfall · Legions")
    }, mode, { polling: 25 })
    assert.deepEqual(errors, [])
  }
  const go = async mode => {
    if (!["play", "spell", "watch"].includes(mode)) await p.locator("#library").click()
    const before = await p.evaluate(() => performance.timeOrigin)
    await p.locator('a[href="#' + mode + '"]').click()
    await p.waitForFunction(before => performance.timeOrigin !== before, before, { polling: 25 })
    await wait(mode)
  }
  const key = k => p.locator('[data-key="' + k + '"]').click()
  const state = () => p.evaluate(() => Array.from(window.battle().slice(0, 25)))
  const pulse = (ticks = 0) => p.evaluate(n => window.pulse(n), ticks)
  const frame = () => p.evaluate(async () => {
    const s = window.battle(), canvas = document.querySelector("canvas")
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
    const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
      .map(n => n.toString(16).padStart(2, "0")).join("")
    return { tick: s[2], gate: s[4], kills: s[5], state: await hash(s), pixels: await hash(data) }
  })

  // Verify the actual download through the native game, including the
  // fingerprint of all 10,000 fighters. The browser owns the temporary file.
  const downloads = []
  const save = async () => {
    const s = await state()
    await p.locator("#library").click()
    const [download] = await Promise.all([p.waitForEvent("download"), p.locator("#download").click()])
    const path = await download.path()
    assert.equal(download.suggestedFilename(), "emberfall-" + s[1] + "-" + s[2] + ".json")
    const result = JSON.parse(execFileSync("./rend", ["siege", "--legion", "replay", path], { cwd: root }))
    assert.equal(result.ok, true)
    assert.deepEqual([result.seed, result.tick, result.gate, result.kills, result.losses, result.casts.length],
      [s[1], s[2], s[4], s[5], s[6], s[23]])
    const bytes = readFileSync(path)
    downloads.push({ tick: s[2], bytes: bytes.length, digest: result.digest, sha256: sha(bytes) })
    await p.keyboard.press("Escape")
    await p.waitForFunction(() => document.activeElement.id === "battle", null, { polling: 25 })
    await pulse()
    assert.deepEqual(await state(), s)
    return bytes
  }

  await p.goto(url.href)
  await wait("watch")
  await key("f")
  await pulse()
  let last = 0
  for (const expected of mac.demo.frames) {
    await pulse(expected.tick - last)
    // Interpolated pixels still belong to the preceding whole simulation tick.
    assert.deepEqual(await frame(), { ...expected, tick: Math.floor(expected.tick) })
    last = expected.tick
    if (last === 160) {
      await save()
      await p.locator("#help").click()
      await pulse(60)
      assert.deepEqual(await frame(), expected)
      await p.keyboard.press("Escape")
      await p.waitForFunction(() => document.activeElement.id === "battle", null, { polling: 25 })
      await pulse()
      await key("l")
      await pulse()
      assert.notEqual((await frame()).pixels, expected.pixels)
      await key("l")
      await pulse()
      assert.deepEqual(await frame(), expected)
    }
  }

  const replays = {}
  for (const [id, source] of [["commander", "commander"], ["rescue", "rescue"], ["flawless", "legions"]]) {
    const example = JSON.parse(readFileSync(join(root, "examples/siege/cases", source + ".json")))
    await go(id)
    await pulse()
    await pulse(3600)
    const { tick, gate, kills, losses } = example.expect
    const end = await state()
    assert.deepEqual(end.slice(1, 7), [example.seed, tick, 1, gate, kills, losses])
    assert.equal(end[23], example.casts.length)
    replays[id] = await frame()
    if (id === "rescue") assert.deepEqual(await save(), readFileSync(join(root, "examples/siege/cases/rescue.json")))
  }
  await go("challenge")
  assert.deepEqual(await frame(), mac.seeded.ready)
  await go("play")
  assert.deepEqual(await frame(), mac.frames[0])

  // The portrait controls must actually select and cast a spell in Blood.
  await p.setViewportSize({ width: 390, height: 844 })
  await p.locator('[data-key="p"]').tap()
  await pulse()
  await p.locator('[data-key="3"]').tap()
  await pulse(10)
  const box = await p.locator("#battle").boundingBox()
  await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await pulse(1)
  const cast = await state()
  assert.equal(cast[21], 3)
  assert.equal(cast[23], 1)
  assert.ok(cast[18] > 0)
  await save()
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth === innerWidth &&
    document.documentElement.scrollHeight === innerHeight))
  await p.locator('[data-key="z"]').tap()
  await pulse()
  const rewind = await state()
  assert.deepEqual([rewind[2], rewind[20], rewind[23]], [0, 2, 0])

  // Rotating a paused game must not require a new tick. The match title
  // stays in one place in the document even as the layouts change.
  for (const [width, height] of [[844, 390], [768, 1024], [390, 844]]) {
    await p.setViewportSize({ width, height })
    const portrait = height > width
    await p.waitForFunction(portrait => {
      const gate = document.getElementById("gate")
      return portrait ? gate.offsetWidth > 0 && gate.textContent === "1000" : !gate.offsetWidth
    }, portrait, { polling: 25 })
    assert.ok(await p.evaluate(() => {
      const box = document.getElementById("battle").getBoundingClientRect()
      return box.top >= 0 && box.bottom <= innerHeight + 0.5 &&
        document.documentElement.scrollWidth === innerWidth && document.documentElement.scrollHeight === innerHeight
    }), "Game did not fit " + width + "×" + height)
    assert.equal(await p.locator('[data-key="3"]').isVisible(), portrait)
    assert.deepEqual(await state(), rewind)
  }

  await go("spell")
  const drill = web.drill.browsers.find(b => b.name === name)
  const compare = async reference => {
    const { state, pixels } = await frame()
    const bytes = await p.evaluate(() => window.battle().buffer.byteLength)
    assert.deepEqual({ state, pixels, bytes }, reference)
  }
  await compare(drill.start)
  await p.locator("#pass").tap()
  await p.locator("#retry").waitFor()
  assert.equal(await p.locator("#hp").innerText(), "0 HP")
  await p.locator("#retry").tap()
  await compare(drill.start)
  await p.locator("[data-spell]").nth(2).tap()
  const field = await p.locator("#field").boundingBox()
  await p.touchscreen.tap(field.x + field.width * 598 / 1536, field.y + field.height * 330 / 620)
  await p.locator("#retry").waitFor()
  assert.equal(await p.locator("#hp").innerText(), "1 HP")
  await compare(drill.finish)
  await go("watch")
  assert.deepEqual(await frame(), mac.demo.frames[0])
  assert.deepEqual(errors, [])
  return { name, version: browser.version(), tour: mac.demo.frames.length, replays, downloads, touchCast: cast[21], restored: true }
}
