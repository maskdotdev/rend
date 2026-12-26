// Runs `./rend devices`. Plays one fixed course of a game on many devices and compares what became of it: the world after
// every tick, the state of the session after every tick and every tenth picture. Nothing here is close enough. A device
// agrees when every bit does.
//
// The course is made in Node, by the game's own policies and by the simple players of press.mjs. After that no device
// decides anything, so a bot may use floating point and a clock may run as it likes.
import { execFile, execFileSync, spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { networkInterfaces, release, tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs, promisify } from "node:util"
import { inflateSync } from "node:zlib"
import { decodeCourse, encodeCourse, play } from "../../platform/course/course.mjs"
import { readGame } from "../export/project.mjs"
import { mingw, ndkTools } from "../lib/natives.mjs"
import { tools } from "../lib/tools.mjs"
import { artwork, browserMachine, library, out, root, sized, wasm } from "./build.mjs"
import { catalog } from "./catalog.mjs"
import { plain, readFields, viewOf } from "./fields.mjs"
import { worldSpan } from "./host.mjs"
import { number } from "./input.mjs"
import { fromModule, machine } from "./machine.mjs"
import { ownPolicy, policyNumber, press } from "./press.mjs"
import { layouts } from "./world.mjs"

const usage = `Usage: ./rend devices [GAME...] [--on DEVICE,...] [--ticks N] [--host ADDRESS] [--port N] [--json]

Play the same ${(10000).toLocaleString("en")} ticks on every device and say whether each one ends in the same world and draws the same pictures.
Without a game it takes every game that builds here. Without --on it takes what this computer can run.

  --on NAMES      native       machine code for this computer
                  interpreter  the module as an updated phone game runs it
                  windows      machine code for Windows, run on Windows or from WSL
                  android      machine code for Android, run on the phone that adb is connected to
                  chromium, firefox, webkit   with Playwright in .rend/qa
                  chrome, edge the browsers installed on this computer
                  page         any browser that opens the address printed here, such as one on a phone
  --ticks N       length of the course (default 10000)
  --host ADDRESS  with page, an address of this computer that the device can reach
  --port N        with page, a port that stays the same
  --json          print one JSON report

The first difference is named by its tick and, in a typed world, by its field.
`
const EVERY = 10, REPORT = 1000 // ticks between pictures and between digests in the report
const LEG = 4000, AFTER = 30 // the longest run of the game's own policy, and ticks played once a run is over
const HOUR = 3600e3
const exec = promisify(execFile)
const code = "platform/course/course.c", wsl = process.platform === "linux" && /microsoft/i.test(release())
const windowsTools = { chrome: "Google/Chrome/Application/chrome.exe", edge: "Microsoft/Edge/Application/msedge.exe" }

/** Legs of ordinary runs that add up to `ticks`: each policy of the game, then players that press without a plan. */
export async function makeCourse(project, ticks) {
  const world = await machine(project, false, true), legs = [], names = [...project.policies]
  if (names.length) names.push("+stumble-" + names[0])
  names.push("+sweep", "+random")
  for (let left = ticks, i = 0; left; i++) {
    const seed = i + 1, policy = policyNumber(project.policies, names[i % names.length]), own = ownPolicy(policy)
    const profile = own < 0 ? 0 : world.startProfile(own), runs = []
    const limit = Math.min(left, i ? Math.ceil(LEG / 4) : LEG)
    world.reset(seed, profile)
    for (let tick = 0, over = 0; tick < limit && over < AFTER; tick++) {
      if (over || world.outcome() !== "running") over++
      const input = press(policy, seed, tick, project) ?? [world.agent(own), 0, 0], last = runs.at(-1)
      world.tick(...input, false)
      if (last && input.every((value, i) => value === last[i])) last[3]++
      else runs.push([...input, 1])
      left--
    }
    legs.push({ seed, profile, version: project.tape.magic.length, runs })
  }
  return legs
}

/** Everything a device needs besides its own code, in one folder. */
async function prepare(name, ticks, read) {
  const game = read(name), module = await wasm(game), project = await sized(game), packed = await artwork(game)
  const art = packed ? inflateSync(readFileSync(packed).subarray(4)) : Buffer.alloc(0)
  const bytes = encodeCourse(await makeCourse(project, ticks), { every: EVERY, report: REPORT, words: project.words })
  const { width, height, history } = project
  const settings = { WORLD: project.words, SPAN: worldSpan(project), HISTORY: history, WIDTH: width, HEIGHT: height,
    FRAME: project.frameWords ?? width * height, ART: Number(!!art.length), BACKDROP: Number(!!project.backdrop), PACKETS: Number(!!project.presentation) }
  const header = ["#pragma once", ...Object.entries(settings).map(([key, value]) => `#define COURSE_${key} ${value}`), ""].join("\n")
  const key = createHash("sha256").update(header).update(bytes).update(art).update(readFileSync(join(root, code)))
    .update(readFileSync(join(root, "platform/portable/native.c"))).digest("hex").slice(0, 24)
  const dir = join(out(project), "devices", key)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "project.h"), header)
  writeFileSync(join(dir, "course.bin"), bytes)
  writeFileSync(join(dir, "art.bin"), art)
  return { name, project, module, art, bytes, course: decodeCourse(bytes), dir }
}

