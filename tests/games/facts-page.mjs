// The browser half of facts.mjs. Harbor's adapter only keeps what the page gives it, so the test plays the server.
import assert from "node:assert/strict"
import { once } from "node:events"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { replay } from "../../tools/pixels/agent.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { line } from "../../tools/pixels/line.mjs"
import { preview } from "../../tools/pixels/preview.mjs"

const STEERS = "Space", ANEW = "KeyN"

/** Opens a page whose clock only the test moves, and that counts what a quiet tick must not do. */
async function open(browser, project, address) {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 640, height: 480 } })
  const { all, facts, asks } = project.messages.server, [first] = facts, places = facts.reduce((n, { rows }) => n + rows + rows % 2, 0)
  await page.addInitScript(({ all, rows, wide, places, counts }) => {
    let next, now = 0
    window.requestAnimationFrame = fn => { next = fn; return 1 }
    window.advance = ticks => { for (let i = 0; i < ticks; i++) next(now += 1000 / 60); if (!failure.hidden) throw Error(failure.textContent) }
    window.compared = window.allocated = 0
    const instantiate = WebAssembly.instantiate
    WebAssembly.instantiate = async (...args) => {
      const { instance } = await instantiate.apply(WebAssembly, args), { rend_facts, ...exports } = instance.exports
      return { instance: { exports: { ...exports, rend_facts: (...args) => { compared++; return rend_facts(...args) } } } }
    }
    for (const method of ["slice", "subarray"]) {
      const original = Uint32Array.prototype[method]
      Uint32Array.prototype[method] = function (...args) { allocated++; return original.apply(this, args) }
    }
    /** The ships that the world holds, as one flat array. */
    window.ships = () => {
      const s = rendTest.snapshot(), order = new Uint16Array(s.buffer, s.byteLength - 2 * places, rows), at = s.length - places / 2 - all, flat = new Uint32Array(s[counts] * wide)
      for (let i = 0; i < s[counts]; i++) for (let j = 0; j < wide; j++) flat[i * wide + j] = s[at + order[i] * wide + j]
      return flat
    }
    window.sum = flat => { let h = 2166136261; for (const word of flat) h = Math.imul(h ^ word, 16777619) >>> 0; return h + flat.length }
    window.fleet = (n, salt = 0) => Array.from({ length: n }, (_, i) => [i + 1, i * 7919 % 100003, i * 31 & 0xffffff, salt, i << 20 | 0, 5, 6, 7 + i % 3])
  }, { all, rows: first.rows, wide: first.wide, places, counts: 11 + asks })
  await page.goto(address)
  await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
  assert.equal(await page.locator("#failure").textContent(), "")
  await page.evaluate(() => advance(1)) // the first picture only starts the clock
  return page
}
const saved = async (page, codec) => {
  const download = page.waitForEvent("download")
  await page.keyboard.press("KeyV")
  return codec.openTape(readFileSync(await (await download).path()))
}
const link = file => pathToFileURL(file).href + "?test&seed=7"
const heard = page => page.evaluate(() => harbor.asked.splice(0).map(({ run, number, latest, words }) => [run, number, latest, ...words]))

export async function pages({ make, machine, source, dir }, name) {
  const require = createRequire(import.meta.url), players = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const browser = await players[name].launch()
  const game = make(), world = await machine(game), file = await web(game)
  world.reset(7)
  try {
    const sorts = { play: () => play(browser, game, world, file), rules: () => rules(browser, make(), source), line: () => badLine(browser, game, file) }
    await Promise.all(Object.values(sorts).map(part => part()))
    console.log(`${name}: fingers, fields, rest, restart, takeover, reload and a bad line passed`)
  } finally { await browser.close() }
}

