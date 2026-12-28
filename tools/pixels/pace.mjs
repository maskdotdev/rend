// Runs `./rend pace`. A device plays a game by itself at the full resolution of its screen and reports how evenly the
// pictures came and where the time went. Nothing is averaged away: every late picture counts.
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { loadavg, networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs, promisify } from "node:util"
import { gameArgument, readGame } from "../export/project.mjs"
import { installedBrowser, playwrightBrowser, Skip } from "../lib/browsers.mjs"
import { native, root, web } from "./build.mjs"
import { quadCamera } from "./camera.mjs"
import { number } from "./input.mjs"
import { difference } from "./pictures.mjs"
import { machine, usedWords } from "./machine.mjs"
import { explain as painting, survey } from "./paint.mjs"

const usage = `Usage: ./rend pace GAME [--replay FILE] [--on BROWSER,...] [--seconds N] [--host ADDRESS] [--port N] [--json]

Let a device play GAME by itself at the full resolution of its screen and say how many pictures came late.

  --replay FILE   play this recording instead of the game's own bot, so that every device and every version draws the same run

  --on NAMES      chromium, firefox, webkit   with Playwright in .rend/qa, which usually draws without a graphics card
                  chrome, edge  the browsers installed on this computer, with its graphics card (default chrome)
                  mac           the Mac player over the whole screen, for a game with the quads renderer
                  page          any browser that opens the address printed here, such as one on a phone. Ctrl-C stops
  --seconds N     how long to measure, after 3 seconds of warming up (default 20)
  --host ADDRESS  with page, an address of this computer that the device can reach
  --port N        with page, a port that stays the same
  --json          print one JSON report

A browser without a window has no display to keep up with, so its lateness says little and its milliseconds more.
`
const browsers = ["chromium", "firefox", "webkit", "chrome", "edge"]
const hooks = "tools/pixels/pace.h"
const LIMIT = 8 << 20, PICTURE = 128 << 20

/** What the rows of platform/web/pace.mjs say. Each holds the time since the picture before, the milliseconds of ticks,
 *  drawing and showing, and how many quads there were. */
export function summarize({ rows, card = [] }) {
  const at = (list, part) => list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(part * list.length))] : null
  const column = i => rows.map(row => row[i]), gaps = column(0), all = gaps.reduce((a, b) => a + b, 0)
  // The display's own rhythm is what most pictures keep.
  const beat = at(gaps, 0.5), work = rows.map(([, ...parts]) => parts.slice(0, 3).reduce((a, b) => a + b, 0))
  const of = list => ({ mean: list.reduce((a, b) => a + b, 0) / list.length, p99: at(list, 0.99), most: at(list, 1) })
  const missed = every => gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / every) - 1), 0)
  // A browser or a phone can change its mind in the middle, and then no single number is true. A late picture is no other rhythm.
  const paces = [24, 30, 48, 60, 72, 80, 90, 100, 120, 144, 165, 240], long = new Map()
  let run = [], pace
  const close = () => { if (run.length >= 12) long.set(pace, (long.get(pace) ?? 0) + run.reduce((a, b) => a + b, 0) / 1000); run = [] }
  for (const gap of gaps) {
    const next = paces.reduce((best, hz) => Math.abs(gap - 1000 / hz) < Math.abs(gap - 1000 / best) ? hz : best)
    if (next !== pace) { close(); pace = next }
    run.push(gap)
  }
  close()
  const rhythms = [...long].map(([hz, seconds]) => ({ hz, seconds })).sort((a, b) => b.hz - a.hz)
  return { pictures: rows.length, seconds: all / 1000, rate: rows.length * 1000 / all, display: 1000 / beat, rhythms, late: missed(beat), lateAt60: missed(1000 / 60),
    longest: at(gaps, 1), work: of(work), tick: of(column(1)), draw: of(column(2)), show: of(column(3)), card: card.length ? of(card) : null, waiting: rows[0]?.length > 5 ? of(column(5)) : null,
    quads: { least: Math.min(...column(4)), most: Math.max(...column(4)) } }
}