async function inNode({ project, art, course }, file, options) {
  return play(await fromModule(project, readFileSync(file), { art: art.length ? art : undefined, visual: true, interactive: true }), course, options)
}

/** Runs a program that prints one JSON line, or a world with one word on each line. */
async function program(command, args, { cwd, tick } = {}) {
  const { stdout } = await exec(command, [...args, ...tick ? [String(tick)] : []], { cwd, maxBuffer: 1 << 28 })
    .catch(error => { if (error.stdout?.startsWith("{")) return error; throw error })
  if (tick && !stdout.startsWith("{")) return Uint32Array.from(stdout.trim().split(/\s+/), word => parseInt(word, 16))
  const result = JSON.parse(stdout)
  if (result.error) throw Error(result.error)
  return result
}

const files = ["course.bin", "art.bin"]
const strict = ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror"]

/** Compiles the course against machine code of the game, once for each build of either. */
async function link(job, target, compiler, extra = [], name = "course") {
  const lib = await library(job.project, target), to = join(job.dir, `${target}-${basename(lib)}`)
  if (existsSync(to)) return to
  const stage = mkdtempSync(join(job.dir, ".build-"))
  try {
    const file = ["game.a", "game.dll", "libgame.so"].find(file => existsSync(join(lib, file)))
    execFileSync(compiler[0], [...compiler.slice(1), ...strict, "-DREND_NATIVE", "-I", job.dir, "-I", lib, "-I", join(root, "platform/desktop"), join(root, code),
      join(root, "platform/portable/native.c"), join(lib, file), ...extra, "-o", join(stage, name)], { stdio: ["ignore", 2, 2] })
    if (file !== "game.a") cpSync(join(lib, file), join(stage, file))
    for (const file of files) cpSync(join(job.dir, file), join(stage, file))
    cpSync(stage, to, { recursive: true })
  } finally { rmSync(stage, { recursive: true, force: true }) }
  return to
}