async function play(browser, game, world, file) {
  const page = await open(browser, game, link(file))
  await page.evaluate(() => { harbor.facts.ships.set(fleet(10000)); harbor.facts.tide.set([20, -1]); advance(1) })
  assert(await page.evaluate(() => sum(ships()) === sum(fleet(10000).flat())), "the first tick shows all of it")
  // While nothing changes, nothing is compared and nothing is allocated.
  assert.deepEqual(await page.evaluate(() => { advance(2); const from = [compared, allocated]; advance(300); return [compared - from[0], allocated - from[1]] }), [0, 0])

  // A finger lifts, a line arrives and a key steers between two ticks. Then a letter comes right after another.
  await page.touchscreen.tap(320, 36)
  await page.evaluate(() => advance(1))
  await page.keyboard.type("a")
  await page.evaluate(() => advance(1))
  await page.evaluate(() => { harbor.asked.length = 0 })
  await page.keyboard.type("b")
  await page.evaluate(() => {
    const touch = type => game.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "touch", clientX: 300, clientY: 300, bubbles: true }))
    touch("pointerdown"); advance(1); touch("pointerup"); harbor.deliver(16, new Uint32Array(0))
  })
  await page.keyboard.type("c")
  await page.evaluate(() => advance(2))
  const asks = await heard(page), numbers = asks.map(([, number]) => number)
  // The finger lands with "ab" and steers. Then thanks, the berth and "abc", all from the next tick.
  assert.deepEqual(asks.map(([,, latest, ...words]) => [latest, ...words.slice(0, 2)]), [[false, 2, 2], [true, 5, 0], [false, 4, 16], [false, 1, 1], [false, 2, 3]])
  assert.deepEqual(numbers, numbers.map((_, i) => numbers[0] + i), "each once and in order")

  // The game throws its world away. The next tick brings everything back, and so does a new run.
  const count = () => page.evaluate(() => { advance(1); return ships().length / 8 })
  await page.evaluate(() => document.activeElement.blur())
  await page.evaluate(() => advance(3))
  await page.keyboard.press(ANEW)
  assert.deepEqual([await count(), await count()], [0, 10000])

  // A hidden page keeps only the newest and gets it with its first tick.
  await page.evaluate(() => {
    const hide = value => { Object.defineProperty(document, "hidden", { configurable: true, value }); document.dispatchEvent(new Event("visibilitychange")) }
    hide(true)
    for (let i = 1; i <= 50; i++) { harbor.facts.ships.set(fleet(30, i)); advance(1) }
    compared = 0
    hide(false)
    advance(2)
  })
  assert.deepEqual(await page.evaluate(() => [compared, sum(ships()) === sum(fleet(30, 50).flat())]), [1, true])
  assert.equal(await page.evaluate(() => { try { harbor.facts.ships.set([[1, 2]]) } catch (error) { return error.message + failure.textContent } }), "facts.ships.set needs 8 words in row 0, got 2.Harbor had to stop. facts.ships.set needs 8 words in row 0, got 2.")
  await page.close()

  // A recording goes on where it ended. The adapter knows nothing of what it showed.
  const first = await open(browser, game, link(file))
  await first.evaluate(() => { harbor.facts.ships.set(fleet(500)); advance(2); harbor.facts.ships.set(fleet(500).reverse()); advance(3) })
  await first.keyboard.press(STEERS)
  await first.evaluate(() => advance(2))
  const tape = await saved(first, world.codec), { hash } = replay(world, tape)
  assert.equal(hash, tape.finalHash)
  await first.close()
  const again = new world.codec.Tape(7, 0)
  for (let i = 0; i < tape.length; i++) again.append(...tape.at(i))
  world.reset(7)
  for (let i = 0; i < tape.length; i++) world.tick(...tape.at(i))
  const watch = await open(browser, game, link(await web(game, { tape: again.encode(world.s) })))
  await watch.evaluate(n => advance(n), tape.length)
  assert.equal(await watch.evaluate(() => window.harbor), undefined, "a recording connects nobody")
  assert(await watch.evaluate(() => sum(ships()) === sum(fleet(500).reverse().flat())))
  await watch.keyboard.press(STEERS)
  assert(await watch.evaluate(() => {
    advance(1)
    harbor.facts.ships.set(fleet(500).reverse())
    harbor.facts.tide.set([1, 2])
    advance(1)
    const same = sum(ships()) === sum(fleet(500).reverse().flat())
    harbor.facts.ships.set(fleet(400, 9))
    advance(1)
    return same && sum(ships()) === sum(fleet(400, 9).flat())
  }))
  const child = await saved(watch, world.codec)
  assert.equal(child.at(tape.length + 1)[3].length, 2 + 3, "only the tide was new to a world that held the ships already")
  assert.equal(replay(world, child).hash, child.finalHash)
  await watch.close()
}

