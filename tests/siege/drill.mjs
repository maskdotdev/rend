// Fork a real, sealed game in both browsers. The display clock is live.
// Only the test sees the Wasm buffer to check that retry restores it in place.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { gzipSync } from "node:zlib"
import { root } from "../../tools/siege/build.mjs"

export function observe() {
  const instantiate = WebAssembly.instantiate
  WebAssembly.instantiate = async (code, imports) => {
    const { instance: { exports } } = await instantiate(code, imports)
    return { instance: { exports: {
      ...exports,
      siege_watch(tape, n, at, words) {
        window.battle = () => new Uint32Array(exports.memory.buffer, at, words)
        return exports.siege_watch(tape, n, at, words)
      },
    } } }
  }
}

async function play(type, name, page, custom) {
  const browser = await type.launch({ headless: true })
  try {
    const p = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    p.on("pageerror", error => errors.push(error.message))
    p.on("request", r => { if (r.url().startsWith("http")) errors.push(r.url()) })
    await p.addInitScript(observe)
    const open = async file => {
      await p.goto(pathToFileURL(file).href)
      await p.waitForFunction(() => {
        const msg = document.querySelector("#loading")
        if (!msg.hidden && !msg.textContent.startsWith("Replaying")) throw new Error(msg.textContent)
        return msg.hidden
      }, null, { timeout: 15000 })
    }
    const snapshot = () => p.evaluate(async () => {
      const state = window.battle()
      const canvas = document.querySelector("#field")
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height)
      const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map(n => n.toString(16).padStart(2, "0")).join("")
      return { state: await hash(state), pixels: await hash(data), bytes: state.buffer.byteLength }
    })
    const score = async (tick, hp) => {
      assert.equal(await p.locator("#tick").innerText(), "Tick " + tick.toLocaleString("en-US"))
      assert.equal(await p.locator("#hp").innerText(), hp + " HP")
      assert.deepEqual(await p.evaluate(() => [window.battle()[2], window.battle()[4]]), [tick, hp])
    }

    await open(page)
    await score(3571, 1)
    const start = await snapshot()
    assert.ok(start.bytes > 0 && start.bytes < 10 * 1024 ** 2)
    const retry = p.locator("#retry")
    await p.locator("#pass").click()
    await retry.waitFor()
    await score(3572, 0)
    assert.equal(await p.locator("#outcome").innerText(), "Gate breached")
    const command = "./rend siege --legion playtest --seed 5885"
    assert.equal(await p.locator("#command").inputValue(), command)
    await retry.click()
    assert.deepEqual(await snapshot(), start)

    await p.keyboard.press("3")
    const field = p.locator("#field")
    if (name === "chromium") {
      const box = await field.boundingBox()
      // At the gate, camera origin (0,288), 3x zoom and 112 rows of HUD omitted.
      await p.mouse.click(box.x + box.width * 598 / 1536, box.y + box.height * 330 / 620)
    } else {
      await field.focus()
      await p.keyboard.press("Shift+ArrowLeft")
      for (let i = 0; i < 3; i++) await p.keyboard.press("Shift+ArrowDown")
      await p.keyboard.press("Enter")
    }
    await retry.waitFor()
    await score(3600, 1)
    assert.equal(await p.locator("#outcome").innerText(), "Gate held")
    assert.equal(await p.locator("#command").inputValue(), command + " --cast 3571:frost:199:435")
    const finish = await snapshot()
    assert.equal(finish.bytes, start.bytes)
    await p.keyboard.press("r")
    assert.deepEqual(await snapshot(), start)
    await p.setViewportSize({ width: 390, height: 844 })
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth === innerWidth &&
      document.documentElement.scrollHeight === innerHeight))

    // A cast at the last recorded tick must have taken effect, even on tick zero.
    await open(custom)
    await score(0, 1000)
    assert.ok(await p.locator('[data-spell="Break armor"]').isDisabled())
    assert.equal(await p.locator("#focus").innerText(), "Gate view")
    await p.locator("#focus").click()
    assert.equal(await p.locator("#focus").innerText(), "Whole field")
    assert.deepEqual(errors, [])
    return { name, start, finish }
  } finally {
    await browser.close()
  }
}

export async function checkDrill(folder, cli) {
  const file = join(folder, "one-spell.html")
  const save = (output, ...args) => {
    const child = spawnSync("./rend", ["siege", "drill", ...args, "--save", output], { encoding: "utf8" })
    const reply = JSON.parse(child.stdout)
    assert.equal(child.status, reply.ok ? 0 : 2)
    return reply
  }
  assert.deepEqual(save(file), { ok: true, file })
  const source = readFileSync(file)
  assert.equal(save(file).ok, false)
  assert.deepEqual(readFileSync(file), source)
  const bad = join(folder, "edited.json")
  const cases = "examples/siege/cases/"
  writeFileSync(bad, readFileSync(cases + "last-stand.json", "utf8").replace("5885", "5886"))
  for (const invalid of [bad, cases + "one-hp.json", cases + "breach.json"]) {
    const refused = join(folder, "refused.html")
    assert.equal(save(refused, invalid).ok, false)
    assert.ok(!existsSync(refused))
  }
  const prefix = join(folder, "prefix.json"), custom = join(folder, "prefix.html")
  cli("playtest", "--seed", "17", "--ticks", "0", "--cast", "0:fire:790:420", "--save", prefix)
  assert.equal(save(custom, prefix).ok, true)
  const require = createRequire(import.meta.url)
  const playwright = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const chromium = await play(playwright.chromium, "chromium", file, custom)
  const webkit = await play(playwright.webkit, "webkit", file, custom)
  assert.deepEqual(chromium.start, webkit.start)
  assert.deepEqual(chromium.finish, webkit.finish)
  const gzip_bytes = gzipSync(source, { level: 9 }).length
  assert.ok(gzip_bytes < 1024 ** 2)
  console.log("One-spell retry restored the exact state and picture. Mouse and keyboard saved the gate at 1 HP.")
  return { bytes: source.length, gzip_bytes, sha256: createHash("sha256").update(source).digest("hex"), browsers: [chromium, webkit] }
}
