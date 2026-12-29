// Runs `./rend share`. Serves the players of some games to the browsers that can reach one address of this computer, such as a
// phone on the same network, and keeps every run they play. A page always has the latest rules that built.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { isIP } from "node:net"
import { networkInterfaces } from "node:os"
import { basename, dirname, join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { chooseGames, gameArgument, readGame } from "../export/project.mjs"
import { root, serveFile, headless, web } from "./build.mjs"
import { catalog } from "./catalog.mjs"
import { number } from "./input.mjs"
import { tapeText } from "./tape.mjs"
import { folder, keep, visitName } from "./runs.mjs"

const PLACES = ["top-left", "top", "bottom-left", "bottom-right"] // of the flag. Games have their pause and sound buttons in the other corner
const usage = `Usage: ./rend share [GAME...] [--host ADDRESS] [--port N] [--flag PLACE]

Let people play in a browser and keep every run as a recording. Without a name it offers every game that builds here.
Open the page again after an edit to play the new rules. Ctrl-C stops. Read what happened with ./rend runs GAME.

  --host ADDRESS  an address of this computer that a phone can reach (default 127.0.0.1, this computer only)
  --port N        port (default 8460)
  --flag PLACE    where the button ⚑ is, if it covers something: ${PLACES.join(", ")} (default ${PLACES[0]})

Anyone who can reach the address can play and add recordings, so choose one on a network you trust.
`
const NOTES = 2 << 20 // room for marks, notes and other fields alongside the recording
const POLICY = ["default-src 'none'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'", "style-src 'unsafe-inline'", "img-src data: blob:",
  "connect-src 'self' blob:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join("; ")

const escape = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`)
const addresses = () => Object.values(networkInterfaces()).flat().filter(({ family, internal }) => family === "IPv4" && !internal).map(({ address }) => address)

const list = games => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Play</title>
<link rel="icon" href="data:,">
<style>
  body { margin: 0 auto; max-width: 40em; padding: 24px 16px; background: #050912; color: #ffedcc; font: 17px/1.5 system-ui }
  h1 { font-size: 1.5em; margin: 0 }
  p { margin: .3em 0; color: #c9bda6 }
  a { display: block; margin: 12px 0; padding: 14px 16px; border: 1px solid #ffedcc33; border-radius: .6em; color: inherit; text-decoration: none }
  a:active { background: #ffedcc1f }
  b { font-size: 1.1em }
</style>
<h1>Play anything</h1>
<p>Your runs are kept as recordings. Recording stops before you type in a game field. Tap ⚑ in a game if a moment is fun, dull, unfair or confusing.</p>
${games.map(({ name, display, description }) => `<a href="/${name}/"><b>${escape(display)}</b><p>${escape(description)}</p></a>`).join("\n")}
</html>
`

/** Builds the page of one game and names the rules it plays, in the build that can also say how a run went. */
async function pageOf(project) {
  const rules = async () => basename(dirname(await headless(project)))
  const before = await rules(), html = readFileSync(await web(project, { playtest: true }), "utf8")
  if (before !== await rules()) throw Error(`${project.name} changed during the build. Open the page again`)
  return { project, rules: before, html }
}

/** A secret of this checkout, so that a page which stays open can still send its runs after the server started again. */
function secret() {
  const file = join(dirname(folder({ name: "any" })), "secret")
  mkdirSync(dirname(file), { recursive: true })
  try { writeFileSync(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 }) } catch (error) { if (error.code !== "EEXIST") throw error }
  return readFileSync(file, "utf8")
}

/**
 * Starts the server. `read` finds a game by its name. Tests may supply their own list of games, their builder and the
 * folder of a game's runs.
 */
export async function share(names, { host = "127.0.0.1", port = 0, read = readGame, build = name => pageOf(read(name)), to = folder, key = secret(), flag = PLACES[0], report = console.log } = {}) {
  if (!PLACES.includes(flag)) throw Error(`--flag needs a place from ${PLACES.join(", ")}`)
  // A page may only send runs of the visit it was opened for. Otherwise anyone could replace another person's run.
  const passFor = (name, visit) => createHmac("sha256", key).update(`${name} ${visit}`).digest("hex")
  const fits = (name, { visit, pass }) => typeof pass === "string" && pass.length === 64 && timingSafeEqual(Buffer.from(passFor(name, visit)), Buffer.from(pass.replace(/[^0-9a-f]/g, "0")))
  const pages = new Map(), broken = new Map() // the last page of each game that built, and why the others did not
  async function refresh(name) {
    try {
      pages.set(name, await build(name))
      broken.delete(name)
    } catch (error) {
      if (broken.get(name) !== error.message) report(`${name} ${pages.has(name) ? "keeps its last page" : "is not offered"}. ${error.message.trim().split("\n").slice(0, 3).join(" ")}`)
      broken.set(name, error.message)
    }
    return pages.get(name)
  }

  let url
  async function route(req, res) {
    const send = (type, body, status = 200) => res.writeHead(status, { "Content-Type": type }).end(body)
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Content-Security-Policy", POLICY)
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    // Another Host means that somebody's name points here.
    if (url !== "http://" + req.headers.host || (req.headers.origin ?? url) !== url) return send("text/plain", "Origin refused.", 403)
    if (!URL.canParse(req.url, url)) return send("text/plain", "Not found.", 404)
    const { pathname } = new URL(req.url, url)
    if (pathname === "/" && req.method === "GET") {
      return send("text/html; charset=utf-8", list(names.filter(name => pages.has(name)).map(name => pages.get(name).project)))
    }
    const [, name, rest] = pathname.match(/^\/([a-z][a-z0-9_]*)\/(run|files\/.*)?$/) ?? []
    if (!names.includes(name)) return send("text/plain", "Not found.", 404)
    if (rest?.startsWith("files/")) {
      if (req.method === "GET" && serveFile(pages.get(name)?.project, rest, res)) return
      return send("text/plain", "Not found.", 404)
    }
    if (!rest) {
      if (req.method !== "GET") return send("text/plain", "Not allowed.", 405)
      const page = await refresh(name)
      if (!page) return send("text/plain", `${name} could not be built. The terminal says why.`, 503)
      if (page.project.pictures) res.setHeader("Content-Security-Policy", POLICY + "; worker-src blob:")
      const visit = visitName(new Date(), randomBytes(4).toString("hex"))
      const data = JSON.stringify({ game: name, rules: page.rules, visit, pass: passFor(name, visit), flag })
      return send("text/html; charset=utf-8", `${page.html}<script type="application/json" id="playtest">${data}</script>\n`)
    }
    if (req.method !== "POST") return send("text/plain", "Not allowed.", 405)
    if (req.headers["content-type"] !== "application/json" || req.headers.origin !== url) return send("text/plain", "Refused.", 403)
    const project = pages.get(name)?.project ?? read(name)
    const limit = tapeText(project) + NOTES
    let body = "", note
    req.setEncoding("utf8")
    try {
      // Drain a long upload without keeping it or resetting the connection on the next request.
      for await (const chunk of req) if (body.length <= limit) body += chunk
      if (body.length > limit) return send("text/plain", "Too large.", 413)
    } catch { return } // the browser hung up and sends the run again
    try {
      const sent = JSON.parse(body)
      if (!sent || !fits(name, sent)) throw Error("The page was opened for another visit")
      note = keep(project, sent, to(project))
    } catch (error) {
      report(`${name} refused a run. ${error.message.replace(/[^\x20-\x7e]/g, " ").slice(0, 200)}`)
      return send("text/plain", "Refused.", 400)
    }
    if (note && (note.error || note.left !== note.over || note.marks.length)) {
      report(`${name} ${note.visit} run ${note.run}, ${(note.inputs / 60).toFixed(1)} s${note.error ? ", the game stopped" : note.over ? ", over" : ", left"}` +
        (note.marks.length ? `, ${note.marks.map(({ says }) => says).join(", ")}` : ""))
    }
    send("text/plain", "")
  }

  const server = createServer((req, res) => route(req, res).catch(error => {
    report(error.stack)
    if (res.headersSent) return res.destroy()
    res.writeHead(500, { "Content-Type": "text/plain" }).end("The server failed.")
  }))
  server.listen(port, host)
  await once(server, "listening")
  url = new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}:${server.address().port}`).origin // as a browser writes it
  // One after another, so that the first page anyone opens does not wait for all of them.
  const ready = (async () => { for (const name of names) if (server.listening) await refresh(name) })()
  return { url, ready, offered: () => [...pages.keys()], async close() {
    server.close()
    server.closeAllConnections()
    await ready
  } }
}

async function main(args) {
  const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: {
    host: { type: "string" }, port: { type: "string" }, flag: { type: "string" }, help: { type: "boolean", short: "h" },
  } })
  if (o.help) return console.log(usage.trimEnd())
  const asked = positionals.map(gameArgument)
  process.chdir(root)
  const games = asked.length ? chooseGames(asked) : new Map(catalog().map(({ name }) => [name, name]))
  const { host = "127.0.0.1", flag } = o, own = addresses()
  if (!isIP(host) || /^[0:.]+$/.test(host)) throw Error(`--host needs one address of this computer, such as ${own.join(" or ") || "127.0.0.1"}`)
  const server = await share([...games.keys()], { read: name => readGame(games.get(name)), host, flag, port: number(o.port ?? "8460", "port", 0, 65535) }).catch(error => {
    if (error.code === "EADDRINUSE") throw Error("Something else uses this port. Choose another with --port")
    if (error.code === "EADDRNOTAVAIL") throw Error(`${host} is no address of this computer. It has ${own.join(" and ") || "only 127.0.0.1"}`)
    throw error
  })
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit())
  console.log(server.url)
  if (host === "127.0.0.1" && own.length) console.log(`Only this computer can open it. For a phone add --host ${own.join(" or --host ")}`)
  await server.ready
  const offered = server.offered()
  if (!offered.length) throw Error("No game could be built")
  console.log(`Ready: ${offered.join(", ")}. Runs go to ${relative(root, dirname(folder({ name: offered[0] })))}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error("rend: " + error.message); process.exit(1) })
}
