// node benchmarks/opening/compare.mjs NAME=PAGE.html... [options]
//   --rounds 12                 fresh browser processes per page and row
//   --browsers chromium,webkit  also chromium-4x (CPU slowdown) and swiftshader (with 4x)
//   --from file,http,8          a local file, gzip over loopback, or gzip at so many Mbit/s
//   --delay 0                   milliseconds between the attached input and the press
//   --reload                    measure a second visit in the same process too
//   --memory                    sample the renderer of Chromium instead of the clock
//   --idle 50                   wait up to 20 s before a launch until this much of the processor rests
//   --raw FILE.jsonl            keep every sample
//
// Compares pages by page.mjs and by pixi.mjs with one stopwatch. All pages of
// a round follow each other and every second round goes backwards. Failures
// count as misses and stay in the raw file. "GPU" means a passed fence. The
// moment a display shows the picture needs other evidence.
import { execFileSync } from "node:child_process"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { cpus, loadavg } from "node:os"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { checkSample, installMeter, play } from "../../tests/pixels/mip-meter.mjs"
import { serve } from "./serve.mjs"

const pages = {}, options = { rounds: "12", browsers: "chromium,webkit", from: "file,http", delay: "0", idle: "50", raw: "" }
const flags = { reload: false, memory: false }
for (let i = 2; i < process.argv.length; i++) {
  const word = process.argv[i], name = word.replace(/^--/, "")
  if (!word.startsWith("--")) {
    const at = word.indexOf("=")
    if (at < 1) throw Error("Give each page a name, like base=PAGE.html")
    pages[word.slice(0, at)] = resolve(word.slice(at + 1))
  } else if (name in flags) flags[name] = true
  else if (name in options) options[name] = process.argv[++i]
  else throw Error("Unknown option " + word)
}
const names = Object.keys(pages), rounds = Number(options.rounds), delay = Number(options.delay)
if (!names.length || !(rounds > 0) || !(delay >= 0)) throw Error("Nothing to compare")
const html = Object.fromEntries(names.map(name => [name, readFileSync(pages[name])]))
const metrics = ["contextStart", "titleGpu", "attached", "inputLate", "requestToSprite", "requestToPair", "requestToDetail",
  "navigationToSprite", "navigationToPair", "navigationToDetail", "painted"]
const { chromium, webkit } = await loadPlaywright()
if (options.raw) writeFileSync(options.raw, "")

const busy = () => cpus().reduce(([idle, all], { times }) => [idle + times.idle, all + Object.values(times).reduce((a, b) => a + b)], [0, 0])
const wait = ms => new Promise(done => setTimeout(done, ms))

/** Waits for a quiet moment and says how much of the processor rested just before a launch. */
async function rest() {
  const end = performance.now() + 20000
  for (;;) {
    const before = busy()
    await wait(150)
    const after = busy(), idle = (after[0] - before[0]) / (after[1] - before[1])
    if (idle * 100 >= Number(options.idle) || performance.now() > end) return idle
  }
}
const middle = list => { const s = [...list].sort((a, b) => a - b), n = s.length >> 1; return s.length % 2 ? s[n] : (s[n - 1] + s[n]) / 2 }

function launch(kind) {
  if (kind === "webkit") return webkit.launch()
  const metal = process.platform === "darwin" ? ["--use-angle=metal"] : []
  return chromium.launch({ args: kind === "swiftshader" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--enable-gpu", ...metal] })
}

/** Plays from the start of the navigation to the refined pair, or fails. */
async function visit(page, go) {
  await go()
  await page.waitForFunction(() => window.meter?.attached !== undefined || (window.failure && !failure.hidden), undefined, { timeout: 20000 })
  if (!await page.evaluate(() => failure.hidden)) throw Error(await page.locator("#failure").textContent())
  // A client of another engine brings its own stopwatch and says when it ends.
  const own = await page.evaluate(() => !!meter.client)
  const times = own ? await page.evaluate(() => meter.client) : await page.evaluate(play, { progressive: true, completion: true, production: true })
  if (!own) checkSample(times, "adaptive", true, true,
    await page.evaluate(() => [!!window.rendTest, game.getContext("webgl2").getContextAttributes().preserveDrawingBuffer]))
  times.painted = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime)
  return times
}

/** The clients of pixi.mjs measure themselves. The meter for Walk would misread their draws. */
const foreign = name => html[name].includes('data-client="')

async function open(browser, kind, name) {
  const page = await browser.newPage({ viewport: { width: 800, height: 400 } })
  if (kind === "chromium-4x" || kind === "swiftshader") {
    await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 4 })
  }
  if (foreign(name)) await page.addInitScript(delay => { window.meter = {}; window.pressDelay = delay }, delay)
  else await page.addInitScript(installMeter, { completion: true, delay, production: true })
  return page
}

const line = (label, cells) => console.log(label.padEnd(20), ...cells.map(cell => String(cell).padStart(15)))
const stated = rows => rows.length ? middle(rows).toFixed(1) + " / " + Math.max(...rows).toFixed(1) : "-"

