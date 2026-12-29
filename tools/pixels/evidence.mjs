// Plays a verified recording in the real players and compares what they showed with a headless run.
// The Mac window plays in real time. Browsers get a simulated 60 Hz animation clock, so their runs
// prove states and pictures, never a frame rate. No player reads or writes a save.
// A game that draws packets must send the same ones and look alike, within what a GPU may round. Its page also
// keeps a picture of every stop for a person to look at.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { quadCamera } from "./camera.mjs"
import { pictures, checkPicture, commands, loadPlaywright } from "./pictures.mjs"
import { cpus } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { native, root, web } from "./build.mjs"
import { machine } from "./machine.mjs"
import { tapeCodec } from "./tape.mjs"

export const hooks = "tools/pixels/evidence.h"
const SAMPLES = 8 // worlds and canvases compared in each browser

const told = (command, ...args) => { try { return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10e3 }).trim() } catch { return "" } }

/** What this computer is and how it is powered, for a receipt. It keeps no name, serial number or address. What it cannot
 *  find out stays empty, and then the receipt proves nothing. */
export function computer() {
  const cores = cpus().length, about = { platform: process.platform, local: true, cores, processor: cpus()[0]?.model ?? "" }
  if (process.platform === "darwin") {
    const settings = told("pmset", "-g"), mode = settings.match(/^\s*(?:lowpowermode|powermode)\s+(\d)/m)?.[1]
    return { ...about, model: told("sysctl", "-n", "hw.model"), os: `macOS ${told("sw_vers", "-productVersion")} (${told("sw_vers", "-buildVersion")})`,
      physical: told("sysctl", "-n", "kern.hv_vmm_present") === "0",
      power: { source: told("pmset", "-g", "batt").match(/'(.+?)'/)?.[1] ?? "", mode: { 0: "automatic", 1: "low", 2: "high" }[mode] ?? "" } }
  }
  if (process.platform === "linux") {
    const line = file => { try { return readFileSync(file, "utf8").trim() } catch { return "" } }, supplies = "/sys/class/power_supply"
    const machine = told("sh", "-c", "systemd-detect-virt || true") // it fails when it says "none"
    let mains
    try { mains = readdirSync(supplies).filter(name => line(join(supplies, name, "type")) === "Mains").map(name => line(join(supplies, name, "online"))) } catch { mains = [] }
    return { ...about, model: line("/sys/class/dmi/id/product_name"), os: line("/etc/os-release").match(/^PRETTY_NAME="?(.*?)"?$/m)?.[1] ?? "", physical: machine === "none",
      power: { source: mains.includes("1") ? "AC Power" : mains.length ? "Battery Power" : "", mode: line("/sys/firmware/acpi/platform_profile") } }
  }
  if (process.platform === "win32") {
    const ask = what => told("powershell", "-NoProfile", "-Command", what), model = ask("(Get-CimInstance Win32_ComputerSystem).Model")
    return { ...about, model, os: ask("(Get-CimInstance Win32_OperatingSystem).Caption + ' ' + (Get-CimInstance Win32_OperatingSystem).Version"),
      physical: !!model && !/virtual|vmware|kvm|qemu/i.test(model),
      power: { source: { 1: "Battery Power", 2: "AC Power" }[ask("(Get-CimInstance Win32_Battery | Select-Object -First 1).BatteryStatus")] ?? "", mode: ask("powercfg /getactivescheme").match(/\((.*)\)/)?.[1] ?? "" } }
  }
  return { ...about, model: "", os: "", physical: false, power: { source: "", mode: "" } }
}

/** The commit that was built and whether the files differ from it. */
export const revision = () => ({ commit: told("git", "-C", root, "rev-parse", "HEAD"), edited: told("git", "-C", root, "status", "--porcelain", "--untracked-files=no") !== "" })

/** Keeps one receipt where ./rend proof looks for it. The name holds the time and never a device. */
export function keep(kind, game, receipt) {
  const folder = join(root, ".rend", kind, game), file = join(folder, `${receipt.at.replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}.json`)
  mkdirSync(folder, { recursive: true })
  writeFileSync(file, JSON.stringify(receipt) + "\n", { flag: "wx" })
  return file
}

/**
 * Runs players side by side, each started with a signal that stops it. The first failure, an interrupt
 * or the deadline stops them all, and this only returns once every one of them has.
 */
export async function together(players, seconds) {
  const stop = new AbortController()
  const interrupt = name => stop.abort(Error("Interrupted by " + name))
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"]
  const timer = seconds && setTimeout(() => stop.abort(Error(
    `The players did not finish in ${seconds} seconds. A Mac window needs an unlocked, visible display.`)), seconds * 1000)
  for (const name of signals) process.once(name, interrupt)
  try {
    const results = await Promise.all(players.map(async play => {
      try { return await play(stop.signal) } catch (error) { stop.abort(error) }
    }))
    stop.signal.throwIfAborted()
    return results
  } finally {
    clearTimeout(timer)
    for (const name of signals) process.off(name, interrupt)
  }
}