const devices = {
  async native(job, tick) {
    const compiler = process.platform === "darwin" ? ["xcrun", "clang"] : [tools("native")[0]]
    const dir = await link(job, "native", compiler, process.platform === "darwin" ? [] : ["-lpthread", "-ldl", "-lm"])
    return program(join(dir, "course"), ["-", ...files], { cwd: dir, tick })
  },

  async interpreter(job, tick) {
    const runtime = execFileSync("sh", ["-c", `. ./tools/lib/portable.sh; source=$(rend_wamr_source); echo "$source"; rend_wamr_library "$source"`],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] }).trim().split("\n")
    const module = await wasm(job.project, false, true), to = join(job.dir, "interpreter")
    const compiler = process.platform === "darwin" ? ["xcrun", "clang"] : [tools("native")[0]]
    if (!existsSync(to)) execFileSync(compiler[0], [...compiler.slice(1), ...strict, "-DREND_NATIVE", "-DREND_SESSION", "-I", job.dir, "-I", join(root, "platform/desktop"),
      "-I", join(runtime[0], "core/iwasm/include"), join(root, code), join(root, "platform/portable/interpreter.c"), runtime.at(-1),
      ...process.platform === "darwin" ? [] : ["-lpthread", "-ldl", "-lm"], "-o", to], { stdio: ["ignore", 2, 2] })
    return program(to, [module, ...files], { cwd: job.dir, tick })
  },

  async windows(job, tick) {
    const dir = await link(job, "windows-x64", [mingw() + "-clang"], [], "course.exe")
    if (process.platform !== "win32" && !wsl) throw new Skip("it was built, but only Windows can run it")
    // Windows loads a program faster, and more surely, from its own disk.
    const stage = mkdtempSync(join(windowsFolder(), "rend-course-"))
    try {
      cpSync(dir, stage, { recursive: true })
      return await program(join(stage, "course.exe"), ["-", ...files], { cwd: stage, tick })
    } finally { rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  },

  async android(job, tick) {
    const dir = await link(job, "android-arm64", [join(ndkTools(), "aarch64-linux-android28-clang")], ["-Wl,-rpath,$ORIGIN"])
    const adb = async (...args) => (await exec("adb", args, { maxBuffer: 1 << 28 })).stdout
    const connected = await adb("devices").catch(() => { throw new Skip("it was built, but adb is not installed") })
    if (!/\tdevice$/m.test(connected)) throw new Skip("it was built, but adb has no phone. Connect one and allow debugging")
    const to = `/data/local/tmp/rend-course-${basename(job.dir)}`
    try {
      await adb("push", dir + "/.", to)
      return await program("adb", ["shell", `cd ${to} && chmod 755 course && LD_LIBRARY_PATH=. ./course - ${files.join(" ")} ${tick ?? ""}`])
    } finally { await adb("shell", `rm -rf ${to}`).catch(() => {}) }
  },

  chromium: (job, tick, host) => host.playwright("chromium", job),
  firefox: (job, tick, host) => host.playwright("firefox", job),
  webkit: (job, tick, host) => host.playwright("webkit", job),
  chrome: (job, tick, host) => host.installed("chrome", job),
  edge: (job, tick, host) => host.installed("edge", job),
  page: (job, tick, host) => host.anyone(job),
}
class Skip extends Error {}

