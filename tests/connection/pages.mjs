// node tests/connection/pages.mjs [CASE...] [--webkit]
// The market and the arena as real pages in a browser, with their own servers behind the bad line of `./rend line`. It exports
// both as a site would get them. Set REND_CONNECTION_PICTURES to a folder to keep a picture of each.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { networkInterfaces } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { serve } from "../../examples/server/server.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { line } from "../../tools/pixels/line.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { play as arena } from "../games/arena/server.mjs"
import { play as market } from "../games/market/server.mjs"

process.chdir(root)
process.env.BLOOD ??= execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/pages-")), chosen = process.argv.slice(2).filter(arg => !arg.startsWith("--")), engine = process.argv.includes("--webkit") ? "webkit" : "chromium"
const rules = { market, arena }, keepPictures = process.env.REND_CONNECTION_PICTURES
const TABLE = i => ({ x: 44 + 68 * i, y: 138 }), HAND = i => ({ x: 44 + i % 5 * 68, y: 262 + Math.floor(i / 5) * 66 })

// Blood leaves out the exports of a package below a folder named tests, so each is built from a copy.
await Promise.all(Object.keys(rules).map(async name => {
  cpSync(join("tests/games", name), join(dir, "games", name), { recursive: true })
  const page = await web(readGame(join(dir, "games", name)), { online: true })
  cpSync(page, join(dir, name, "index.html"), { recursive: true })
  cpSync(join(dirname(page), "files"), join(dir, name, "files"), { recursive: true })
}))
const playwright = await loadPlaywright(), browser = await playwright[engine].launch()
const until = async (ready, why, most = 15_000) => { for (const end = Date.now() + most; !await ready();) { if (Date.now() > end) throw Error(why); await sleep(30) } }

/** A server, a line to it and a way to open pages. A page counts its connections, and nothing may stop its game. */
async function start(name, how = {}, settings = {}) {
  const server = await serve({ play: rules[name], folder: join(dir, name), ...settings }), way = await line(server.address, { delay: 80, ...how }), pages = []
  async function open(player, context, more = "", from = browser) {
    context ??= await from.newContext({ viewport: name === "market" ? { width: 360, height: 640 } : { width: 640, height: 360 } })
    const page = await context.newPage()
    page.sockets = 0
    page.problems = []
    page.on("websocket", () => { page.sockets++ })
    page.on("pageerror", error => page.problems.push(String(error)))
    page.on("console", message => { if (message.type() === "error" && !/WebSocket connection|Failed to load|net::|network/i.test(message.text())) page.problems.push(message.text()) })
    await page.addInitScript(() => {
      window.away = false
      Object.defineProperty(document, "hidden", { get: () => window.away })
      window.see = seen => { window.away = !seen; document.dispatchEvent(new Event("visibilitychange")) }
    })
    page.state = () => page.evaluate(name => window[name].state, name)
    page.is = (state, most) => until(async () => await page.state() === state, `not ${state}`, most)
    page.tap = ({ x, y }) => page.mouse.click(x, y, { delay: 40 })
    await page.goto(`${more || way.address}/?test&seed=1&player=${player}`)
    await until(() => page.evaluate(() => !!window.rendTest || !failure.hidden), "the page did not start")
    pages.push(page)
    return page
  }
  return { server, way, open, async close() {
    for (const page of pages) {
      assert.equal(await page.locator("#failure").textContent(), "")
      assert.deepEqual(page.problems, [])
    }
    for (const context of new Set(pages.map(page => page.context()))) await context.close()
    way.close(); server.close()
  } }
}
const owns = (server, player) => { const { state } = server.game; return state.players[player] }
const picture = async (page, name) => { if (keepPictures) { mkdirSync(keepPictures, { recursive: true }); await page.screenshot({ path: join(keepPictures, `${name}.png`) }) } }