/** Moves a headless session with the players' inputs forward to any later input. */
export async function reference(project, tape) {
  const world = await machine(project, true, true)
  world.reset(tape.seed, tape.profile, tape.version, tape.first)
  let tick = 0
  return input => {
    while (tick < input) {
      const [keys, x, y, batch] = tape.at(tick++)
      world.tick(keys, x, y, batch, false)
    }
    if (tick === tape.length) assert.equal(world.codec.worldHash(world.s), tape.finalHash, "Replay diverged")
    return world
  }
}

// A player may write an old recording in a newer format. Compare what it says before its bytes.
function checkRecording(project, original, folder) {
  const saved = readFileSync(join(folder, "recording." + project.tape.extension))
  if (saved.equals(original)) return "identical"
  const { openTape } = tapeCodec(project), before = openTape(original), after = openTape(saved)
  const facts = ({ seed, profile, length, finalHash }) => ({ seed, profile, length, finalHash })
  assert.deepEqual(facts(after), facts(before), folder + " holds another recording")
  assert.ok(after.version >= before.version, folder + " holds a recording for older rules")
  for (let i = 0; i < before.length; i++) assert.deepEqual(after.at(i), before.at(i), `${folder} changed input ${i}`)
  return "same inputs"
}

/** Hands `use` a function that draws a frame without the Mac player. Built-in quads use the CPU reference.
 *  Custom materials use the WebGL presenter, just as they do for a screenshot sheet. */
async function redrawn(project, use) {
  if (!project.presentation?.quads || project.presentation.fragment) return pictures(project, use)
  const draw = await quadCamera(project)
  return use(async frame => Buffer.from(await draw(new Uint32Array(Uint8Array.from(commands(frame)).buffer), project.width, project.height)))
}

/** Replays `file` in a developer build and checks every surface it kept. `expected` is what it should record. */
export async function playMac(project, app, folder, { file, expected = readFileSync(file), env, signal }) {
  mkdirSync(folder)
  await promisify(execFile)(join(app, "Contents/MacOS", project.title), ["--replay", file],
    { env: { ...process.env, ...env, REND_PROOF: folder }, signal, killSignal: "SIGKILL" })
  const tape = tapeCodec(project).openTape(expected), seek = await reference(project, tape)
  const shots = readdirSync(folder).filter(name => name.endsWith(".bgra"))
    .map(name => name.match(/\d+/g).map(Number)).sort(([a], [b]) => a - b)
  assert.equal(shots.at(-1)?.[0], tape.length, "The Mac player kept no final surface")
  let maxMean = 0
  await redrawn(project, async present => {
    for (const [input, alpha] of shots) {
      const name = `${input}-${alpha}`
      const packets = present && readFileSync(join(folder, name + ".packets"))
      maxMean = Math.max(maxMean, await checkPicture(present, seek(input).draw(alpha, true),
        readFileSync(join(folder, name + ".bgra")), packets, "Mac at " + name, true))
    }
  })
  return { clock: "real time", surfaces: shots.length, ...(project.presentation && { maxMean }),
    recording: checkRecording(project, expected, folder) }
}

/**
 * Opens a browser with empty storage and no network, and hands `play` the controls of its page. The page
 * runs unmodified. Only its animation clock is ours, so no step waits for a display.
 */