/** The rules change under a running game. The world stays, and so does what it holds. */
async function rules(browser, game, source) {
  let receipt = Promise.withResolvers()
  const session = await preview(game.home, { target: "web", seed: 7, open: false, report(target, revision, error) {
    if (error) receipt.reject(Error(error)); else if (target === "web") receipt.resolve()
  } })
  try {
    const page = await open(browser, game, session.url + "&test")
    await page.evaluate(() => { harbor.facts.ships.set(fleet(700)); advance(3) })
    writeFileSync(join(root, game.home, "src/harbor.blood"), source.replace("w.tick += 1", "w.tick += 2"))
    const timer = setTimeout(() => receipt.reject(Error("No reload receipt")), 60000)
    try { await receipt.promise } finally { clearTimeout(timer) }
    assert.deepEqual(await page.evaluate(() => {
      const tick = rendTest.snapshot()[0]
      advance(5)
      const kept = sum(ships()) === sum(fleet(700).flat()), faster = rendTest.snapshot()[0] - tick > 5
      harbor.facts.ships.set(fleet(700).reverse())
      advance(2)
      return [kept, faster, sum(ships()) === sum(fleet(700).reverse().flat())]
    }), [true, true, true])
    await page.close()
  } finally { await session.close() }
}

/** A server that sorts, searches and changes 10,000 rows, behind a line that is late, uneven and breaks. The page may never show
 *  a list that the server did not have, and everything it asks arrives once. */
async function badLine(browser, game, file) {
  const states = [], seen = new Map(), listeners = new Set()
  let ships = Array.from({ length: 10000 }, (_, i) => [i + 1, i * 7919 % 100003, i * 31 & 0xffffff, 0, i << 20 | 0, 5, 6, 7 + i % 3]), doubles = 0, broken = 0
  const say = to => to.write(`retry: 60\ndata: ${JSON.stringify(states.at(-1))}\n\n`)
  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*")
    if (request.method === "GET") {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
      listeners.add(response)
      request.on("close", () => { listeners.delete(response); broken++ })
      return say(response)
    }
    let text = ""
    for await (const part of request) text += part
    const { name, words } = JSON.parse(text)
    if (seen.has(name)) doubles++
    else {
      seen.set(name, words)
      if (seen.size % 5 === 0) return request.socket.destroy() // done, but the page never hears of it
    }
    response.end("ok")
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  const change = () => {
    const i = states.length
    if (i % 4 === 1) ships = ships.toSorted((a, b) => (i % 8 === 1 ? a[1] - b[1] : a[0] - b[0]))
    if (i % 4 === 2) states.push(ships.filter(([id]) => id % 7 === i % 7)) // a search leaves the others out
    else { if (i % 4 === 3) ships = ships.with(i * 37 % 10000, [...ships[i * 37 % 10000]].with(3, i)); states.push(ships) }
    for (const to of listeners) say(to)
  }
  change()
  const way = await line(`http://127.0.0.1:${server.address().port}`, { delay: 60, uneven: 60, cut: 1.1 })
  const page = await open(browser, game, link(file))
  try {
    await page.evaluate(address => {
      new EventSource(address).onmessage = ({ data }) => harbor.facts.ships.set(JSON.parse(data))
      window.shown = []
      let last, busy = false
      const waiting = []
      // The simplest connection there is: one after the other, again until the server has it.
      async function deliver() {
        if (busy) return
        for (busy = true; waiting.length;) {
          const { run, number, words } = waiting[0]
          try { await (await fetch(address, { method: "POST", body: JSON.stringify({ name: run + ":" + number, words: [...words] }), signal: AbortSignal.timeout(400) })).text(); waiting.shift() } catch { await new Promise(done => setTimeout(done, 20)) }
        }
        busy = false
      }
      window.left = () => waiting.length
      window.clock = setInterval(() => {
        advance(1)
        waiting.push(...harbor.asked.splice(0))
        deliver()
        const now = sum(ships())
        if (now !== last) shown.push(last = now)
      }, 16)
    }, way.address)
    for (let i = 0; i < 24; i++) {
      await new Promise(done => setTimeout(done, 250))
      change()
      await page.keyboard.press(STEERS)
    }
    const total = () => page.evaluate(() => { const { shown } = window; return { shown, left: left(), ships: Array.from(ships()) } })
    let end
    for (let i = 0; i < 40; i++) {
      await new Promise(done => setTimeout(done, 150))
      end = await total()
      if (!end.left && end.ships.length === states.at(-1).length * 8) break
    }
    const sum = flat => { let h = 2166136261; for (const word of flat) h = Math.imul(h ^ word, 16777619) >>> 0; return h + flat.length }
    const flat = rows => Uint32Array.from(rows.flat()), real = states.map(rows => sum(flat(rows)))
    const last = flat(states.at(-1)), wrong = last.findIndex((word, i) => word !== end.ships[i])
    assert(wrong < 0 && last.length === end.ships.length, `the last list has ${end.ships.length} words instead of ${last.length}, word ${wrong} is wrong`)
    assert.deepEqual(end.shown.filter(one => !real.includes(one) && one !== sum([])), [], "no list that the server did not have")
    assert(end.shown.length > 8 && broken > 3, `${end.shown.length} lists shown, ${broken} connections broken`)
    const names = [...seen.keys()].map(name => Number(name.split(":")[1]))
    assert.deepEqual(names, names.map((_, i) => i + 1), "every request once and in order")
    assert(names.length >= 20 && doubles >= 4, `${names.length} requests, ${doubles} doubles`)
    console.log(`A bad line broke ${broken} times. ${end.shown.length} whole lists of ${states.length} were shown and none in between. ${names.length} requests arrived once, ${doubles} came twice and were known by their number`)
  } finally {
    await page.close()
    way.close()
    server.closeAllConnections()
    server.close()
  }
}

