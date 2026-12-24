// The published evidence is a table of native scores. Replay every row in
// an independent Wasm instance and exercise the offline UI in both browsers.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync } from "node:zlib"
import { browserType } from "../../benchmarks/siege/visible.mjs"

async function compare(file) {
  const page = readFileSync(file, "utf8")
  const content = id => page.split('<script id="' + id + '"')[1].split("</script>")[0].split(">")[1]
  const data = JSON.parse(content("results"))
  const module = inflateSync(Buffer.from(content("code"), "base64"))
  const { instance: { exports: game } } = await WebAssembly.instantiate(module)
  game.__wasm_call_ctors()
  const words = 301056, ptr = game.blood_alloc(4 * words, 16)
  assert.ok(ptr)
  const state = new Uint32Array(game.memory.buffer, ptr, words)
  assert.equal(game.siege_reset(data.seed, ptr, words), 1)
  assert.equal(game.siege_play(data.at, 0, 0, 0, ptr, words), 1)
  const mark = state.slice()
  const fields = data.fields ?? [data]
  if (data.spell === "all") assert.deepEqual(fields.map(t => t.spell), ["fire", "frost", "rally"])
  const verify = (action, x, y, expected) => {
    state.set(mark)
    assert.equal(game.siege_play(data.ticks, action, x, y, ptr, words), 1)
    assert.deepEqual(Array.from(state.slice(2, 7)), expected, "Wasm disagrees at " + x + ", " + y)
  }
  const { tick, phase, gate, kills, losses } = data.waiting
  verify(0, 0, 0, [tick, phase, gate, kills, losses])
  const aims = {}
  for (const { spell, rows, best } of fields) {
    const action = ["", "rally", "fire", "frost"].indexOf(spell)
    assert.equal(rows.length, 756)
    assert.ok(action > 0)
    for (const [i, [x, y, ...score]] of rows.entries()) {
      assert.deepEqual([x, y], [196 + 32 * (i % 42), 160 + 32 * Math.floor(i / 42)])
      verify(action, x, y, score)
    }
    const first = [...rows].sort((a, b) => b[4] - a[4] || b[5] - a[5] || a[6] - b[6])[0]
    const safe = [...rows].sort((a, b) => b[4] - a[4] || a[6] - b[6] || b[5] - a[5])[0]
    assert.deepEqual(first.slice(0, 2), [best.x, best.y])
    aims[spell] = { kills: first.slice(0, 2).join(", "), losses: safe.slice(0, 2).join(", ") }
  }
  return { positions: fields.length * 756, best: fields[0].best, aims }
}

async function interact(browserName, file, aims) {
  const browser = await browserType(browserName).launch()
  try {
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 1200, height: 825 } })
    const errors = []
    await page.addInitScript(() => {
      const create = WebAssembly.instantiate
      WebAssembly.instantiate = async (...args) => {
        const result = await create(...args)
        window.usage = () => result.instance.exports.memory.buffer.byteLength
        return result
      }
    })
    page.on("pageerror", err => errors.push(err.message))
    page.on("request", req => { if (/^https?:/.test(req.url())) errors.push(req.url()) })
    await page.goto(pathToFileURL(file).href)
    await page.waitForFunction(() => !document.querySelector("#play").disabled || document.querySelector(".error"))
    assert.equal(await page.locator(".error").count(), 0)
    const initial = await page.locator("#location").innerText()
    assert.equal(await page.locator("#rank").innerText(), "Rank 1 of 756")
    const surface = page.locator("#surface")
    const verify = async button => {
      await page.locator(button).click()
      await page.waitForSelector("#status[data-ok=true], .error", { timeout: 10000 })
      assert.equal(await page.locator(".error").count(), 0)
      const text = await page.locator("#status").innerText()
      await page.locator("#wait").click()
      return text
    }
    const cast = await verify("#play")
    const waiting = await verify("#wait")
    await surface.press("Home")
    await surface.press("ArrowRight")
    await surface.press("ArrowDown")
    assert.equal(await page.locator("#location").innerText(), "228, 192")
    await page.reload()
    await page.waitForFunction(() => !document.querySelector("#play").disabled)
    assert.equal(await page.locator("#location").innerText(), "228, 192")
    await page.locator("#show").uncheck()
    assert.equal(await page.locator("#chart").isVisible(), false)
    await page.setViewportSize({ width: 393, height: 852 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const box = await surface.boundingBox()
    await page.touchscreen.tap(box.x + box.width * 964 / 1536, box.y + box.height * 304 / 640)
    assert.equal(await page.locator("#location").innerText(), "964, 416")
    const other = await verify("#play")
    await page.locator("#best").click()
    assert.equal(await page.locator("#location").innerText(), initial)
    const readings = {}
    for (const [spell, targets] of Object.entries(aims)) {
      if (Object.keys(aims).length > 1) await page.click('[data-spell="' + spell + '"]')
      for (const [goal, location] of Object.entries(targets)) {
        await page.click('[data-goal="' + goal + '"]')
        assert.equal(await page.locator("#location").innerText(), location)
        assert.equal(await page.locator("#rank").innerText(), "Rank 1 of 756")
        assert.equal(await page.locator("#range i").count(), 12)
        if (goal === "losses") readings[spell] = await verify("#play")
      }
    }
    await surface.press("Home")
    await surface.press("ArrowDown")
    await page.click("#play")
    await page.click('[data-goal="kills"]')
    assert.equal(await page.locator(".playing").count(), 0)
    assert.equal(await page.locator("#location").innerText(), "196, 192")
    const spell = await page.locator("#spell").innerText()
    await page.reload()
    await page.waitForFunction(() => !document.querySelector("#play").disabled)
    assert.equal(await page.locator("#spell").innerText(), spell)
    assert.equal(await page.locator("#location").innerText(), "196, 192")
    assert.deepEqual(errors, [])
    return { cast, waiting, other, readings, wasm_bytes: await page.evaluate(() => window.usage()) }
  } finally { await browser.close() }
}

export function checkTactics(folder) {
  const file = join(folder, "tactics.html")
  const args = ["-B", "-m", "examples.siege.tactics", "--ticks", "1", "--spell", "all", "--page", file]
  execFileSync("python3", args, { stdio: ["ignore", "ignore", "inherit"] })
  return verifyPage(file)
}

async function verifyPage(file) {
  const check = await compare(file)
  const chromium = await interact("chromium", file, check.aims)
  const webkit = await interact("webkit", file, check.aims)
  assert.deepEqual(chromium, webkit)
  return { ...check, chromium, webkit }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await verifyPage(process.argv[2])))
