// node tests/connection/cost.mjs
// What the connection costs: bytes in a page, and time for each message on this computer. A page that does not ask for it has to
// be the same to the last bit.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { brotliCompressSync, inflateSync } from "node:zlib"
import { createRules } from "../../examples/server/rules.mjs"
import { open } from "../../platform/web/connection.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { root, web } from "../../tools/pixels/build.mjs"

process.chdir(root)
process.env.BLOOD ??= execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/cost-"))

async function bytes() {
  const page = async (name, change, script) => {
    const home = join(dir, name, "relay"), settings = JSON.parse(readFileSync("tests/games/relay/export.json", "utf8"))
    cpSync("tests/games/relay", home, { recursive: true })
    writeFileSync(join(home, "export.json"), JSON.stringify({ ...settings, messages: { ...settings.messages, ...change } }))
    if (script) writeFileSync(join(home, "server.mjs"), script)
    const html = readFileSync(await web(readGame(home))), host = inflateSync(Buffer.from(html.toString().match(/atob\("([^"]+)"\)/)[1], "base64")).toString()
    return { html, host }
  }
  const [none, off, on] = await Promise.all([page("none"), page("off", { connection: false }), page("on", { connection: true })])
  assert.deepEqual(none.html, off.html)
  assert(!none.host.includes("elsewhere") && on.host.includes("elsewhere"))
  const packed = ({ html }) => brotliCompressSync(html).length
  console.log(`A page without it: ${none.html.length} bytes, the same as before it existed. With it: ${on.html.length}, ${on.html.length - none.html.length} more`)
  console.log(`Of these are script ${on.host.length - none.host.length} bytes, and behind Brotli the page takes ${packed(on) - packed(none)} more`)
}

/** The page's module and the example server's rules in one process, with nothing between them but the text. The sockets of a
 *  browser and of Node come on top, and so does what a game makes of it. */
async function time() {
  let there
  const game = { who: () => "ann", all: () => [], ask: () => [1], latest() {}, left() {} }
  const rules = createRules({ game })
  let said = 0, socket
  const link = open({ who: {}, onSaid() { said++ }, url() {
    socket = { send: text => there.hear(text), close() {} }
    queueMicrotask(() => { there = rules.open({ send: data => socket.onmessage({ data }), close() {}, waiting: () => 0 }); socket.onopen() })
    return socket
  } }, { now: () => performance.now(), wall: () => Date.now(), random: Math.random, name: () => "p", after(ms, run) { const id = setTimeout(run, ms); return () => clearTimeout(id) } })
  await new Promise(done => setTimeout(done, 5))
  assert.equal(link.state, "connected")
  const row = [[1, 100, 200, 0xffffff, 3], [2, 100, 200, 0xffffff, 3], [3, 100, 200, 0xffffff, 3], [4, 100, 200, 0xffffff, 3]], words = Uint32Array.of(1, 120, 80)
  /** The middle of seven runs. Only what has an answer is waited for, since waiting takes time as well. */
  const measure = async (name, many, act, waits = false) => {
    const runs = [], run = async () => { if (waits) for (let i = 0; i < many; i++) await act(); else for (let i = 0; i < many; i++) act() }
    await run()
    for (let n = 0; n < 7; n++) { const from = performance.now(); await run(); runs.push((performance.now() - from) / many * 1000) }
    console.log(`${name.padEnd(62)} ${runs.sort((a, b) => a - b)[3].toFixed(2)} µs`)
  }
  await measure("Steering, to the server and with both sides' work", 40_000, () => { link.ask(words, true) })
  await measure("A request, its answer and the server's memory of it", 20_000, () => link.ask(words), true)
  await measure("Four rows from the server, with both sides' work", 40_000, () => rules.say("ann", { players: row }))
  const text = JSON.stringify(["say", { players: row }])
  await measure("Four rows from the server, only the page", 40_000, () => socket.onmessage({ data: text }))
  await measure("  of which JSON.parse alone", 40_000, () => JSON.parse(text))
  assert(said > 0)
  link.close()
}

try { await bytes(); await time() } finally { rmSync(dir, { recursive: true, force: true }) }
