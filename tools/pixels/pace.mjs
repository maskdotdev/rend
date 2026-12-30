import { createHash } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { web } from "./build.mjs"
import { reference } from "./evidence.mjs"
import { machine, usedWords } from "./machine.mjs"

const LIMIT = 48 << 20, PICTURE = 128 << 20

// A late surface can cost several refreshes. Only count the pictures that actually went out.
function allowedThree(changes, pictures) {
  if (!Array.isArray(changes) || changes[0]?.[0] !== 0) throw Error("Missing starting surface limit.")
  let count = 0
  for (const [i, [start, limit]] of changes.entries()) {
    const end = changes[i + 1]?.[0] ?? pictures
    if (!Number.isInteger(start) || start >= end || (limit !== 2 && limit !== 3) || limit === changes[i - 1]?.[1])
      throw Error("Invalid surface limit change.")
    if (limit === 3) count += end - start
  }
  return count
}

/** Each row holds a target interval, milliseconds of ticks, drawing and showing, and a quad count.
 *  Mac rows add waits across retries. Metal receipts hold submission, presentation and (on newer builds) refresh arrival in ms. */
export function summarize({ rows, card = [], refresh, receipts, surfaceChanges, samples }) {
  const at = (list, part) => list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(part * list.length))] : null
  const column = i => rows.map(row => row[i]), gaps = column(0), all = gaps.reduce((a, b) => a + b, 0)
  // The median describes the observed rhythm. A consistently slow game can keep
  // that rhythm while missing a fixed target on every single frame.
  const beat = at(gaps, 0.5), work = rows.map(([, ...parts]) => parts.slice(0, 3).reduce((a, b) => a + b, 0))
  const of = list => ({ mean: list.reduce((a, b) => a + b, 0) / list.length, p50: at(list, 0.5), p95: at(list, 0.95), p99: at(list, 0.99), most: at(list, 1) })
  const missed = (every, intervals = gaps) => intervals.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / every) - 1), 0)
  const maximum = Number.isFinite(refresh) && refresh > 0
  const sum = i => rows.reduce((total, row) => total + row[i], 0)
  let presented
  if (receipts) {
    const intervals = [], latency = [], fromRefresh = []
    let last = null, pending = 0, dropped = 0
    for (const [sent, seen, arrived] of receipts) {
      if (seen === null) { pending++; last = null; continue }
      if (seen === -1) { dropped++; continue }
      latency.push(seen - sent)
      if (Number.isFinite(arrived) && arrived <= sent) fromRefresh.push(seen - arrived)
      if (last !== null) intervals.push(seen - last)
      last = seen
    }
    presented = { count: latency.length, dropped, pending, intervals: intervals.length, longest: at(intervals, 1),
      lateAt60: intervals.length ? missed(1000 / 60, intervals) : null,
      ...(maximum && { lateAtMax: intervals.length ? missed(1000 / refresh, intervals) : null }),
      ...(fromRefresh.length && fromRefresh.length === latency.length && { fromRefresh: of(fromRefresh) }),
      latency: latency.length ? of(latency) : null }
  }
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
    ...(maximum && { lateAtMax: missed(1000 / refresh) }),
    ...(presented && { presented }),
    ...(surfaceChanges && { surfaceChanges, allowedThree: allowedThree(surfaceChanges, rows.length) }),
    // Nobody pressed anything. A press waits up to one tick, and then its picture takes as long as any other.
    ...(presented?.latency && { response: { estimate: true, mean: 1000 / 120 + presented.latency.mean, p95: 1000 / 60 + presented.latency.p95 } }),
    ...(samples?.length > 1 && { resources: resources(samples) }),
    typical: at(gaps, 0.5), p95: at(gaps, 0.95), over100: gaps.filter(gap => gap > 100).length,
    ...(rows[0]?.length >= 11 && { stalls: { list: of(column(6)), drawable: of(rows.map(row => row[5] - row[6])),
      longest: at(column(7), 1), listMisses: sum(8), drawableMisses: sum(9), unusedLists: sum(10),
      ...(rows[0].length >= 12 && { resumed: sum(11) }) } }),
    longest: at(gaps, 1), work: of(work), tick: of(column(1)), draw: of(column(2)), show: of(column(3)), card: card.length ? of(card) : null, waiting: rows[0]?.length > 5 ? of(column(5)) : null,
    quads: { least: Math.min(...column(4)), most: Math.max(...column(4)) } }
}