const ms = ({ mean, p99 }) => `${mean.toFixed(2)} ms (99% under ${p99.toFixed(2)})`
export const explain = ({ on, size, gpu, hidden, agent, quick, ...s }) => [
  `${on}: ${s.rate.toFixed(1)} pictures a second at ${size.join(" x ")} on a display of about ${s.display.toFixed(0)} Hz, ${s.quads.least === s.quads.most ? s.quads.most.toLocaleString("en")
    : s.quads.least.toLocaleString("en") + " to " + s.quads.most.toLocaleString("en")} quads`,
  ...(s.rhythms.length > 1 ? [`  It changed its rhythm: ${s.rhythms.map(({ hz, seconds }) => `${hz} pictures a second for ${seconds.toFixed(1)} s`).join(", ")}`] : []),
  ...(quick ? ["  A worker listened to the display, because this browser holds a page at 60"] : []),
  `  ${s.late} of ${s.pictures} late for this display, ${s.lateAt60} for 60 Hz, longest wait ${s.longest.toFixed(1)} ms`,
  `  work ${ms(s.work)}: ticks ${ms(s.tick)}, list ${ms(s.draw)}, showing ${ms(s.show)}`,
  ...(s.card ? [`  graphics card ${ms(s.card)}`] : []), ...(s.waiting ? [`  waiting for the display ${ms(s.waiting)}, memory ${(s.footprint / 2 ** 20).toFixed(1)} MiB, most ${(s.peak / 2 ** 20).toFixed(1)}`] : []), `  ${gpu}`, ...(agent ? [`  ${agent}`] : []),
  ...(hidden ? ["  It was in the background for a while, so do not trust this."] : [])].join("\n")

/** Serves the page of one game and gives every answer to `take`, whose text the page shows. `see` gets the list and the
 *  pixels of one picture in the same way. */
export async function serve(project, take, see, { host = "127.0.0.1", port = 0, seconds = 20, tape = null } = {}) {
  const html = readFileSync(await web(project, { demo: !tape, tape, pace: true })), start = tape ? `/?seconds=${seconds}` : `/?seed=1&demo&seconds=${seconds}`
  const server = createServer(async (req, res) => {
    const send = (type, body, status = 200) => res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(body)
    const { pathname, searchParams } = new URL(req.url, "http://any")
    try {
      if (pathname === "/" && !searchParams.has("seconds")) return res.writeHead(302, { Location: start }).end()
      if (pathname === "/") return send("text/html; charset=utf-8", html)
      if (pathname === "/picture" && req.method === "POST") {
        const parts = []
        let size = 0
        for await (const chunk of req) if (parts.push(chunk) && (size += chunk.length) > PICTURE) return send("text/plain", "Too large.", 413)
        const bytes = new Uint8Array(Buffer.concat(parts)).buffer, [width, height, words] = new Uint32Array(bytes, 0, 3)
        const list = new Uint32Array(bytes, 12, words)
        if (!width || !height || 12 + 4 * words + 4 * width * height !== size || usedWords(list) !== words) throw Error("bad picture")
        return send("text/plain", await see({ width, height, list, pixels: new Uint8Array(bytes, 12 + 4 * words) }))
      }
      if (pathname !== "/result" || req.method !== "POST") return send("text/plain", "Not found.", 404)
      let body = ""
      for await (const chunk of req) if ((body += chunk).length > LIMIT) return send("text/plain", "Too large.", 413)
      const { rows, card, size, gpu, hidden, pictured, quick, ...rest } = JSON.parse(body), plain = text => String(text).replace(/[^\x20-\x7e]/g, "").slice(0, 200)
      const numbers = list => Array.isArray(list) && list.every(Number.isFinite)
      if (!Array.isArray(rows) || !rows.length || !rows.every(row => numbers(row) && row.length === 5) || !numbers(card) || !numbers(size)) throw Error("bad answer")
      send("text/plain", take({ rows, card, size, gpu: plain(gpu), hidden: !!hidden, pictured: !!pictured, quick: !!quick, screen: rest.screen, ratio: rest.ratio, agent: plain(req.headers["user-agent"]) }))
    } catch { if (!res.headersSent) send("text/plain", "Refused.", 400) }
  })
  server.listen(port, host)
  await once(server, "listening")
  return { url: `http://${host}:${server.address().port}/`, close() { server.close(); server.closeAllConnections() } }
}

/** Compares what a device showed with the same list drawn by the CPU at the same size. */
export async function compare(project, { width, height, list, pixels }) {
  const expected = await (await quadCamera(project))(list, width, height)
  return { ...difference(expected, pixels, width), size: [width, height] }
}

