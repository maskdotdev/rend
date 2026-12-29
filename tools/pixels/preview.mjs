// Runs `./rend dev GAME`. Builds a game for a window, a browser or both, watches its source and
// hands each good revision to the running players. The players decide whether their session can continue.
// Browsers get revisions over loopback, the Mac app gets them from a private folder.
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomInt } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { inflateSync } from "node:zlib"
import { tapeText } from "./tape.mjs"
import { sources, watchSources } from "./sources.mjs"
import { diagnosis } from "../export/resolver.mjs"
import { refusal } from "../../platform/web/pixel-preview.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const hook = join(root, "platform/web/pixel-preview.mjs")
const usage = `Usage: ./rend dev GAME [options]

Play a game while you edit it. Rules and art reload in place and the session continues.
A build that fails, or cannot continue the session, leaves the running game alone. Ctrl-C stops.

  --target NAME   web, macos or both (both on Apple silicon, otherwise web)
  --seed N        start from this seed (default: random). The player's save is never used
  --port N        port on 127.0.0.1 (default: any free port)
  --no-open       print the address without opening a browser
  --paused        start at tick zero for ./rend live GAME step, verify or branch
  --json          print the address and every revision as a line of JSON
  --server        start this game's development server, when supplied
  --duo           request both seats from the game's server. Implies --server
  -h, --help      show this help
`

const POLICY = ["default-src 'none'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'", "img-src data: blob:", "connect-src 'self' blob:", "base-uri 'none'", "form-action 'none'",
  "frame-ancestors 'none'"].join("; ")

function artwork(file) {
  const packed = readFileSync(file)
  if (packed.length < 5) throw Error("The artwork is truncated.")
  const bytes = inflateSync(packed.subarray(4))
  if (bytes.length !== packed.readUInt32LE(0) || bytes.length % 4) throw Error("The artwork has the wrong size.")
  return bytes
}

function link(archive, file) {
  const linker = ["-force_load", archive, "-dead_strip", "-exported_symbol", "_rend_*", "-exported_symbol", "_game_*"]
  execFileSync("xcrun", ["clang", "-dynamiclib", "-arch", "arm64", "-mmacosx-version-min=15.0",
    ...linker.flatMap(option => ["-Xlinker", option]), "-o", file], { stdio: ["ignore", 2, 2] })
}

function print(target, revision, error) {
  console.log(`${target.padEnd(6)} ${revision} ${error ? "kept the running game. " + error : "running"}`)
}

// `failure` says where the source is broken, and `revision` is then the one that still runs. A player that refuses
// a revision only has a reason.
const printJson = (target, revision, error, failure) =>
  console.log(JSON.stringify({ target, revision, ok: !error, ...(failure ?? (error && { error })) }))