const THERMAL = ["nominal", "fair", "serious", "critical"], ENDS = 120e3
/** What the process used at each end and altogether. The system estimates the energy and leaves out the screen. */
function resources(samples) {
  const use = list => {
    const [a, b] = [list[0], list.at(-1)], long = b[0] - a[0]
    return { processorPercent: 100 * (b[1] - a[1]) / long, memory: Math.max(...list.map(row => row[2])), milliwatts: b[3] === null ? null : 1000 * (b[3] - a[3]) / long,
      thermal: b[4] === null ? null : THERMAL[Math.max(...list.map(row => row[4]))] }
  }
  const end = samples.at(-1)[0], long = end >= 2 * ENDS
  return { all: use(samples), ...(long && { first: use(samples.filter(([at]) => at <= ENDS)), last: use(samples.filter(([at]) => at >= end - ENDS)) }) }
}

const ms = ({ mean, p99 }) => `${mean.toFixed(2)} ms (99% under ${p99.toFixed(2)})`
export const explain = ({ on, size, gpu, hidden, agent, quick, ...s }) => [
  `${on}: ${s.rate.toFixed(1)} pictures a second at ${size.join(" x ")}, typical interval ${(1000 / s.display).toFixed(2)} ms, ${s.quads.least === s.quads.most ? s.quads.most.toLocaleString("en")
    : s.quads.least.toLocaleString("en") + " to " + s.quads.most.toLocaleString("en")} quads`,
  ...(s.rhythms.length > 1 ? [`  It changed its rhythm: ${s.rhythms.map(({ hz, seconds }) => `${hz} pictures a second for ${seconds.toFixed(1)} s`).join(", ")}`] : []),
  ...(quick ? ["  A worker listened to the display, because this browser holds a page at 60"] : []),
  `  ${s.pictures} pictures, ${s.late} missed intervals at the observed pace, ${s.lateAt60} at 60 Hz` +
    (s.lateAtMax === undefined ? "" : `, ${s.lateAtMax} at the ${s.refresh} Hz screen maximum`) + `, longest wait ${s.longest.toFixed(1)} ms`,
  `  intervals p50 ${s.typical.toFixed(2)}, p95 ${s.p95.toFixed(2)} ms, ${s.over100} over 100 ms`,
  ...(s.startup ? [`  first picture ${s.startup.firstPicture.toFixed(0)} ms after it began (${s.startup.clock})`] : []),
  `  work ${ms(s.work)}: ticks ${ms(s.tick)}, list ${ms(s.draw)}, showing ${ms(s.show)}`,
  ...(s.card ? [`  graphics card ${ms(s.card)}`] : []),
  ...(s.mask ? [`  Metal used the mask on ${s.mask.pictures} of ${s.pictures} submissions with ${s.mask.panels} opaque panels`] : []),
  ...(s.allowedThree !== undefined ? [`  Metal allowed three surfaces on ${s.allowedThree} of ${s.pictures} submissions, ${s.surfaceChanges.length - 1} change${s.surfaceChanges.length === 2 ? "" : "s"} to the limit`] : []),
  ...(s.waiting ? [`  waiting per submission ${ms(s.waiting)}, memory ${(s.footprint / 2 ** 20).toFixed(1)} MiB, most ${(s.peak / 2 ** 20).toFixed(1)}`] : []),
  ...(s.stalls ? [`  list buffer ${ms(s.stalls.list)}, display surface ${ms(s.stalls.drawable)}, longest single wait ${s.stalls.longest.toFixed(2)} ms`,
    `  ${s.stalls.listMisses} buffer misses, ${s.stalls.drawableMisses} surface misses, ${s.stalls.unusedLists} unused lists` +
      (s.stalls.resumed === undefined ? "" : `, ${s.stalls.resumed} resumed in the same refresh`)] : []),
  ...(s.resources ? Object.entries(s.resources).map(([part, use]) => `  ${{ all: "whole run", first: "first two minutes", last: "last two minutes" }[part]}: ${use.processorPercent.toFixed(0)}% of one processor, ` +
    `${(use.memory / 2 ** 20).toFixed(1)} MiB${use.milliwatts === null ? "" : `, about ${use.milliwatts.toFixed(0)} mW`}${use.thermal === null ? "" : `, thermal state ${use.thermal}`}`) : []),
  ...(s.response ? [`  a press would show after about ${s.response.mean.toFixed(1)} ms (95% under ${s.response.p95.toFixed(1)}). This is an estimate, nobody pressed`] : []),
  ...(s.presented ? [`  Metal reported ${s.presented.count} presented, ${s.presented.dropped} dropped, ${s.presented.pending} unconfirmed` +
    (s.presented.intervals ? `, ${s.presented.lateAt60} missed at 60 Hz, longest gap ${s.presented.longest.toFixed(2)} ms` : ""),
    ...(s.presented.fromRefresh ? [`  refresh callback to presentation ${ms(s.presented.fromRefresh)}`] : []),
    ...(s.presented.latency ? [`  submission to presentation ${ms(s.presented.latency)}`] : [])] : []),
  `  ${gpu}`, ...(agent ? [`  ${agent}`] : []),
  ...(s.replay ? [`  Replay matched the headless world after ${s.replay.ticks} inputs (hash ${s.replay.hash}).`] : []),
  ...(hidden ? ["  It was in the background for a while, so do not trust this."] : [])].join("\n")