/** Opens the Mac player with a stopwatch and returns what a page would have sent. */
async function mac(project, seconds) {
  if (!project.presentation?.quads || !project.demo) throw Error("The Mac player measures games that draw quads and play by themselves")
  const app = await native(project, { qa: true, qaHeader: hooks }), dir = mkdtempSync(join(tmpdir(), "rend-pace-")), file = join(dir, "rows.json")
  try {
    // The system reads these settings only when it opens an app itself. Without them the memory looks larger than it is.
    const { stdout } = await promisify(execFile)("plutil", ["-extract", "LSEnvironment", "json", "-o", "-", join(app, "Contents/Info.plist")])
    await promisify(execFile)(join(app, "Contents/MacOS", project.title), ["--demo", "--seed", "1"],
      { env: { ...process.env, ...JSON.parse(stdout), REND_PACE: file, REND_SECONDS: String(seconds) }, timeout: seconds * 1000 + 30e3, killSignal: "SIGKILL" })
    return JSON.parse(readFileSync(file, "utf8"))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

async function main(args) {
  const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: {
    replay: { type: "string" }, on: { type: "string", default: "chrome" }, seconds: { type: "string", default: "20" }, host: { type: "string" }, port: { type: "string", default: "0" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
  } })
  if (o.help) return console.log(usage.trimEnd())
  if (positionals.length !== 1) throw Error("Name one game")
  const game = gameArgument(positionals[0]), tape = o.replay === undefined ? null : readFileSync(o.replay)
  process.chdir(root)
  const project = readGame(game), on = o.on.split(","), port = number(o.port, "port", 0, 65535)
  let seconds = number(o.seconds, "seconds", 1, 600)
  if (tape) {
    if (on.includes("mac")) throw Error("The Mac player measures the game's own bot. Leave out --replay or name a browser")
    // The page warms up for 3 seconds, and the last one belongs to nobody.
    const { length } = (await machine(project)).codec.openTape(tape), room = Math.floor(length / 60) - 4
    if (room < 1) throw Error(`${o.replay} is ${(length / 60).toFixed(1)} seconds long, and measuring takes at least 5`)
    if (seconds > room) console.error(`The recording is short, so this measures ${seconds = room} seconds.`)
  } else if (!project.demo) throw Error(`${project.title} has no bot that plays it. Pass a recording with --replay`)
  for (const name of on) if (!["page", "mac"].includes(name) && !browsers.includes(name)) throw Error(`--on takes ${[...browsers, "mac", "page"].join(", ")}`)
  const own = Object.values(networkInterfaces()).flat().filter(({ family }) => family === "IPv4").map(({ address }) => address)
  if (o.host && !own.includes(o.host)) throw Error(`${o.host} is no address of this computer. It has ${own.join(" and ")}`)
  const folder = join(root, ".rend/pace", project.name), results = [], paint = await survey(project, tape)
  if (paint && !o.json) console.log(painting(paint))
  mkdirSync(folder, { recursive: true })
  let answered
  const take = (on, found) => {
    const { rows, card, ...about } = found, result = { on, ...about, load: loadavg(), ...summarize(found), ...(paint && { paint }) }
    writeFileSync(join(folder, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}.json`), JSON.stringify({ ...result, rows, card }) + "\n")
    results.push(result)
    if (!o.json) console.log(explain(result))
    return result
  }
  if (on.includes("mac")) take("mac", await mac(project, seconds))
  if (on.every(name => name === "mac")) { if (o.json) console.log(JSON.stringify(results, null, 2)); return }
  const server = await serve(project, found => {
    const result = take(answered?.on ?? "page", found)
    if (!found.pictured) answered?.resolve()
    return `${result.rate.toFixed(1)} pictures a second at ${result.size.join(" x ")}. ${result.lateAt60} of ${result.pictures} came late for 60 Hz.`
  }, async found => {
    try {
      const { mean, worst, off, square, same, size } = await compare(project, found)
      Object.assign(results.at(-1), { picture: { mean, worst, off, square, same } })
      if (!same) process.exitCode = 1
      const said = `The picture of ${size.join(" x ")} is ${same ? "the same as the CPU's within the limits" : "NOT the same as the CPU's"}: ` +
        `${mean.toFixed(3)} of 255 apart on average, ${(off * 100).toFixed(3)}% of the pixels by more than 8, the worst square of 8 x 8 by ${square.toFixed(1)}.`
      if (!o.json) console.log("  " + said)
      return said + " You can close this page."
    } catch (error) {
      const said = `Nothing here draws the same list to compare it. ${error.message}.`
      if (!o.json) console.log("  " + said)
      return said + " You can close this page."
    } finally { answered?.resolve() }
  }, { host: o.host, port, seconds, tape })
  // One after another, because two browsers at once would measure each other.
  for (const name of on.filter(name => browsers.includes(name))) {
    let close
    try {
      const open = ["chrome", "edge"].includes(name) ? installedBrowser(name, ["--window-size=1920,1080", "--hide-scrollbars"])
        : await playwrightBrowser(name, { context: { viewport: { width: 1920, height: 1080 } } })
      await new Promise((resolve, reject) => {
        answered = { on: name, resolve }
        setTimeout(() => reject(Error(`${name} gave no answer`)), seconds * 1000 + 60e3).unref()
        open(server.url).then(found => { close = found }, reject)
      })
    } catch (error) {
      if (!(error instanceof Skip)) process.exitCode = 1
      console.error(`${name}: ${error.message.split("\n")[0]}`)
    } finally { answered = undefined; await close?.() }
  }
  if (on.includes("page")) return console.error(`Open ${server.url} on the device. Answers go to ${folder}`)
  server.close()
  if (o.json) console.log(JSON.stringify(results, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error("rend: " + error.message); process.exit(1) })
}