const windowsPath = path => execFileSync("wslpath", ["-u", path], { encoding: "utf8" }).trim()
function windowsFolder() {
  if (!wsl) return tmpdir()
  // cmd.exe needs a working directory that Windows has too.
  const told = execFileSync("/mnt/c/Windows/System32/cmd.exe", ["/c", "echo %TEMP%"], { cwd: "/mnt/c", encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  if (!/^[A-Za-z]:\\/.test(told)) throw Error("Windows named no folder for temporary files")
  return windowsPath(told)
}

const escape = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`)
const page = (names, chosen) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Same on every device</title>
<link rel="icon" href="data:,">
<style>
  body { margin: 0 auto; max-width: 40em; padding: 24px 16px; background: #050912; color: #ffedcc; font: 17px/1.5 system-ui }
  h1 { font-size: 1.4em; margin: 0 0 .5em }
  p { margin: .4em 0; color: #c9bda6 }
  li { margin: .4em 0 }
</style>
<h1>Does this device play the same game?</h1>
<p>It plays ${escape(names.join(", "))} without a picture and compares every tick. Keep this page open.</p>
<ul id="list" aria-live="polite"></ul>
<script type="module">
import { connect } from "./machine.mjs"
import { decodeCourse, play } from "./course.mjs"
const list = document.getElementById("list")
const get = async path => { const reply = await fetch(path); if (!reply.ok) throw Error(await reply.text()); return reply.arrayBuffer() }
for (const name of ${JSON.stringify(chosen)}) {
  const line = document.createElement("li")
  line.textContent = name + " is loading"
  list.append(line)
  let result
  try {
    const [settings, code, art, course] = await Promise.all(["settings", "game.wasm", "art", "course"].map(part => get(name + "/" + part)))
    const project = JSON.parse(new TextDecoder().decode(settings))
    const { instance: { exports: game } } = await WebAssembly.instantiate(code, {})
    game.__wasm_call_ctors()
    const world = connect(project, null, game, { art: art.byteLength ? new Uint8Array(art) : undefined, visual: true, interactive: true })
    result = await play(world, decodeCourse(new Uint8Array(course)), { pause: async (tick, ticks) => {
      line.textContent = name + " " + Math.round(100 * tick / ticks) + "%"
      await new Promise(done => setTimeout(done))
    } })
  } catch (error) { result = { error: String(error?.message ?? error) } }
  const reply = await fetch(name + "/result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(result) })
  line.textContent = name + ": " + (reply.ok ? await reply.text() : "the computer did not take the answer")
}
document.body.append(Object.assign(document.createElement("p"), { id: "done", textContent: "Done. You can close this page." }))
</script>
</html>
`

function later() {
  const answer = {}
  answer.promise = new Promise((resolve, reject) => Object.assign(answer, { resolve, reject }))
  return answer
}

/** Serves the course to browsers and collects their answers. `judge` tells the page how it did. */
async function serve(jobs, judge, { host = "127.0.0.1", port = 0 } = {}) {
  const waiting = new Map(), token = randomBytes(8).toString("hex"), parts = {
    "machine.mjs": browserMachine(), "course.mjs": readFileSync(join(root, "platform/course/course.mjs")),
  }
  const server = createServer(async (req, res) => {
    const send = (type, body, status = 200) => res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(body)
    const [, pass, name, part] = new URL(req.url, "http://any").pathname.match(/^\/([a-z]+|[0-9a-f]{16}-[a-z]+)\/(?:([^/]+)(?:\/([^/]+))?)?$/) ?? []
    const visitor = pass === "any" ? "page" : pass?.startsWith(token + "-") && pass.slice(token.length + 1)
    if (req.url === "/" && waiting.has("page")) return res.writeHead(302, { Location: "/any/" }).end()
    if (!visitor || !waiting.has(visitor)) return send("text/plain", "Not found.", 404)
    const { chosen, take } = waiting.get(visitor)
    if (!name) return send("text/html; charset=utf-8", page(chosen.map(name => jobs.get(name).project.display), chosen))
    if (!part && parts[name]) return send("text/javascript", parts[name])
    const job = jobs.get(name)
    if (!job || !chosen.includes(name)) return send("text/plain", "Not found.", 404)
    if (part === "settings") {
      const { typed, words, history, width, height, frameWords, backdrop, tape, presentation } = job.project
      return send("application/json", JSON.stringify({ typed, words, history, width, height, frameWords, backdrop, tape, presentation: !!presentation }))
    }
    if (part === "game.wasm") return send("application/wasm", readFileSync(job.module))
    if (part === "art") return send("application/octet-stream", job.art)
    if (part === "course") return send("application/octet-stream", job.bytes)
    if (part !== "result" || req.method !== "POST") return send("text/plain", "Not found.", 404)
    let body = ""
    for await (const chunk of req) if ((body += chunk).length > 1 << 16) return send("text/plain", "Too large.", 413)
    try {
      const result = JSON.parse(body)
      result.agent = String(req.headers["user-agent"]).replace(/[^\x20-\x7e]/g, "").slice(0, 200)
      send("text/plain", judge(name, result))
      take(name, result)
    } catch { send("text/plain", "Refused.", 400) }
  })
  server.listen(port, host)
  await once(server, "listening")
  const address = `http://${host}:${server.address().port}`, browsers = new Map()

  // A browser plays every game in one visit, so the first game that asks opens it and the others wait for their answer.
  function visit(visitor, open, limit) {
    if (!browsers.has(visitor)) {
      const chosen = [...jobs.keys()], answers = new Map(chosen.map(name => [name, later()]))
      for (const { promise } of answers.values()) promise.catch(() => {})
      waiting.set(visitor, { chosen, take: (name, result) => result.error ? answers.get(name).reject(Error(result.error)) : answers.get(name).resolve(result) })
      const fail = error => { for (const { reject } of answers.values()) reject(error) }
      const timer = setTimeout(() => fail(Error(`no answer within ${limit / 1000} s`)), limit)
      let close = () => {}
      Promise.resolve(open(`${address}/${visitor === "page" ? "any" : `${token}-${visitor}`}/`)).then(end => { close = end ?? close }, fail)
      const all = Promise.allSettled([...answers.values()].map(({ promise }) => promise)).then(() => { clearTimeout(timer); waiting.delete(visitor); return close() })
      browsers.set(visitor, { answers, all })
    }
    return browsers.get(visitor)
  }

  return {
    async playwright(kind, { name }) {
      const { resolve } = createRequire(import.meta.url)
      let found
      try { found = resolve("playwright", { paths: [join(root, ".rend/qa"), root] }) } catch { throw new Skip("Playwright is not in .rend/qa") }
      const { default: playwright } = await import(pathToFileURL(found).href)
      if (!existsSync(playwright[kind].executablePath())) throw new Skip(`Playwright has not installed ${kind}`)
      return visit(kind, async url => {
        const browser = await playwright[kind].launch()
        await (await browser.newPage()).goto(url)
        return () => browser.close()
      }, 600e3).answers.get(name).promise
    },
    async installed(kind, { name }) {
      const places = wsl ? ["/mnt/c/Program Files", "/mnt/c/Program Files (x86)"].map(dir => join(dir, windowsTools[kind]))
        : process.platform === "darwin" ? [{ chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", edge: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" }[kind]]
          : (process.env.PATH ?? "").split(":").flatMap(dir => (kind === "chrome" ? ["google-chrome", "google-chrome-stable"] : ["microsoft-edge"]).map(name => join(dir, name)))
      const command = places.find(existsSync)
      if (!command) throw new Skip(`${kind} is not installed`)
      return visit(kind, async url => {
        // A profile of its own keeps this away from the windows of the person at this computer.
        const profile = mkdtempSync(join(windowsFolder(), "rend-browser-"))
        const named = wsl ? execFileSync("wslpath", ["-w", profile], { encoding: "utf8" }).trim() : profile
        const child = spawn(command, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + named, url], { stdio: "ignore", cwd: wsl ? "/mnt/c" : undefined })
        return async () => {
          child.kill()
          // From WSL that ends only the link to the browser. Its processes on Windows all name this profile.
          if (wsl) await exec("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", ["-NoProfile", "-Command",
            `Get-CimInstance Win32_Process -Filter "Name='${basename(command)}'" | Where-Object { $_.CommandLine -like '*${basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { cwd: "/mnt/c" })
          if (child.exitCode === null && child.signalCode === null) await once(child, "exit")
          rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
        }
      }, 600e3).answers.get(name).promise
    },
    async anyone({ name }) {
      return visit("page", url => console.error(`Open ${url.replace(/any\/$/, "")} on the device`), HOUR).answers.get(name).promise
    },
    async close() {
      await Promise.all([...browsers.values()].map(({ all }) => all))
      server.close()
      server.closeAllConnections()
    },
  }
}

const parts = ["world", "picture", "session"]

/** Where a device first left the course, by the last digests that still agreed, or nothing. */
export function compareRuns(expected, found) {
  if (found.ticks !== expected.ticks || found.checkpoints?.length !== expected.checkpoints.length) return { parts: ["length"], after: 0, before: expected.ticks }
  for (let i = 0; i < expected.checkpoints.length; i++) {
    const differs = parts.filter((_, part) => expected.checkpoints[i][part + 1] !== found.checkpoints[i][part + 1])
    if (differs.length) return { parts: differs, after: i ? expected.checkpoints[i - 1][0] : 0, before: expected.checkpoints[i][0] }
  }
}

/** A tick after which a program's world is not Node's, and what differs there. Usually it is the first one. A world that
 *  parts, meets again and parts once more may give the later one. */
async function locate(job, device, { after, before }, host) {
  const both = tick => Promise.all([inNode(job, job.module, { worldAt: tick }), devices[device](job, tick, host)])
  const differs = ([a, b]) => a.findIndex((word, i) => word !== b[i])
  let low = after + 1, high = before
  while (low < high) {
    const middle = low + high >> 1
    if (differs(await both(middle)) >= 0) high = middle
    else low = middle + 1
  }
  const worlds = await both(high), word = differs(worlds)
  if (word < 0) return
  const found = { tick: high, word, here: worlds[0][word], there: worlds[1][word] }
  if (!job.project.typed) return found
  const type = layouts(readFileSync(join(dirname(job.module), "game.h"), "utf8")).get(job.name + "_World"), views = worlds.map(viewOf)
  for (const { path, kind, read } of readFields(type).fields) {
    const [here, there] = views.map(view => plain(read(view), kind))
    if (here !== there) return { tick: high, field: path, here, there }
  }
  return found
}

export async function compareDevices(names, on, { ticks = 10000, host, port, report = () => {}, read = readGame } = {}) {
  const jobs = new Map(), broken = []
  for (const name of names) {
    try { jobs.set(name, await prepare(name, ticks, read)) }
    catch (error) { broken.push({ game: name, error: error.message.trim().split("\n")[0] }) }
  }
  const expected = new Map()
  for (const [name, job] of jobs) expected.set(name, await inNode(job, job.module))
  const judge = (name, result) => result.error ? "it stopped. " + result.error : compareRuns(expected.get(name), result) ? "not the same" : "the same in every tick"
  const server = await serve(jobs, judge, { host, port }), results = []
  try {
    await Promise.all(on.map(async device => {
      for (const [name, job] of jobs) {
        const entry = { game: name, device }
        try {
          const found = await devices[device](job, undefined, server), differs = compareRuns(expected.get(name), found)
          Object.assign(entry, { same: !differs, ...differs && { differs }, digests: found.checkpoints.at(-1).slice(1), tickMs: found.tickMs, slowestMs: found.slowestMs, drawMs: found.drawMs, agent: found.agent })
          if (differs?.parts.includes("world") && ["native", "interpreter", "windows", "android"].includes(device)) entry.first = await locate(job, device, differs, server)
        } catch (error) {
          if (error instanceof Skip) entry.skipped = error.message
          else entry.error = (error.stderr?.trim() || error.message).split("\n").slice(0, 4).join(" ")
        }
        results.push(entry)
        report(entry)
      }
    }))
  } finally { await server.close() }
  return { ticks, games: [...expected].map(([game, { checkpoints, tickMs, drawMs }]) => ({ game, digests: checkpoints.at(-1)?.slice(1), tickMs, drawMs })), broken, results }
}

const line = ({ game, device, same, differs, first, skipped, error, tickMs, drawMs }) => `${game.padEnd(11)} ${device.padEnd(12)} ` + (
  skipped ? "not run, " + skipped : error ? "FAILED, " + error : same ? `the same, ${(tickMs * 1000).toFixed(1)} µs a tick, ${drawMs.toFixed(2)} ms a picture`
    : `DIFFERENT ${differs.parts.join(" and ")} between ticks ${differs.after} and ${differs.before}` + (first ? `. After tick ${first.tick} ${first.field ?? "word " + first.word} is ${first.there} there and ${first.here} in Node` : ""))

async function main(args) {
  const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: {
    on: { type: "string" }, ticks: { type: "string" }, host: { type: "string" }, port: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
  } })
  if (o.help) return console.log(usage.trimEnd())
  process.chdir(root)
  const names = positionals.length ? [...new Set(positionals)].map(name => readGame(name).name) : catalog().map(({ name }) => name)
  const on = o.on?.split(",") ?? ["native", ...wsl || process.platform === "win32" ? ["windows"] : [], "chromium", "firefox", "webkit"]
  for (const device of on) if (!Object.hasOwn(devices, device)) throw Error(`--on takes ${Object.keys(devices).join(", ")}`)
  const own = Object.values(networkInterfaces()).flat().filter(({ family }) => family === "IPv4").map(({ address }) => address)
  if (o.host && !own.includes(o.host)) throw Error(`${o.host} is no address of this computer. It has ${own.join(" and ")}`)
  const found = await compareDevices(names, on, { ticks: number(o.ticks ?? "10000", "ticks", REPORT, 1e6), host: o.host,
    port: number(o.port ?? "0", "port", 0, 65535), report: entry => o.json || console.log(line(entry)) })
  const bad = found.results.filter(({ same, skipped }) => !same && !skipped), played = found.results.filter(({ same }) => same)
  if (o.json) console.log(JSON.stringify(found, null, 2))
  else {
    for (const { game, error } of found.broken) console.log(`${game.padEnd(11)} not played, ${error}`)
    console.log(`${played.length} of ${found.results.length} agree with Node after ${found.ticks} ticks.`)
  }
  if (bad.length || !played.length) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error("rend: " + error.message); process.exit(1) })
}
