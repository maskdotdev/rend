// Runs `./rend devices`. Plays one fixed course of a game on many devices and compares what became of it: the world after
// every tick, the state of the session after every tick and every tenth picture. Nothing here is close enough. A device
// agrees when every bit does.
//
// The course is made in Node, by the game's own policies and by the simple players of press.mjs. After that no device
// decides anything, so a bot may use floating point and a clock may run as it likes.
import { execFile, execFileSync, spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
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
import { choose, simulatorID } from "../preview/devices.mjs"
import { artwork, browserMachine, library, out, root, sized, wasm } from "./build.mjs"
import { catalog } from "./catalog.mjs"
import { appId, appLink, packAndroid, packIphone } from "./course-apps.mjs"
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
                  android-app  the same in a small app. With --host the phone gets it over the network, without a cable
                  ios-simulator, ios   the same in a small app for the booted simulator or the connected iPhone
                  chromium, firefox, webkit   with Playwright in .rend/qa
                  chrome, edge the browsers installed on this computer
                  page         any browser that opens the address printed here, such as one on a phone
  --ticks N       length of the course (default 10000)
  --host ADDRESS  with page or android-app, an address of this computer that the device can reach
  --port N        with page or android-app, a port that stays the same
  --json          print one JSON report

The first difference is named by its tick and, in a typed world, by its field.
`
const EVERY = 10, REPORT = 1000 // ticks between pictures and between digests in the report
const LEG = 4000, AFTER = 30 // the longest run of the game's own policy, and ticks played once a run is over
const PATIENCE = 600e3, HOUR = 3600e3 // ms for machine code or a browser, and for the interpreter or a person with a phone
const exec = promisify(execFile)
const code = "platform/course/course.c", portable = "platform/portable"
const read = file => readFileSync(join(root, file))
// Everything a program of the course is compiled from, besides the game, the compiler and the interpreter's library.
const sources = [code, ...["native.c", "interpreter.c", "session.h"].map(file => `${portable}/${file}`), "platform/desktop/stage.h", "platform/desktop/files.h", "tools/pixels/devices.mjs",
  "platform/course/app.h", ...["main.m", "Info.plist"].map(file => "platform/course/ios/" + file),
  ...["AndroidManifest.xml", "CourseActivity.java", "course.c"].map(file => "platform/course/android/" + file), "tools/pixels/course-apps.mjs"]
const wsl = process.platform === "linux" && /microsoft/i.test(release())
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

/** A folder that `write` fills once. It appears whole or not at all, also when two commands make it at the same time. */
function whole(dir, write) {
  if (existsSync(dir)) return dir
  mkdirSync(dirname(dir), { recursive: true })
  const stage = mkdtempSync(join(dirname(dir), ".build-"))
  try {
    write(stage)
    try { renameSync(stage, dir) } catch (error) { if (!existsSync(dir)) throw error }
  } finally { rmSync(stage, { recursive: true, force: true }) }
  return dir
}

/** Everything a device needs besides its own code, in one folder. */
async function prepare(name, ticks, readProject) {
  const game = readProject(name), module = await wasm(game), project = await sized(game), packed = await artwork(game)
  const art = packed ? inflateSync(readFileSync(packed).subarray(4)) : Buffer.alloc(0)
  const bytes = encodeCourse(await makeCourse(project, ticks), { every: EVERY, report: REPORT, words: project.words })
  const { width, height, history } = project
  const settings = { WORLD: project.words, SPAN: worldSpan(project), HISTORY: history, WIDTH: width, HEIGHT: height,
    FRAME: project.frameWords ?? width * height, ART: Number(!!art.length), BACKDROP: Number(!!project.backdrop), PACKETS: Number(!!project.presentation) }
  const header = ["#pragma once", ...Object.entries(settings).map(([key, value]) => `#define COURSE_${key} ${value}`), ""].join("\n")
  const key = createHash("sha256").update(header).update(bytes).update(art).update(sources.map(read).join("\0")).digest("hex").slice(0, 24)
  const dir = whole(join(out(project), "devices", key), stage => {
    for (const [file, data] of [["project.h", header], ["course.bin", bytes], ["art.bin", art]]) writeFileSync(join(stage, file), data)
  })
  return { name, project, module, art, bytes, course: decodeCourse(bytes), dir }
}

