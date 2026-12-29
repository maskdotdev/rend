// Everything here is a disposable, local installation. Only the two finished
// downloads and a summary of their verification are exposed by the HTTP host.
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { chromium } from "playwright"
const exec = promisify(execFile)
export async function packages() {
  const dir = await mkdtemp(".rend/site/stock-")
  const mac = process.platform === "darwin" && process.arch === "arm64"
  const targets = mac ? "macos,web" : "web"
  const run = async (...args) => {
    const { stdout } = await exec("./rend", ["export", ...args, "--version", "1", "--out", dir, "--json"], {
      timeout: 120000,
    })
    return JSON.parse(stdout)
  }
  try {
    const { exports } = await run("quiver", "--targets", targets)
    const { results, play } = await run("check", "quiver", "--runs", "100")
    const files = new Map()
    for (const row of exports) {
      if (!results.some((r) => r.sha256 === row.sha256 && r.artifact === row.artifact))
        throw Error("Missing export check")
      files.set(row.target, await readFile(row.artifact))
    }
    const builds = exports.map(({ target, arch, downloadBytes, installedBytes, sha256 }) => ({
      target,
      arch,
      downloadBytes,
      installedBytes,
      sha256,
    }))
    return { files, report: { builds, play, checked: new Date().toISOString(), targets } }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// A real launch starts a random round and confirms that the signed build
// worked. Separately, use the shipped player's seeded mode and a controlled
// browser clock to compare the same image before and after withdrawal.
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
async function fixedFrame(browser, path) {
  const page = await browser.newPage()
  try {
    await page.route(
      (url) => url.protocol !== "file:",
      (route) => route.abort(),
    )
    const time = new Date("2026-01-01T00:00:00Z")
    await page.clock.install({ time })
    await page.clock.pauseAt(new Date(time.getTime() + 10000))
    await page.goto(pathToFileURL(path).href + "?test&seed=2")
    await page.waitForFunction(() => !!window.rendTest, null, { polling: 20, timeout: 10000 })
    await page.clock.runFor(512)
    const { tick, image } = await page.evaluate(() => ({
      tick: window.rendTest.stats().ticks,
      image: document.getElementById("game").toDataURL("image/png"),
    }))
    if (tick !== 30 || !image.startsWith("data:image/png;base64,"))
      throw Error("Missing the seed 2 checkpoint at tick 30.")
    return { seed: 2, tick, image, frameHash: hash(Buffer.from(image.split(",")[1], "base64")) }
  } finally {
    await page.close()
  }
}

// The signing, the installation and the confirmed launch are ./rend ota game.
export async function trial(name, base, revision) {
  const dir = await mkdtemp(resolve(".rend/site/trial-"))
  const ota = async (command, ...args) => {
    const all = ["ota", "game", command, ...args, "--dir", join(dir, "ota"), "--json"]
    const ran = await exec("./rend", all, { timeout: 120000 }).catch((e) => e)
    if (!ran.stdout) throw Error(ran.stderr || ran.message)
    const said = JSON.parse(ran.stdout)
    if (said.error) throw Error(said.error)
    return said
  }
  let browser
  try {
    await ota("create", name)
    browser = await chromium.launch()
    const log = []
    const file = join(dir, "Quiver.html")
    for (const [expected, bytes] of [
      ["installed", base],
      ["updated", revision],
      ["withdrawn", null],
    ]) {
      if (bytes) {
        await writeFile(file, bytes)
        await ota("sign", name, "--page", file)
      } else await ota("rollback", name, "1")
      const { sequence, outcome, presented, path, reason } = await ota("activate", name)
      if (outcome !== expected || !presented)
        throw Error("Trial " + outcome + ": " + (reason || "no confirmed frame"))
      const restored = bytes || base
      if (!restored.equals(await readFile(path)))
        throw Error("Installed bytes differ from the proposed build")
      const checkpoint = await fixedFrame(browser, path)
      if (outcome === "withdrawn" && checkpoint.frameHash !== log[0].frameHash)
        throw Error("The restored game drew a different frame at seed 2, tick 30.")
      log.push({ sequence, outcome, presented, bytes: restored.length, sha256: hash(restored), ...checkpoint })
    }
    return log
  } finally {
    await browser?.close()
    await rm(dir, { recursive: true, force: true })
  }
}
