// Optional macOS memory diagnostic for the visible browser benchmark. It counts only
// the dedicated Playwright installation and refuses to run beside another copy of it.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { pageOptions } from "./visible.mjs"

const source = fileURLToPath(new URL("footprint.c", import.meta.url))
const roles = ["app", "page", "graphics", "other"]

export async function measureFootprint(type, run) {
  assert.equal(process.platform, "darwin", "The footprint diagnostic requires macOS")
  const family = type.name()
  const install = realpathSync(type.executablePath()).match(/^.*\/(?:chromium|webkit)-\d+\//)?.[0]
  assert.ok(install, "Use a Playwright build of Chromium or WebKit")
  const dir = mkdtempSync(join(tmpdir(), "siege-footprint-"))
  let timer
  try {
    const helper = join(dir, "footprint")
    execFileSync("xcrun", ["clang", "-Wall", "-Wextra", "-Werror", "-O2", "-std=gnu11", source, "-o", helper])
    const list = () => execFileSync(helper, [install], { encoding: "utf8" }).split("\n").filter(Boolean)
    const sample = () => summarize(family, list())
    // Detached helpers can briefly outlive their browser.
    const idle = async () => {
      for (let tries = 20; list().length; tries--) {
        assert.ok(tries > 0, "Another Playwright " + family + " browser is using the same installation")
        await sleep(500)
      }
    }
    await idle()
    const blank = await measureBlank(type, sample)
    await idle()
    const samples = []
    const cadence = await run(() => {
      assert.ok(!timer, "The tour started twice")
      const origin = performance.now()
      timer = setInterval(() => {
        const seconds = (performance.now() - origin) / 1000
        if (seconds < 3 || seconds > 58) return
        try {
          samples.push({ seconds: Number(seconds.toFixed(3)), ...sample() })
        } catch (error) {
          console.error("Skipped a footprint sample. " + error.message)
        }
      }, 1000)
    })
    assert.ok(samples.length >= 45, "Only " + samples.length + " usable footprint samples")
    return { cadence, footprint: { blank: aggregate(blank), playing: aggregate(samples), samples } }
  } finally {
    clearInterval(timer)
    rmSync(dir, { recursive: true, force: true })
  }
}

async function measureBlank(type, sample) {
  const browser = await type.launch({ headless: false })
  try {
    const page = await browser.newPage(pageOptions)
    await page.bringToFront()
    await page.goto("about:blank")
    await sleep(2400)
    const samples = [sample()]
    while (samples.length < 6) {
      await sleep(480)
      samples.push(sample())
    }
    return samples
  } finally {
    await browser.close()
  }
}

function summarize(family, rows) {
  // These run under launchd. Everything else must descend from this Node process.
  const detached = family === "chromium" ? /^chrome_crashpad_handler$/ : /^com\.apple\.WebKit\./
  const groups = Object.fromEntries(roles.map(role => [role, { count: 0, bytes: 0 }]))
  let total = 0, helpers = 0
  for (const row of rows) {
    const [ours, bytes, name] = row.split("\t")
    if (ours !== "1") {
      assert.match(name, detached, "Unrelated browser process: " + name)
      helpers++
    }
    const group = groups[roleOf(name)]
    group.count++
    group.bytes += Number(bytes)
    total += Number(bytes)
  }
  assert.ok(groups.app.count === 1 && groups.graphics.count === 1 && groups.page.count > 0 &&
    (family !== "chromium" || helpers <= 2), "Ambiguous browser processes: " + JSON.stringify(groups))
  return { total, groups, helpers }
}

function roleOf(name) {
  if (/^(Playwright|Chromium|Google Chrome for Testing)$/.test(name)) return "app"
  if (name.includes("GPU")) return "graphics"
  return name.endsWith("(Renderer)") || name.includes("WebContent") ? "page" : "other"
}

function aggregate(samples) {
  const mean = fn => Math.round(samples.reduce((sum, s) => sum + fn(s), 0) / samples.length)
  return {
    count: samples.length, mean_bytes: mean(s => s.total), max_sampled_bytes: Math.max(...samples.map(s => s.total)),
    mean_by_role: Object.fromEntries(roles.map(role => [role, mean(s => s.groups[role].bytes)])),
    helper_count_max: Math.max(...samples.map(s => s.helpers)),
  }
}