async function inNode({ project, art, course }, file, options) {
  return play(await fromModule(project, readFileSync(file), { art: art.length ? art : undefined, visual: true, interactive: true }), course, options)
}

/** Runs a program that prints one JSON line, or a world with one word on each line. What starts an app may add lines. */
async function program(command, args, { cwd, tick, limit = PATIENCE } = {}) {
  const own = (text = "") => text.split(/\r?\n/).filter(line => /^(\{.*|[0-9a-f]{8})$/.test(line)).join("\n")
  const stdout = await exec(command, [...args, ...tick ? [String(tick)] : []], { cwd, maxBuffer: 1 << 28, timeout: limit, killSignal: "SIGKILL" })
    .then(({ stdout }) => own(stdout), error => {
      if (error.killed) throw Error(`no answer within ${limit / 1000} s`)
      if (own(error.stdout).startsWith("{")) return own(error.stdout)
      throw error
    })
  if (!stdout) throw Error("the program ended without a word")
  if (tick && !stdout.startsWith("{")) return Uint32Array.from(stdout.trim().split(/\s+/), word => parseInt(word, 16))
  const result = JSON.parse(stdout)
  if (result.error) throw Error(result.error)
  return result
}

const files = ["course.bin", "art.bin"]
const strict = ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror"]

/** A program and what it reads, in a folder for this compiler and the files in `inputs`. */
function compile(job, name, compiler, inputs, args, copies = []) {
  const version = execFileSync(compiler[0], [...compiler.slice(1), "--version"], { encoding: "utf8" })
  const key = createHash("sha256").update(JSON.stringify([compiler, version, args]))
  for (const file of inputs) key.update(readFileSync(file))
  return whole(join(job.dir, `${name}-${key.digest("hex").slice(0, 16)}`), stage => {
    execFileSync(compiler[0], [...compiler.slice(1), ...strict, "-DREND_NATIVE", "-I", job.dir, "-I", join(root, "platform/desktop"), join(root, code),
      ...args, "-o", join(stage, "course.exe")], { stdio: ["ignore", 2, 2] })
    for (const file of [...files.map(file => join(job.dir, file)), ...copies]) cpSync(file, join(stage, basename(file)))
  })
}

/** Compiles the course against machine code of the game. */
async function link(job, target, compiler, extra = []) {
  const lib = await library(job.project, target), file = ["game.a", "game.dll", "libgame.so"].map(file => join(lib, file)).find(existsSync)
  return compile(job, target, compiler, [file], ["-I", lib, join(root, portable, "native.c"), file, ...extra], file.endsWith(".a") ? [] : [file])
}

/** An app knows the last digests, so it can say how it went without a computer. */
const appFlags = job => ["-DREND_COURSE_APP", "-DCOURSE_LAST=" + JSON.stringify(JSON.stringify(job.expected.checkpoints.at(-1)))]

async function iphoneApp(job, simulator, signing) {
  const dir = await link(job, simulator ? "ios-simulator-arm64" : "ios-arm64", ["xcrun", "--sdk", simulator ? "iphonesimulator" : "iphoneos", "clang"], [...appFlags(job),
    "-target", "arm64-apple-ios17.0" + (simulator ? "-simulator" : ""), "-fobjc-arc", join(root, "platform/course/ios/main.m"), "-framework", "UIKit"])
  const key = signing ? "-" + createHash("sha256").update(signing.identity).update(readFileSync(signing.profile)).digest("hex").slice(0, 16) : ""
  return whole(`${dir}${key}.app`, app => packIphone(app, dir, { name: job.name, title: job.project.display, simulator, signing }))
}

async function androidApp(job) {
  const dir = await link(job, "android-arm64", androidCompiler(), [...appFlags(job), "-shared", "-fPIC", "-Wl,-soname,libcourse.so", join(root, "platform/course/android/course.c")])
  return join(whole(dir + "-app", stage => packAndroid(stage, dir, { name: job.name, title: job.project.display })), "course.apk")
}

const androidCompiler = () => [join(ndkTools(), "aarch64-linux-android28-clang")]
const adb = async (...args) => (await exec("adb", args, { maxBuffer: 1 << 28 })).stdout
async function needPhone() {
  const connected = await adb("devices").catch(() => { throw new Skip("it was built, but adb is not installed") })
  if (!/\tdevice$/m.test(connected)) throw new Skip("it was built, but adb has no phone. Connect one and allow debugging")
}

const compilerHere = () => process.platform === "darwin" ? ["xcrun", "clang"] : [tools("native")[0]]
const systemLibraries = process.platform === "darwin" ? [] : ["-lpthread", "-ldl", "-lm"]

const programs = {
  async native(job, tick) {
    const dir = await link(job, "native", compilerHere(), systemLibraries)
    return program(join(dir, "course.exe"), ["-", ...files], { cwd: dir, tick })
  },

  async interpreter(job, tick) {
    const runtime = execFileSync("sh", ["-c", `. ./tools/lib/portable.sh; source=$(rend_wamr_source); echo "$source"; rend_wamr_library "$source"`],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] }).trim().split("\n")
    const module = await wasm(job.project, false, true), dir = compile(job, "interpreter", compilerHere(), [runtime.at(-1)], ["-DREND_SESSION",
      "-I", join(runtime[0], "core/iwasm/include"), join(root, portable, "interpreter.c"), runtime.at(-1), ...systemLibraries])
    return program(join(dir, "course.exe"), [module, ...files], { cwd: dir, tick, limit: HOUR })
  },

  async windows(job, tick) {
    const dir = await link(job, "windows-x64", [mingw() + "-clang"])
    if (process.platform !== "win32" && !wsl) throw new Skip("it was built, but only Windows can run it")
    // Windows loads a program faster, and more surely, from its own disk.
    const stage = mkdtempSync(join(windowsFolder(), "rend-course-"))
    try {
      cpSync(dir, stage, { recursive: true })
      return await program(join(stage, "course.exe"), ["-", ...files], { cwd: stage, tick })
    } finally { rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  },

  async android(job, tick) {
    const dir = await link(job, "android-arm64", androidCompiler(), ["-Wl,-rpath,$ORIGIN"])
    await needPhone()
    const to = `/data/local/tmp/rend-course-${basename(job.dir)}`
    try {
      await adb("push", dir + "/.", to)
      return await program("adb", ["shell", `cd ${to} && chmod 755 course.exe && LD_LIBRARY_PATH=. ./course.exe - ${files.join(" ")}`], { tick })
    } finally { await adb("shell", `rm -rf ${to}`).catch(() => {}) }
  },

  async "ios-simulator"(job, tick) {
    if (process.platform !== "darwin") throw new Skip("only a Mac can build it")
    const app = await iphoneApp(job, true), id = appId(job.name, true)
    const phone = await simulatorID().catch(error => { throw new Skip("it was built, but not started. " + error.message) })
    const sim = (...args) => exec("xcrun", ["simctl", ...args])
    await sim("install", phone, app)
    try { return await program("xcrun", ["simctl", "launch", "--console-pty", "--terminate-running-process", phone, id, "print"], { tick }) }
    finally { await sim("uninstall", phone, id).catch(() => {}) }
  },

  async ios(job, tick) {
    if (process.platform !== "darwin") throw new Skip("only a Mac can build it")
    const unsigned = await iphoneApp(job, false), stage = mkdtempSync(join(tmpdir(), "rend-iphones-"))
    const control = (...args) => exec("xcrun", ["devicectl", ...args])
    let phones
    try {
      await control("list", "devices", "--json-output", join(stage, "list"))
      phones = JSON.parse(readFileSync(join(stage, "list"))).result.devices.filter(({ hardwareProperties: { reality, platform }, connectionProperties: { tunnelState, pairingState } }) =>
        reality === "physical" && platform === "iOS" && pairingState === "paired" && tunnelState !== "unavailable").map(({ hardwareProperties: { udid } }) => udid)
    } catch { throw new Skip("it was built, but Xcode cannot list iPhones") } finally { rmSync(stage, { recursive: true, force: true }) }
    if (!phones.length) throw new Skip("it was built, but no iPhone is connected")
    const { REND_IOS_IDENTITY: identity, REND_IOS_PROFILE: profile, REND_IOS_UDID: wanted } = process.env
    if (!identity || !profile) throw new Skip(`it was built, but not signed. Name your signing identity in REND_IOS_IDENTITY and a provisioning profile for org.rend.course.* in REND_IOS_PROFILE, or sign ${unsigned} yourself`)
    const phone = choose(phones, "REND_IOS_UDID", wanted, "iPhone"), app = await iphoneApp(job, false, { identity, profile }), id = appId(job.name, true)
    await control("device", "install", "app", "--device", phone, app)
    try { return await program("xcrun", ["devicectl", "device", "process", "launch", "--console", "--terminate-existing", "--device", phone, id, "print"], { tick }) }
    finally { await control("device", "uninstall", "app", "--device", phone, id).catch(() => {}) }
  },
}