export async function playWeb(project, engine, signal, play) {
  const playwright = await loadPlaywright()
  const instance = await playwright[engine].launch({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
  const close = () => instance.close().catch(() => {})
  signal.addEventListener("abort", close)
  try {
    signal.throwIfAborted()
    const context = await instance.newContext({ viewport: { width: project.width, height: project.height } })
    const errors = [], page = await context.newPage()
    await context.route(/^(https?|wss?):/, route => { errors.push(route.request().url()); return route.abort() })
    page.on("pageerror", error => errors.push(error.message))
    await page.addInitScript(() => {
      let next, now = 100
      window.requestAnimationFrame = callback => { next = callback; return 1 }
      window.cancelAnimationFrame = () => { next = null }
      const frame = ms => {
        if (!next) throw Error(document.getElementById("failure").textContent)
        next(now += ms)
      }
      window.advance = ticks => { for (; ticks > 0; ticks--) frame(1000 / 60) }
      // A quiet screen can leave its last ticks undrawn. No time passes here, so nothing ticks.
      window.redraw = () => {
        document.getElementById("game").dispatchEvent(new Event("contextrestored"))
        looking = true
        frame(0)
        looking = false
      }
      // A GPU in software takes most of the time and only the pictures we keep need it. Everything up to this
      // call still happens for every frame.
      let looking = false
      const { prototype } = WebGL2RenderingContext, paint = prototype.drawArraysInstanced
      prototype.drawArraysInstanced = function (...args) { if (looking) paint.apply(this, args) }
    })

    const advance = ticks => page.evaluate(ticks => window.advance(ticks), ticks)
    const stats = () => page.evaluate(() => window.rendTest.stats())
    async function open(file) {
      await page.goto(pathToFileURL(file).href + "?test")
      await page.waitForFunction(() => window.rendTest || !document.getElementById("failure").hidden, undefined, { polling: 30 })
      assert.equal(await page.locator("#failure").textContent(), "")
      await advance(1) // the first frame only starts the clock
    }
    /** Compares the whole world and every canvas pixel. */
    async function check(world, label, present) {
      const shown = await page.evaluate(() => {
        const pack = ({ buffer, byteOffset, byteLength }) => {
          const bytes = new Uint8Array(buffer, byteOffset, byteLength)
          let text = ""
          for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
          return btoa(text)
        }
        window.redraw()
        const canvas = document.getElementById("game")
        const data = window.rendTest.pixels?.() ?? canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
        return { world: pack(window.rendTest.snapshot()), pixels: pack(data), packets: window.rendTest.packets && pack(window.rendTest.packets()) }
      })
      const { buffer, byteOffset, byteLength } = world.s
      assert.ok(Buffer.from(buffer, byteOffset, byteLength).equals(Buffer.from(shown.world, "base64")), `${engine} reached another world at ${label}`)
      return checkPicture(present, world.draw(256), Buffer.from(shown.pixels, "base64"),
        shown.packets && Buffer.from(shown.packets, "base64"), `${engine} at ${label}`)
    }
    /** Saves the recording as a player would, compares it and keeps a screenshot. */
    async function save(folder, expected) {
      mkdirSync(folder, { recursive: true })
      const download = page.waitForEvent("download", { timeout: 10000 })
      await page.keyboard.press("KeyV")
      await (await download).saveAs(join(folder, "recording." + project.tape.extension))
      await page.evaluate(() => window.redraw())
      await page.screenshot({ path: join(folder, "final.png") })
      return checkRecording(project, expected, folder)
    }
    /** Plays a page's recording to its end, with stops to compare it. */
    async function replay(file, folder, expected) {
      const tape = tapeCodec(project).openTape(expected), seek = await reference(project, tape)
      const stops = new Set(Array.from({ length: SAMPLES }, (_, i) => Math.ceil(tape.length * (i + 1) / SAMPLES)))
      await open(file)
      let at = 0, maxMean = 0
      await pictures(project, async present => {
        for (const input of stops) {
          await advance(input - at)
          // A cold replay can spend several display frames at the tick of an arrival.
          if (project.pictures) {
            for (let n = (await stats()).played; n < input; n = (await stats()).played) {
              await page.waitForTimeout(1)
              await advance(input - n)
            }
          }
          maxMean = Math.max(maxMean, await check(seek(input), "input " + input, present))
          if (project.presentation) {
            mkdirSync(folder, { recursive: true })
            await page.screenshot({ path: join(folder, `${String(input).padStart(6, "0")}.png`) })
          }
          at = input
        }
      })
      const { watching, played } = await stats()
      assert.deepEqual([watching, played], [false, tape.length])
      return { clock: "simulated 60 Hz", samples: stops.size, ...(project.presentation && { maxMean }), recording: await save(folder, expected) }
    }

    const result = await play({ page, advance, stats, open, check, save, replay })
    assert.deepEqual(errors, [])
    return { version: instance.version(), ...result }
  } finally {
    signal.removeEventListener("abort", close)
    await close()
  }
}

/** Compares a fork, whose inputs a test entered itself, with a headless run of the same recording. */
export async function finalWorld(project, bytes) {
  const tape = tapeCodec(project).openTape(bytes)
  return (await reference(project, tape))(tape.length)
}

/** Everything goes to a new folder in `parent`. `bytes` must already have been verified. */
export async function evidence(project, bytes, target, parent, browser) {
  const mac = target !== "web", browsers = target !== "macos"
  mkdirSync(parent, { recursive: true })
  if (browsers) await loadPlaywright()
  const app = mac && await native(project, { qa: true, qaHeader: hooks })
  const page = browsers && await web(project, { tape: bytes })

  const folder = mkdtempSync(join(parent, project.name + "-")), file = join(folder, "original." + project.tape.extension)
  writeFileSync(file, bytes, { flag: "wx" })
  const { length } = tapeCodec(project).openTape(bytes)
  const players = {
    ...(mac && { macos: signal => playMac(project, app, join(folder, "macos"), { file, signal }) }),
    ...(browsers && Object.fromEntries((browser ? [browser] : ["chromium", "webkit"]).map(engine => [engine, signal =>
      playWeb(project, engine, signal, player => player.replay(page, join(folder, engine), bytes))]))),
  }
  try {
    const results = await together(Object.values(players), 60 + Math.ceil(length / 60 * 1.5))
    return { folder, ...Object.fromEntries(Object.keys(players).map((name, i) => [name, results[i]])) }
  } catch (error) {
    throw Error(`${error.message}\nThe incomplete evidence is in ${folder}`, { cause: error })
  }
}