/** What a list costs in a page. The times are those of `set` and of the whole tick that brings the change, less a quiet one. */
export async function cost({ make, dir }, name) {
  const require = createRequire(import.meta.url), players = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const browser = await players[name].launch(), game = make()
  try {
    const page = await open(browser, game, link(await web(game)))
    for (const rows of [160, 600, 2000, 10000]) {
      const result = await page.evaluate(rows => {
        const { ships: list } = harbor.facts, all = fleet(rows), sorts = [all, all.toSorted((a, b) => a[1] - b[1])]
        const one = [all, all.with(rows >> 1, all[rows >> 1].with(5, 99))], some = [all, all.filter(([id]) => id % 5 === 0)]
        list.set(all); advance(2)
        // The clock of a page is coarse, so time a series. The median of several leaves out a collection of garbage.
        const time = (next, runs = 40) => {
          const took = []
          for (let turn = 0; turn < 9; turn++) {
            const from = performance.now()
            for (let i = 0; i < runs; i++) { next?.(i); advance(1) }
            took.push((performance.now() - from) / runs)
          }
          return took.sort((a, b) => a - b)[4]
        }
        const change = lists => i => list.set(lists[(i + 1) % 2])
        time(change(sorts)) // warm
        const quiet = time(), times = {}
        for (const [name, lists] of Object.entries({ one, sorts, some })) { list.set(lists[0]); advance(2); times[name] = time(change(lists)) - quiet }
        list.set(all); advance(2)
        list.set(sorts[1])
        let ticks = 0
        for (const end = sum(sorts[1].flat()); sum(ships()) !== end; ticks++) advance(1)
        return { ticks, quiet, ...times }
      }, rows)
      const ms = value => value.toFixed(3) + " ms"
      console.log(`${rows} rows: a sorting shows after ${result.ticks} tick. One changed row ${ms(result.one)}, a sorting ${ms(result.sorts)}, a search ${ms(result.some)}, a quiet tick ${ms(result.quiet)}`)
    }
    await page.close()
  } finally { await browser.close() }
}