// Run outside the measured interval. Each device can stop at a different input, in any order.
async function checkedReplay(project, recording, proof, device) {
  const { ticks, hash } = proof ?? {}
  if (!Number.isInteger(ticks) || ticks <= 0 || ticks >= recording.length || !Number.isInteger(hash) || hash < 0 || hash > 0xffffffff)
    throw Error(`Missing or incomplete ${device} replay measurement`)
  const world = (await reference(project, recording))(ticks)
  if (world.codec.worldHash(world.s) !== hash) throw Error(`The ${device} replay diverged after ${ticks} inputs.`)
  return { ticks, hash }
}

const digest = bytes => createHash("sha256").update(bytes).digest("hex")

/** Serves the page of one game and gives every answer to `take`, whose text the page shows. `see` gets the list and the
 *  pixels of one picture in the same way. */
export async function serve(project, take, see, { host = "127.0.0.1", port = 0, seconds = 20, tape = null, recording, refused } = {}) {
  if (tape) recording ??= (await machine(project)).codec.openTape(tape)
  const html = readFileSync(await web(project, { demo: !tape, tape, pace: true })), build = digest(html), start = tape ? `/?seconds=${seconds}` : `/?seed=1&demo&seconds=${seconds}`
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
      const answer = { rows, card, size, gpu: plain(gpu), hidden: !!hidden, pictured: !!pictured, quick: !!quick, screen: rest.screen, ratio: rest.ratio, agent: plain(req.headers["user-agent"]) }
      if (Number.isInteger(rest.ticks)) answer.ticks = rest.ticks
      if (Number.isFinite(rest.startup?.firstPicture)) answer.startup = { firstPicture: rest.startup.firstPicture, clock: plain(rest.startup.clock) }
      if (tape) {
        try { answer.replay = await checkedReplay(project, recording, rest.replay, "browser") }
        catch (error) {
          refused?.(error)
          return send("text/plain", "Could not verify the recording. Restart the measurement.", 400)
        }
      }
      send("text/plain", take(answer))
    } catch { if (!res.headersSent) send("text/plain", "Refused.", 400) }
  })
  server.listen(port, host)
  await once(server, "listening")
  return { url: `http://${host}:${server.address().port}/`, build, close() { server.close(); server.closeAllConnections() } }
}

const hex = (text, size) => typeof text === "string" && text.length === size && /^[0-9a-f]+$/.test(text)

/** Reads what the stopwatch of platform/export/pace.h wrote. A device says what it is, and only a person whether it is real. */
export function stopwatch(text, find, { device = "", os = "", power = "", hardware } = {}) {
  let found
  try { found = JSON.parse(text) } catch { throw Error("The measurement is cut off or no JSON") }
  const { format, id, content, model, os: system, simulated, rows, samples, size, refresh, cores, ticks, hidden, gpu, startup, loads = [] } = found
  const numbers = (list, length) => Array.isArray(list) && list.length === length && list.every(n => Number.isFinite(n) && n >= 0)
  if (format !== "rend.stopwatch.1" || !hex(id, 32) || !hex(content, 64)) throw Error("This is no measurement of a package made with --pace")
  if (!Array.isArray(rows) || !rows.length || !rows.every(row => numbers(row, 6)) || !numbers(size, 2) || !Number.isInteger(ticks) || !Number.isFinite(refresh) || typeof simulated !== "boolean" ||
      typeof hidden !== "boolean" || !Array.isArray(samples) || !samples.every(row => row.length === 5 && numbers(row.slice(0, 3), 3)) || !numbers(loads, loads?.length)) throw Error("The measurement is incomplete")
  const receipt = find(id)
  if (receipt.content !== content) throw Error("The measurement and its package name different content")
  const seconds = rows.reduce((sum, [gap]) => sum + gap, 0) / 1000
  if (seconds < receipt.pace.seconds * 0.99) throw Error(`It lasted ${seconds.toFixed(1)} of ${receipt.pace.seconds} seconds`)
  if (!hardware) throw Error("Say with --hardware physical or simulator what it ran on")
  if (hardware === "physical" && (simulated || receipt.target === "ios-simulator")) throw Error("The device says that it is an emulator or a simulator")
  const memory = samples.map(row => row[2])
  return { target: receipt.target, build: receipt.sha256, content, size, refresh, ticks, hidden, gpu, loads, rows, samples, footprint: memory.at(-1) ?? 0, peak: Math.max(0, ...memory),
    ...(startup && { startup }), host: { local: false, model: device || model, os: os || system, cores, physical: hardware === "physical" }, power: { source: power } }
}