async function time(kind, from) {
  const line8 = Number(from) || 0, server = from === "file" ? undefined : await serve(html, line8)
  const samples = []
  try {
    for (let round = 0; round < rounds; round++) for (const name of round % 2 ? [...names].reverse() : names) {
      const idle = await rest()
      const browser = await launch(kind)
      try {
        const page = await open(browser, kind, name), url = (server ? server.url(name) : pathToFileURL(pages[name]).href) + "?seed=2"
        for (const pass of flags.reload ? ["fresh", "reload"] : ["fresh"]) {
          const row = { browser: kind, from, delay, name, round, pass, idle, load: loadavg()[0] }
          try {
            Object.assign(row, await visit(page, () => pass === "fresh" ? page.goto(url, { waitUntil: "commit" }) : page.reload({ waitUntil: "commit" })))
          } catch (error) { row.failed = error.message.split("\n")[0] }
          samples.push(row)
          if (options.raw) appendFileSync(options.raw, JSON.stringify(row) + "\n")
          if (row.failed) { console.log("FAILED", kind, from, name, pass, row.failed); break }
        }
      } finally { await browser.close() }
    }
  } finally { await server?.close() }
  for (const pass of new Set(samples.map(row => row.pass))) {
    const of = name => samples.filter(row => row.name === name && row.pass === pass)
    console.log(`\n${kind}, ${from === "file" || from === "http" ? from : from + " Mbit/s"}, ${pass}, input after ${delay} ms, ${rounds} launches each, ` +
      `CPU idle before each: median ${(middle(samples.map(row => row.idle)) * 100).toFixed(0)}%, least ${(Math.min(...samples.map(row => row.idle)) * 100).toFixed(0)}%. Median / worst in ms`)
    line("", names)
    for (const metric of metrics) line(metric, names.map(name => stated(of(name).map(row => row[metric]).filter(n => n !== undefined))))
    for (const metric of ["requestToPair", "navigationToPair"]) line(metric + " < 50", names.map(name => of(name).filter(row => row[metric] < 50).length + " of " + of(name).length))
    // Each launch against the first page's launch of the same round.
    for (const metric of ["attached", "requestToPair", "navigationToPair", "navigationToDetail"]) line("change " + metric.replace("navigationTo", "nav ").replace("requestTo", "req "), names.map((name, i) => {
      const first = of(names[0]), pairs = of(name).flatMap(row => {
        const other = first.find(one => one.round === row.round)
        return i && row[metric] !== undefined && other?.[metric] !== undefined ? [row[metric] - other[metric]] : []
      })
      return pairs.length ? `${middle(pairs) > 0 ? "+" : ""}${middle(pairs).toFixed(1)}, ${pairs.filter(n => n < 0).length}/${pairs.length}` : "-"
    }))
  }
}

/** The resident memory of the page's process, from navigation until a second after the refined pair. */
async function memory(kind, from) {
  const server = from === "file" ? undefined : await serve(html, Number(from) || 0), peaks = Object.fromEntries(names.map(name => [name, { peak: [], after: [] }]))
  try {
    for (let round = 0; round < rounds; round++) for (const name of round % 2 ? [...names].reverse() : names) {
      const browser = await launch(kind)
      try {
        const page = await open(browser, kind, name), cdp = await browser.newBrowserCDPSession()
        const url = (server ? server.url(name) : pathToFileURL(pages[name]).href) + "?seed=2"
        let peak = 0, last = 0, done = false
        const watch = (async () => {
          while (!done) {
            const ids = (await cdp.send("SystemInfo.getProcessInfo")).processInfo.filter(one => one.type === "renderer").map(one => one.id)
            try {
              last = Math.max(0, ...execFileSync("ps", ["-o", "rss=", "-p", ids.join(",")], { encoding: "utf8" }).trim().split("\n").map(Number)) / 1024
            } catch { /* A process that left between the two questions. */ }
            peak = Math.max(peak, last)
            await wait(15)
          }
        })()
        await visit(page, () => page.goto(url, { waitUntil: "commit" }))
        await wait(1000)
        done = true
        await watch
        peaks[name].peak.push(peak)
        peaks[name].after.push(last)
        if (options.raw) appendFileSync(options.raw, JSON.stringify({ browser: kind, from, name, round, peakMiB: peak, afterMiB: last }) + "\n")
      } finally { await browser.close() }
    }
  } finally { await server?.close() }
  console.log(`\n${kind}, ${from}, resident memory of the page's process, ${rounds} launches each. Median / worst in MiB`)
  line("", names)
  for (const key of ["peak", "after"]) line(key, names.map(name => stated(peaks[name][key])))
}

{
  const server = await serve(html)
  line("bytes", names)
  line("page", names.map(name => html[name].length))
  line("gzip", names.map(name => server.size(name)))
  await server.close()
}
for (const kind of options.browsers.split(",")) for (const from of options.from.split(",")) await (flags.memory ? memory : time)(kind, from)