const devices = {
  ...programs,
  chromium: (job, tick, host) => host.playwright("chromium", job),
  firefox: (job, tick, host) => host.playwright("firefox", job),
  webkit: (job, tick, host) => host.playwright("webkit", job),
  chrome: (job, tick, host) => host.installed("chrome", job),
  edge: (job, tick, host) => host.installed("edge", job),
  page: (job, tick, host) => host.anyone(job),
  "android-app": async (job, tick, host) => host.app(job, await androidApp(job)),
}
class Skip extends Error {}

function windowsFolder() {
  if (!wsl) return tmpdir()
  // cmd.exe needs a working directory that Windows has too.
  const told = execFileSync("/mnt/c/Windows/System32/cmd.exe", ["/c", "echo %TEMP%"], { cwd: "/mnt/c", encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  if (!/^[A-Za-z]:\\/.test(told)) throw Error("Windows named no folder for temporary files")
  return execFileSync("wslpath", ["-u", told], { encoding: "utf8" }).trim()
}

const escape = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`)
const page = (names, chosen, visit) => `<!doctype html>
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
  const reply = await fetch(name + "/result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...result, visit: "${visit}" }) })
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

/** Where a phone without a cable gets the app. `address` is of the page itself. */
const appPage = ({ name, project }, address) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Same on this phone</title>
<link rel="icon" href="data:,">
<style>
  body { margin: 0 auto; max-width: 40em; padding: 24px 16px; background: #050912; color: #ffedcc; font: 17px/1.5 system-ui }
  h1 { font-size: 1.4em; margin: 0 0 .5em }
  li { margin: .8em 0 }
  a { color: #8fd0ff }
</style>
<h1>Does this phone play the same ${escape(project.display)}?</h1>
<ol>
  <li><a href="${name}/course.apk" download>Get the app</a> and install it. Android asks whether you trust this source.</li>
  <li><a href="${appLink(name)}:${address}">Play the course</a>. The app sends the result to the computer.</li>
</ol>
</html>
`

/** Serves the course to browsers and collects their answers. `judge` tells the page how it did. */
async function serve(jobs, judge, { host: chosenHost, port = 0 } = {}) {
  const host = chosenHost ?? "127.0.0.1"
  const waiting = new Map(), token = randomBytes(8).toString("hex"), parts = {
    "machine.mjs": browserMachine(), "course.mjs": readFileSync(join(root, "platform/course/course.mjs")),
  }
  const send = (res, type, body, status = 200) => res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(body)
  async function route(req, res, send) {
    const [, pass, name, part] = new URL(req.url, "http://any").pathname.match(/^\/([a-z]+|[0-9a-f]{16}-[\w-]+)\/(?:([^/]+)(?:\/([^/]+))?)?$/) ?? []
    const visitor = pass === "any" ? "page" : pass?.startsWith(token + "-") && pass.slice(token.length + 1)
    const front = waiting.has("page") ? "any" : [...waiting].find(([, { app }]) => app)?.[1].path
    if (req.url === "/" && front) return res.writeHead(302, { Location: `/${front}/` }).end()
    if (!visitor || !waiting.has(visitor)) return send("text/plain", "Not found.", 404)
    const { chosen, take, app, path } = waiting.get(visitor)
    if (!name && app) return send("text/html; charset=utf-8", appPage(jobs.get(chosen[0]), `${address}/${path}/`))
    if (!name) return send("text/html; charset=utf-8", page(chosen.map(name => jobs.get(name).project.display), chosen, randomBytes(4).toString("hex")))
    if (!part && parts[name]) return send("text/javascript", parts[name])
    const job = jobs.get(name)
    if (!job || !chosen.includes(name)) return send("text/plain", "Not found.", 404)
    if (part === "settings") {
      const { typed, words, history, width, height, frameWords, backdrop, tape, presentation } = job.project
      return send("application/json", JSON.stringify({ typed, words, history, width, height, frameWords, backdrop, tape, presentation: !!presentation }))
    }
    if (part === "game.wasm") return send("application/wasm", readFileSync(job.module))
    if (part === "course.apk" && app) return send("application/vnd.android.package-archive", readFileSync(app))
    if (part === "art") return send("application/octet-stream", job.art)
    if (part === "course") return send("application/octet-stream", job.bytes)
    if (part !== "result" || req.method !== "POST") return send("text/plain", "Not found.", 404)
    let body = ""
    for await (const chunk of req) if ((body += chunk).length > 1 << 16) return send("text/plain", "Too large.", 413)
    const { visit, ...result } = JSON.parse(body)
    result.agent = String(req.headers["user-agent"]).replace(/[^\x20-\x7e]/g, "").slice(0, 200)
    const verdict = judge(name, result) // throws for an answer of another shape
    take(name, result, String(visit))
    send("text/plain", verdict)
  }
  // A phone may lose its connection in the middle of an answer. That must not end the other devices.
  const server = createServer((req, res) => route(req, res, (...reply) => send(res, ...reply)).catch(() => { if (res.headersSent) res.destroy(); else send(res, "text/plain", "Refused.", 400) }))
  server.listen(port, host)
  await once(server, "listening")
  const address = `http://${host}:${server.address().port}`, browsers = new Map()

  // A browser plays every game in one visit, so the first game that asks opens it and the others wait for their answer.
  function visit(visitor, open, limit, { chosen = [...jobs.keys()], app } = {}) {
    if (!browsers.has(visitor)) {
      const path = visitor === "page" ? "any" : `${token}-${visitor}`, answers = new Map(chosen.map(name => [name, later()])), heard = new Map(), visits = new Map()
      for (const { promise } of answers.values()) promise.catch(() => {})
      // Several phones may open the page. All of their answers count, and the first that has played every game ends it.
      waiting.set(visitor, { chosen, app, path, take(name, result, visit) {
        heard.set(name, [...heard.get(name) ?? [], result])
        visits.set(visit, new Set([...visits.get(visit) ?? [], name]))
        if (visitor !== "page") answers.get(name).resolve(heard.get(name))
        else if (visits.get(visit).size === chosen.length) for (const name of chosen) answers.get(name).resolve(heard.get(name))
      } })
      const fail = error => { for (const [name, { resolve, reject }] of answers) if (heard.has(name)) resolve(heard.get(name)); else reject(error) }
      const timer = setTimeout(() => fail(Error(`no answer within ${limit / 1000} s`)), limit)
      const opened = open(`${address}/${path}/`).catch(error => { fail(error); return async () => {} })
      const all = Promise.allSettled([...answers.values()].map(({ promise }) => promise)).then(async () => {
        clearTimeout(timer)
        waiting.delete(visitor)
        // What the browser said stands, even if it will not go away.
        await (await opened)().catch(error => console.error(`${visitor} did not close. ${error.message.split("\n")[0]}`))
      })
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
        const browser = await playwright[kind].launch(), close = () => browser.close()
        try { await (await browser.newPage()).goto(url) } catch (error) { await close(); throw error }
        return close
      }, PATIENCE).answers.get(name).promise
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
      }, PATIENCE).answers.get(name).promise
    },
    async anyone({ name }) {
      return visit("page", async url => { console.error(`Open ${url.replace(/any\/$/, "")} on the device`); return async () => {} }, HOUR).answers.get(name).promise
    },
    /** Starts the app through adb. When the computer has a --host, a phone gets the app from there. */
    async app({ name }, apk) {
      const visitor = "android-app-" + name, id = appId(name)
      if (chosenHost) return visit(visitor, async url => { console.error(`Open ${waiting.has("page") ? url : address + "/"} on the phone to play ${name}`); return async () => {} }, HOUR, { chosen: [name], app: apk }).answers.get(name).promise
      await needPhone()
      return visit(visitor, async url => {
        await adb("install", "-r", apk)
        // The phone reaches this computer through adb, at a port that is free on the phone.
        const there = "tcp:" + (await adb("reverse", "tcp:0", "tcp:" + server.address().port)).trim()
        const close = async () => { await adb("reverse", "--remove", there); await adb("uninstall", id) }
        const link = `${appLink(name)}:` + url.replace(/:\d+\//, there.slice(3) + "/")
        const said = await adb("shell", "am", "start", "-S", "-W", "-a", "android.intent.action.VIEW", "-d", link, "-n", id + "/org.rend.course.CourseActivity")
        if (/^Error/m.test(said)) { await close(); throw Error(said.match(/^Error.*/m)[0]) }
        return close
      }, PATIENCE, { chosen: [name] }).answers.get(name).promise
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
  if (!Array.isArray(found.checkpoints) || !found.checkpoints.every(row => Array.isArray(row) && row.length === 1 + parts.length)) throw Error("the device sent no digests")
  if (found.ticks !== expected.ticks || found.checkpoints?.length !== expected.checkpoints.length) return { parts: ["length"], after: 0, before: expected.ticks }
  for (let i = 0; i < expected.checkpoints.length; i++) {
    const differs = parts.filter((_, part) => expected.checkpoints[i][part + 1] !== found.checkpoints[i][part + 1])
    if (differs.length) return { parts: differs, after: i ? expected.checkpoints[i - 1][0] : 0, before: expected.checkpoints[i][0] }
  }
}

/** A tick after which a program's world is not Node's, and what differs there. Usually it is the first one. A world that
 *  parts, meets again and parts once more may give the later one. */
async function locate(job, device, { after, before }) {
  const both = tick => Promise.all([inNode(job, job.module, { worldAt: tick }), programs[device](job, tick)])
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
  for (const [name, job] of jobs) expected.set(name, job.expected = await inNode(job, job.module))
  const judge = (name, result) => result.error ? "it stopped. " + result.error : compareRuns(expected.get(name), result) ? "not the same" : "the same in every tick"
  const server = await serve(jobs, judge, { host, port }), results = []
  try {
    await Promise.all(on.map(async device => {
      for (const [name, job] of jobs) {
        const entries = []
        try {
          for (const found of [await devices[device](job, undefined, server)].flat()) {
            const entry = { game: name, device, agent: found.agent }
            entries.push(entry)
            if (found.error) { entry.error = found.error; continue }
            const differs = compareRuns(expected.get(name), found)
            Object.assign(entry, { same: !differs, ...differs && { differs }, digests: found.checkpoints.at(-1).slice(1), tickMs: found.tickMs, slowestMs: found.slowestMs, drawMs: found.drawMs })
            if (differs?.parts.includes("world") && Object.hasOwn(programs, device)) entry.first = await locate(job, device, differs)
          }
        } catch (error) {
          const why = error instanceof Skip ? { skipped: error.message } : { error: (error.stderr?.trim() || error.message).split("\n").slice(0, 4).join(" ") }
          if (entries.length) Object.assign(entries.at(-1), why)
          else entries.push({ game: name, device, ...why })
        }
        for (const entry of entries) {
          results.push(entry)
          report(entry)
        }
      }
    }))
  } finally { await server.close() }
  return { ticks, games: [...expected].map(([game, { checkpoints, tickMs, drawMs }]) => ({ game, digests: checkpoints.at(-1)?.slice(1), tickMs, drawMs })), broken, results }
}

const line = ({ game, device, same, differs, first, skipped, error, tickMs, drawMs, agent }) => `${game.padEnd(11)} ${device.padEnd(13)} ` + (
  skipped ? "not run, " + skipped : error ? "FAILED, " + error : same ? `the same, ${(tickMs * 1000).toFixed(1)} µs a tick, ${drawMs.toFixed(2)} ms a picture`
    : `DIFFERENT ${differs.parts.join(" and ")} between ticks ${differs.after} and ${differs.before}` + (first ? `. After tick ${first.tick} ${first.field ?? "word " + first.word} is ${first.there} there and ${first.here} in Node` : "")) + (["page", "android-app"].includes(device) && agent ? `, ${agent}` : "")

/** Whether every device that ran agrees. Without a name the command takes what builds here, and a game may need artwork
 *  that is elsewhere. A game that was asked for by name has to play. */
export const passed = ({ results, broken }, named) => results.some(({ same }) => same) && results.every(({ same, skipped }) => same || skipped) && !(named && broken.length)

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
  if (!passed(found, positionals.length > 0)) process.exitCode = 1
  if (o.json) console.log(JSON.stringify(found, null, 2))
  else {
    for (const { game, error } of found.broken) console.log(`${game.padEnd(11)} not played, ${error}`)
    const left = found.results.filter(({ skipped }) => skipped).length + found.broken.length
    console.log(`${played.length} of ${played.length + bad.length} agree with Node after ${found.ticks} ticks.${left ? ` ${left} not played.` : ""}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error("rend: " + error.message); process.exit(1) })
}