// Tests may supply their own project reader, sources and builders.
export async function preview(name, { target = "both", seed = randomInt(2 ** 32), port = 0, open = true,
  tools, report = print, ended = () => {}, paused = false, control = false } = {}) {
  tools ??= { ...await import("./build.mjs"), ...await import("../export/project.mjs") }
  if (!["web", "macos", "native", "both"].includes(target)) throw Error("--target is web, macos or both.")
  const web = target === "web" || target === "both", native = target !== "web"
  if (native && (process.platform !== "darwin" || process.arch !== "arm64")) {
    throw Error("The native preview needs a Mac with Apple silicon. Use --target web.")
  }

  // Watch the same folders that the compiler reads. Update this set even if the new code
  // fails to compile, so fixing a newly added dependency also triggers a build.
  const watcher = watchSources(rebuild, tools.sources ?? sources)

  async function build() {
    let project = (tools.readGame ?? tools.readProject)(name)
    watcher.follow(project)
    const wasm = web || control ? readFileSync(await tools.wasm(project)) : Buffer.alloc(0)
    const archive = native ? join(await tools.library(project), "game.a") : null
    // A typed world has a size and a layout that only its build knows.
    if (project.typed) project = await tools.sized(project, archive ? dirname(archive) : undefined)
    const art = project.art || project.presentation ? artwork(await tools.artwork(project)) : Buffer.alloc(0)
    // A page can follow the rules, the shaders and the pictures. Its sounds are part of the player.
    if (project.sounds) {
      const sounds = createHash("sha256")
      for (const file of [project.sounds.table, ...Object.values(project.sounds.recordings)]) sounds.update(readFileSync(join(root, file)))
      project.sounds.revision = sounds.digest("hex").slice(0, 12)
    }
    if (project.music) {
      const music = createHash("sha256")
      for (const { file } of project.music.tracks) music.update(readFileSync(join(root, file)))
      project.music.revision = music.digest("hex").slice(0, 12)
    }
    if (project.messages?.adapter) {
      project.messages.revision = createHash("sha256").update(readFileSync(join(root, project.messages.adapter))).digest("hex").slice(0, 12)
    }
    if (project.pictures) project.picturePaths = await tools.picturePaths(project)
    const hash = createHash("sha256")
    for (const part of [JSON.stringify(project), wasm, archive ? readFileSync(archive) : "", art]) {
      hash.update(createHash("sha256").update(part).digest())
    }
    return { project, wasm, archive, art, revision: hash.digest("hex").slice(0, 12) }
  }

  let current, page, app, stopping, server, url, home, poll, running, operator

  // The page is packed only when a browser asks for it. While the source is broken, a refresh
  // gets the last page that worked.
  async function document() {
    const { project, revision } = current
    if (page?.revision === revision) return page.html
    try {
      const html = readFileSync(await tools.web(project, { preview: true }), "utf8")
      const data = JSON.stringify({ project, revision }).replaceAll("<", "\\u003c")
      page = { revision, html: `${html}<script type="application/json" id="preview">${data}</script>\n` }
    } catch (error) {
      if (!page) throw error
      report("web", page.revision, error.message)
    }
    return page.html
  }

  async function route(req, res) {
    const send = (type, body, status = 200) => res.writeHead(status, { "Content-Type": type }).end(body)
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Content-Security-Policy", current.project.pictures ? POLICY + "; worker-src blob:" : POLICY)
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    // A foreign Host means another site's name points at this port.
    if (url !== "http://" + req.headers.host || (req.headers.origin ?? url) !== url) {
      return send("text/plain", "Origin refused.", 403)
    }
    const { pathname, searchParams } = new URL(req.url, url)
    if (operator && req.method === "POST" && pathname === "/answer") {
      if (req.headers["content-type"] !== "application/json" || req.headers.origin !== url) return send("text/plain", "Refused.", 403)
      const limit = current.project.width * current.project.height * 6 + tapeText(current.project) + (1 << 20)
      let body = ""
      for await (const chunk of req) if ((body += chunk).length > limit) return send("text/plain", "Too large.", 413)
      return send("text/plain", "", operator.accept(searchParams.get("tab"), JSON.parse(body)) ? 200 : 409)
    }
    if (req.method === "POST" && pathname === "/receipt") {
      if (req.headers["content-type"] !== "application/json") return send("text/plain", "Expected JSON.", 415)
      let body = ""
      for await (const chunk of req) if ((body += chunk).length > 4096) return send("text/plain", "Too large.", 413)
      const { revision, error } = JSON.parse(body)
      // Printed to a terminal, so drop anything that could control it.
      report("web", String(revision).replace(/[^a-f0-9]/g, ""), error && String(error).replace(/[^\x20-\x7e]/g, " "))
      return send("text/plain", "")
    }
    if (req.method !== "GET") return send("text/plain", "Not allowed.", 405)
    if (pathname === "/") {
      // A seeded player is disposable. Never serve one that could open a real profile.
      const requested = searchParams.get("seed")
      if (!/^\d+$/.test(requested ?? "") || Number(requested) > 0xffffffff) {
        return res.writeHead(302, { Location: "/?seed=" + seed + (paused ? "&paused=1" : "") }).end()
      }
      return send("text/html; charset=utf-8", await document())
    }
    if (pathname === "/pixel-preview.mjs") return send("text/javascript", readFileSync(hook))
    const { project, revision, wasm, art } = current
    if (pathname.startsWith("/files/") && tools.serveFile(project, pathname.slice(1), res)) return
    if (pathname === "/preview") {
      const command = operator?.command(searchParams.get("tab"))
      return send("application/json", JSON.stringify({ project, revision, command }))
    }
    if (pathname === `/${revision}.wasm`) return send("application/wasm", wasm)
    if (pathname === `/${revision}.art`) return send("application/octet-stream", art)
    send("text/plain", "Not found.", 404)
  }

  // Everything lands under its own name first. The rename of `next` is what the app acts on.
  let launched, answer // the app's last revision and why it refused it, if it did
  function deliver({ project, revision, archive, art }) {
    const reason = refusal(launched, project)
    if (reason) return report("native", revision, reason.replace(/Refresh the page/, "Restart"))
    link(archive, join(home, revision + ".dylib"))
    writeFileSync(join(home, revision + ".art"), art)
    writeFileSync(join(home, "next.tmp"), revision)
    renameSync(join(home, "next.tmp"), join(home, "next"))
    // An undo can lead back to the revision the app already runs. It will not answer for that twice.
    if (answer[0] === revision) report("native", ...answer)
  }

  function receive() {
    let text
    try { text = readFileSync(join(home, "receipt"), "utf8") } catch { return }
    const [revision, error] = text.split("\n")
    if (revision === answer[0]) return
    answer = [revision, error]
    for (const kind of [".dylib", ".art"]) rmSync(join(home, revision + kind), { force: true })
    report("native", revision, error)
  }

  function close() {
    return stopping ??= (async () => {
      watcher.close()
      clearInterval(poll)
      operator?.close()
      if (app && app.exitCode === null && app.signalCode === null) {
        const exited = once(app, "exit")
        app.kill()
        const timer = setTimeout(() => app.kill("SIGKILL"), 3000)
        await exited
        clearTimeout(timer)
      }
      if (server) {
        server.close()
        server.closeAllConnections()
      }
      if (home) rmSync(home, { recursive: true, force: true })
      if (running) ended()
    })()
  }

  // One build at a time. An edit during a build starts another, and hides the failure of the first.
  let building = false, edited = false
  async function rebuild() {
    edited = true
    if (building || !running || operator?.pinned()) return
    building = true
    while (edited && !stopping) {
      await sleep(50) // an editor may write several files
      if (stopping) break
      edited = false
      try {
        const next = await build()
        if (next.revision === current.revision || stopping || edited) continue
        // Preserve the original recording while exploring a branch. A save
        // during an active command is picked up when the last client returns.
        if (operator?.pinned()) { edited = true; break }
        if (native && app) deliver(next)
        current = next
      } catch (error) {
        await sleep(50)
        if (edited || stopping) continue
        const { report: { feature, target, ...failure }, text } = diagnosis("dev", name, error.message)
        report("build", current.revision, text, failure)
      }
    }
    building = false
  }

  try {
    current = await build()
    if (web) {
      server = createServer((req, res) => route(req, res).catch(error => {
        if (res.headersSent) return res.destroy()
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end(error.message)
      }))
      server.listen(port, "127.0.0.1")
      await once(server, "listening")
      url = "http://127.0.0.1:" + server.address().port
      await document()
    }
    if (native) {
      launched = current.project
      const { revision } = current
      answer = [revision, ""]
      const folder = join(await tools.native(launched, { preview: true }), "Contents/MacOS")
      const parent = join(root, ".rend/pixels")
      mkdirSync(parent, { recursive: true })
      home = mkdtempSync(join(parent, "preview-")) // readable by this user only
      poll = setInterval(receive, 200)
      app = spawn(join(folder, readdirSync(folder)[0]), ["--seed", String(seed)],
        { env: { ...process.env, REND_PREVIEW: home, REND_REVISION: revision, REND_PAUSED: paused ? "1" : "0" }, stdio: ["ignore", 2, 2] })
      app.once("error", error => { report("native", revision, error.message); app = null })
      app.once("exit", (code, signal) => {
        if (stopping) return
        console.log(`native closed${code || signal ? ` (${signal ?? code})` : ""}`)
        app = null
        if (!web) close()
      })
    }
    if (control) operator = (await import("./live.mjs")).controls({
      name: current.project.name, home, web, current: () => current, nativeOpen: () => !!app,
      idle() { if (edited && !stopping) rebuild() },
    })
  } catch (error) {
    await close()
    throw error
  }
  running = true
  if (edited) rebuild()
  const address = url && `${url}/?seed=${seed}${paused ? "&paused=1" : ""}`
  if (address && open) {
    spawn(process.platform === "darwin" ? "open" : "xdg-open", [address], { stdio: "ignore" }).on("error", () => {})
  }
  return { url: address, seed, home, pid: app?.pid, close, recordedReplies: current.project.recordedReplies,
    revision: () => current.revision }
}

