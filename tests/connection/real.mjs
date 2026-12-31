// node tests/connection/real.mjs [CASE...]
// The real module, sockets and server over the bad line of `./rend line`. All lines are open at the same time, so it takes
// about as long as the longest. Everything it writes is in a folder that it removes.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as sleep } from "node:timers/promises"
import { serve } from "../../examples/server/server.mjs"
import { accept } from "../../examples/server/socket.mjs"
import { open } from "../../platform/web/connection.mjs"
import { line } from "./line.mjs"
import { play } from "./game.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), LONG = 15_000
mkdirSync(join(root, ".rend/qa"), { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/connection-"))

/** A page without a browser, that writes down what it hears. */
function page(address, player) {
  const it = { player, told: [], said: undefined, wrong: [], sockets: 0, asked: [], answers: [] }
  it.link = open({
    who: { player },
    url: () => { it.sockets++; return new WebSocket(address().replace("http", "ws") + "/play") },
    onState: state => it.told.push(state),
    onAnew() { it.said = undefined },
    onSaid([kind, n]) { if (kind === "all" ? it.said !== undefined : n !== it.said + 1) it.wrong.push([it.said, kind, n]); it.said = n },
  })
  let last = 0
  it.ask = () => {
    const id = `${player}-${++last}-${it.asked.length}`
    it.asked.push(id)
    it.link.ask([1, id]).then(answer => it.answers.push(answer?.[1]))
  }
  return it
}
const every = (ms, act) => { const id = setInterval(act, ms); return () => clearInterval(id) }
const until = async (ready, why, most = 20_000) => { for (const end = Date.now() + most; !ready();) { if (Date.now() > end) throw Error(why()); await sleep(50) } }

/** Two players who ask 10 times a second and steer 60 times, over one kind of line. */
async function over(how) {
  const server = await serve({ play, folder: dir }), way = await line(server.address, how), pages = ["ann", "bob"].map(name => page(() => way.address, name))
  await until(() => pages.every(({ link }) => link.state === "connected"), () => "nobody got through")
  const stops = [every(100, () => { for (const { ask } of pages) ask() }), every(16, () => { for (const { link } of pages) link.ask([2, Date.now()], true) }),
    every(200, () => server.game.count(["ann", "bob"]))]
  let off = 0
  stops.push(every(500, () => { for (const { link } of pages) if (link.time()) off = Math.max(off, Math.abs(link.time() - Date.now())) }))
  await sleep(LONG)
  for (const stop of stops) stop()
  await until(() => pages.every(({ asked, answers }) => asked.length === answers.length), () => "answers are missing")
  const { state, ages } = server.game
  for (const { player, asked, answers, wrong, sockets } of pages) {
    assert.deepEqual([wrong, answers], [[], asked], player)
    assert.deepEqual(state.order.filter(id => id.startsWith(player)), asked, "each once, in its order")
    if (!how.cut && !how.still) assert.equal(sockets, 1)
  }
  const oldest = Math.max(...ages), trip = how.delay + (how.uneven ?? 0)
  assert(oldest <= 1000 + trip / 2 + 20, `steering was ${oldest} ms old`)
  assert(off <= trip / 2 + 20, `a clock was ${off} ms off`)
  for (const { link } of pages) link.close()
  way.close(); server.close()
  const breaks = how.cut || how.still, name = `${how.delay}${how.uneven ? ` to ${trip}` : ""} ms${how.cut ? `, broken off every ${how.cut} s` : how.still ? `, silent after ${how.still} s` : ""}`
  if (breaks) for (const { sockets } of pages) assert(sockets >= 2 && sockets <= 2 + LONG / 1000 / breaks * 2, `${sockets} connections`)
  return [name, `${pages.map(({ asked }) => asked.length).join(" and ")} requests, ${ages.length} steerings of at most ${oldest} ms, clock at most ${Math.round(off)} ms off, ${pages.map(({ sockets }) => sockets).join(" and ")} connections`]
}

/** The server is a process of its own that is killed without a warning, five times. It keeps its state in a file. */
async function killed() {
  const keep = join(dir, "kept.json"), pages = []
  let child, port, address, kills = 0
  async function start() {
    child = spawn(process.execPath, ["examples/server/server.mjs", "tests/connection/game.mjs", dir, "--keep", keep, ...(port ? ["--port", port] : [])], { cwd: root, stdio: ["ignore", "pipe", "inherit"] })
    address = String((await once(child.stdout, "data"))[0]).trim().slice(0, -1)
    port = new URL(address).port
  }
  await start()
  const way = await line(address, { delay: 80, uneven: 40 })
  for (const name of ["ann", "bob", "cid"]) pages.push(page(() => way.address, name))
  const stop = every(20, () => { for (const { ask } of pages) ask() })
  while (kills < 5) {
    await sleep(1500 + 1000 * Math.random())
    child.kill("SIGKILL")
    await once(child, "exit")
    kills++
    await sleep(500)
    await start()
  }
  await sleep(1000)
  stop()
  await until(() => pages.every(({ asked, answers }) => asked.length === answers.length), () => "answers are missing")
  const { state } = JSON.parse(readFileSync(keep, "utf8"))
  for (const { player, asked, answers } of pages) {
    assert.deepEqual(answers, asked)
    assert.deepEqual(state.order.filter(id => id.startsWith(player)), asked, "each once, in its order")
  }
  for (const { link } of pages) link.close()
  way.close(); child.kill()
  return ["a server killed 5 times", `${state.order.length} requests done once, ${pages.map(({ sockets }) => sockets).join(", ")} connections`]
}

async function twoPages() {
  const server = await serve({ play, folder: dir }), way = await line(server.address, { delay: 200, uneven: 100 }), first = page(() => way.address, "ann")
  await until(() => first.link.state === "connected", () => "the first page did not get through")
  const second = page(() => way.address, "ann")
  await sleep(LONG - 5000)
  assert.deepEqual([first.link.state, second.link.state, first.sockets, second.sockets], ["elsewhere", "connected", 1, 1])
  first.link.retry()
  await sleep(4000)
  assert.deepEqual([first.link.state, second.link.state, first.sockets, second.sockets], ["connected", "elsewhere", 2, 1])
  for (const { link } of [first, second]) link.close()
  way.close(); server.close()
  return ["two pages of one player", "one connection each, and one more for the page that they chose again"]
}

/** A server that answers the first ping of its first line and no other, and says something every 50 ms. */
async function mute() {
  const lines = [], did = [], server = createServer().listen(0, "127.0.0.1")
  server.on("upgrade", (request, socket, head) => accept(request, socket, head, ({ send, close }) => {
    const number = lines.push(close), say = frame => send(JSON.stringify(frame)), stop = every(50, () => say(["say", 1]))
    let pongs = 0
    return { lost: stop, hear(data) {
      const [kind, first, n, , what] = JSON.parse(data)
      if (kind === "hello") say(["welcome", { session: `s${number}`, memory: "m", time: Date.now() }])
      if (kind === "ping" && (number > 1 || !pongs++)) say(["pong", first, Date.now()])
      if (kind === "ask") { if (!did.includes(what)) did.push(what); if (number > 1) say(["answer", first, n, what]) }
    } }
  }))
  await once(server, "listening")
  const from = Date.now(), link = open({ url: `http://127.0.0.1:${server.address().port}`, who: {}, spread: 250 }), sums = [[0, 0], [0, 0]]
  await until(() => link.state === "connected", () => "nobody got through")
  const answer = link.ask("buy"), stop = every(16, () => { const sum = sums[lines.length - 1]; sum[1]++; link.ask([2], true).then(yes => { if (yes) sum[0]++ }) })
  await until(() => lines.length === 2 && link.state === "connected", () => "it still trusts the line", 40_000)
  const took = Date.now() - from
  await sleep(5000)
  stop()
  assert.deepEqual([await answer, did, lines.length, link.state], ["buy", ["buy"], 2, "connected"])
  assert(sums[1][0] > 0.9 * sums[1][1], `${sums[1]} went out on the new line`)
  link.close(); server.close(); server.closeAllConnections(); for (const close of lines) close()
  return ["a server that talks and has no pong", `another line after ${took} ms, ${sums.map(([went, all]) => `${went} of ${all}`).join(" steerings went out before and ")} after it`]
}

/** The two pieces of code in docs/connection.md, exactly as they stand there. */
async function documented() {
  const text = readFileSync(join(root, "docs/connection.md"), "utf8"), block = begins => text.split("```js\n").find(part => part.startsWith(begins)).split("```")[0]
  const names = new Map([["t1", "ann"]]), example = new Function("names", block("export function play").replace("export ", "") + "return play")(names)
  const server = await serve({ play: example, folder: dir }), heard = [], link = open({ url: server.address + "/play", who: { token: "t1" }, onSaid: what => heard.push(what) })
  assert.deepEqual([await link.ask([1]), heard], [true, [{ coins: 0 }, { coins: 1 }]])
  const stranger = open({ url: server.address + "/play", who: { token: "no" } })
  await until(() => stranger.state === "refused", () => "a stranger may play")
  link.close(); stranger.close(); server.close()

  // A server that has never heard of the rules, and the translation for it.
  const did = [], sockets = [], old = createServer().listen(0, "127.0.0.1")
  old.on("upgrade", (request, socket, head) => accept(request, socket, head, ({ send, close }) => {
    sockets.push(close)
    return { lost() {}, hear(data) {
      const { login, id, do: what, beat } = JSON.parse(data), say = message => send(JSON.stringify({ ...message, time: Date.now() }))
      if (login) { say({ hello: login }); say({ news: "welcome" }) }
      if (id) { did.push(what); say({ id, result: "done" }) } else if (what) did.push(what)
      if (beat) say({ beat })
    } }
  }))
  await once(old, "listening")
  const options = new Function("open", `return ${block("open({ url")}`)(options => options), news = []
  const other = open({ ...options, url: `http://127.0.0.1:${old.address().port}`, who: { token: "t1" }, onSaid: what => news.push(what) })
  assert.equal(await other.ask(["buy"]), "done")
  other.ask(["steer"], true)
  assert(Math.abs(other.time() - Date.now()) < 5)
  sockets[0]()
  await until(() => sockets.length === 2 && other.state === "connected", () => "it did not come back")
  assert.equal(await other.ask(["sell"]), "done")
  assert.deepEqual([did, news], [[["buy"], ["steer"], ["sell"]], ["welcome", "welcome"]])
  other.close(); old.close(); old.closeAllConnections()
  return ["the code in docs/connection.md", "a game's server and the translation for another one work as written"]
}

const cases = { killed, twoPages, documented, mute }
for (const delay of [0, 80, 200]) for (const [name, more] of [["steady", {}], ["uneven", { uneven: 150 }], ["cut", { uneven: 50, cut: 3 }]]) cases[name + delay] = () => over({ delay, ...more })
cases.still = () => over({ delay: 80, still: 4 })

const chosen = process.argv.slice(2)
let failed = false
try {
  await Promise.all(Object.entries(cases).filter(([name]) => !chosen.length || chosen.includes(name)).map(async ([name, run]) => {
    try { const [what, said] = await run(); console.log(`${what.padEnd(38)} ${said}`) }
    catch (error) { failed = true; console.error(name, error) }
  }))
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