const cases = {
  /** Two players buy and sell at one table, and the line breaks every two seconds. */
  async sales() {
    const w = await start("market", { delay: 80, uneven: 40, cut: 2 }), pages = [await w.open("ann"), await w.open("bob")]
    const known = async page => (await page.evaluate(() => rendTest.snapshot().slice(0, 6)))
    for (const page of pages) await page.is("connected")
    for (let i = 0; i < 24; i++) {
      await Promise.all(pages.map(page => page.tap(i % 3 === 2 ? HAND(0) : TABLE(i % 5))))
      await sleep(250)
    }
    let sales = 0
    for (const page of pages) {
      await until(async () => (await known(page))[2] === 0, "a request has no answer")
      const seen = await known(page)
      assert.equal(seen[5], 0, "nothing is unsure")
      sales += seen[4]
      assert(page.sockets > 2 && page.sockets < 12, `${page.sockets} connections`)
    }
    assert.equal(sales, w.server.game.state.sales, "the players know of every sale, and each happened once")
    assert(sales > 8, `${sales} sales`)
    for (const { coins, hand } of Object.values(w.server.game.state.players)) assert(coins + hand.reduce((sum, [, price]) => sum + price, 0) === 1000, "no coin came or went")
    await picture(pages[0], "market")
    await w.close()
    return `${sales} sales, ${pages.map(({ sockets }) => sockets).join(" and ")} connections`
  },
  /** The page is loaded again while its purchase is on the way there, or its answer on the way back. */
  async reload() {
    for (const after of [50, 300, 700]) {
      const w = await start("market", { delay: 1000 }), page = await w.open("ann")
      await page.is("connected")
      await until(() => page.evaluate(() => rendTest.pixels().length > 0), "no picture")
      await sleep(1200)
      await page.tap(TABLE(1))
      await until(() => page.evaluate(() => sessionStorage.length === 1), "the page keeps its request")
      await sleep(after)
      await page.reload()
      await until(() => page.evaluate(() => window.rendTest && sessionStorage.length === 0), "the request has no answer")
      const { hand, coins } = owns(w.server, "ann")
      assert.deepEqual([w.server.game.state.sales, hand.length, coins], [1, 1, 1000 - hand[0][1]], `loaded again after ${after} ms`)
      await w.close()
    }
    return "bought once, whether the request or its answer was on the way"
  },
  async twoPages() {
    const w = await start("market", { delay: 200 }), first = await w.open("ann")
    await first.is("connected")
    const second = await w.open("ann", first.context())
    await second.is("connected")
    await first.is("elsewhere")
    await sleep(6000)
    assert.deepEqual([first.sockets, second.sockets], [1, 1])
    await picture(first, "elsewhere")
    await first.tap(TABLE(2))
    await first.is("connected")
    await second.is("elsewhere")
    await sleep(3000)
    assert.deepEqual([first.sockets, second.sockets, w.server.game.state.sales], [2, 1, 0])
    await w.close()
    return "1 and 1 connections, and one more after a tap"
  },
  /** The silence of a server is 30 seconds. This one waits only 3, so that the test need not. */
  async outOfSight() {
    const w = await start("arena", {}, { silence: 3000 }), page = await w.open("ann")
    await page.is("connected")
    for (let i = 0; i < 3; i++) { await page.evaluate(() => see(false)); await sleep(1000); await page.evaluate(() => see(true)); await sleep(500) }
    assert.equal(page.sockets, 1, "a glance away costs nothing")
    await page.evaluate(() => see(false))
    await sleep(7000)
    assert.deepEqual([w.server.rules.waiting("ann"), page.sockets], [undefined, 1], "nobody holds a connection, and nobody asks for one")
    await page.evaluate(() => see(true))
    await page.is("connected", 1000)
    assert.equal(page.sockets, 2)
    await w.close()
    return "a glance costs nothing, a long absence holds no connection, and the page is back within a second"
  },
  /** The process of the page stands still, as on a phone that sleeps. No timer runs and no message arrives. */
  async asleep() {
    if (engine !== "chromium") return "only Chromium says which process a page has"
    const own = await playwright[engine].launch(), session = await own.newBrowserCDPSession()
    const w = await start("arena", {}, { silence: 5000 }), page = await w.open("ann", undefined, "", own)
    const { processInfo } = await session.send("SystemInfo.getProcessInfo"), pages = processInfo.filter(({ type }) => type === "renderer")
    const all = signal => { for (const { id } of pages) process.kill(id, signal) }
    const sleeps = async ms => {
      const before = await page.evaluate(() => rendTest.stats().ticks)
      all("SIGSTOP")
      try { await sleep(ms) } finally { all("SIGCONT") }
      assert(await page.evaluate(() => rendTest.stats().ticks) - before < 60, "the page did stop")
    }
    try {
      await page.is("connected")
      await sleeps(3000)
      await sleep(3000)
      assert.deepEqual([page.sockets, await page.state()], [1, "connected"], "a short sleep is no silence")
      await sleeps(12_000)
      await sleep(500)
      await page.is("connected", 5000)
      assert.equal(page.sockets, 2)
      await w.close()
    } finally { await own.close() }
    return "a short sleep keeps the connection, and after a long one the page comes back"
  },
  /** An address that is no localhost and has no https, as a phone opens it. */
  async withoutHttps() {
    const host = Object.values(networkInterfaces()).flat().find(({ family, internal }) => family === "IPv4" && !internal)?.address
    if (!host) return "this computer has no address of its own"
    const w = await start("market", {}, { host }), page = await w.open("ann", undefined, w.server.address)
    assert.deepEqual(await page.evaluate(() => [isSecureContext, typeof crypto.randomUUID]), [false, "undefined"])
    await page.is("connected")
    await sleep(500) // until the cards are on the table
    await page.tap(TABLE(0))
    await until(() => w.server.game.state.sales === 1, "nothing was sold")
    await w.close()
    return "connected and bought without https"
  },
  /** A blow lands in the picture at the moment that the server chose, and the player goes where they steer. */
  async blows() {
    const w = await start("arena", { delay: 200, uneven: 60 }), page = await w.open("ann"), other = await w.open("bob")
    await page.is("connected")
    await page.evaluate(() => {
      window.landed = []
      let last = 0
      const look = () => { const [tick, , , , , , , lands] = rendTest.snapshot(); if (lands && lands !== last && tick >= lands) { last = lands; landed.push(Date.now()) } requestAnimationFrame(look) }
      look()
    })
    const { players } = w.server.game, from = { ...players.get("ann") }
    await page.keyboard.down("ArrowRight")
    await sleep(1000)
    await page.keyboard.up("ArrowRight")
    await sleep(300)
    const { x } = players.get("ann")
    assert(x > from.x + 40 || x > 600, "it went to the right")
    await sleep(1000)
    const rests = players.get("ann").x
    await sleep(300)
    assert.equal(players.get("ann").x, rests, "and stopped when the player did")
    await until(() => page.evaluate(() => landed.length >= 3), "no blows", 20_000)
    await sleep(200) // the server notes a blow at its next beat
    await picture(page, "arena")
    const seen = await page.evaluate(() => landed), late = seen.map(at => Math.min(...w.server.game.known.landed.map(blow => Math.abs(at - blow[3]))))
    assert(Math.max(...late) < 70, `blows were ${late} ms off`)
    assert.equal(other.sockets, 1)
    await w.close()
    return `blows landed at most ${Math.max(...late)} ms off at 200 to 260 ms`
  },
  /** The steering of a page whose line breaks every two seconds goes on, and never comes late. */
  async steering() {
    const w = await start("arena", { delay: 80, cut: 2 }), page = await w.open("ann")
    await page.is("connected")
    await page.keyboard.down("ArrowLeft")
    await sleep(8000)
    await page.keyboard.up("ArrowLeft")
    const { steers } = w.server.game.known
    assert(steers > 150, `${steers} arrived`)
    assert(page.sockets >= 3 && page.sockets <= 8, `${page.sockets} connections`)
    await w.close()
    return `${steers} steerings, ${page.sockets} connections`
  },
}

let failed = false
try {
  await Promise.all(Object.entries(cases).filter(([name]) => !chosen.length || chosen.includes(name)).map(async ([name, run]) => {
    try { console.log(`${engine} ${name.padEnd(13)} ${await run()}`) } catch (error) { failed = true; console.error(engine, name, error) }
  }))
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