async function main(args) {
  if (args.includes("--server") || args.includes("--duo")) {
    return (await import("./server.mjs")).dispatch("start", args)
  }
  const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: {
    target: { type: "string" }, seed: { type: "string" }, port: { type: "string" },
    "no-open": { type: "boolean" }, paused: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
  } })
  if (o.help) return console.log(usage.trimEnd())
  if (positionals.length !== 1) throw Error("Name one game or its folder. See ./rend dev GAME --help.")
  const number = (name, max) => {
    if (o[name] === undefined) return undefined
    if (!/^\d+$/.test(o[name]) || Number(o[name]) > max) throw Error(`--${name} needs a whole number up to ${max}.`)
    return Number(o[name])
  }
  const { gameArgument } = await import("../export/project.mjs"), game = gameArgument(positionals[0])
  process.chdir(root)
  const target = o.target ?? (process.platform === "darwin" && process.arch === "arm64" ? "both" : "web")
  const session = await preview(game, { target, seed: number("seed", 2 ** 32 - 1),
    port: number("port", 65535), open: !o["no-open"], control: true, paused: o.paused, report: o.json ? printJson : print, ended: () => process.exit() })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, session.close)
  if (o.json) {
    return console.log(JSON.stringify({ target: "dev", revision: session.revision(), ok: true, game: positionals[0],
      seed: session.seed, pid: process.pid, url: session.url || undefined }))
  }
  if (session.recordedReplies) {
    console.log("Offline practice uses recorded replies. Start with --server for a live world.")
  }
  console.log(`${positionals[0]} ${session.revision()} seed ${session.seed} pid ${process.pid}${session.url ? "\n" + session.url : ""}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    const { report, text } = diagnosis("dev", process.argv[2], error.message)
    if (process.argv.includes("--json")) console.log(JSON.stringify(report))
    console.error("dev: " + text)
    process.exitCode = 1
  })
}
