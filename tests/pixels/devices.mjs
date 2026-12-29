// node --test tests/pixels/devices.mjs
// ./rend devices must notice when a device plays another game. Each fault here exists only in machine code, so Node plays
// the right game and the device a wrong one. With Playwright it also asks a browser, and under WSL real Windows.
import assert from "node:assert/strict"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { connect as dial } from "node:net"
import { release } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { decodeCourse, encodeCourse, play } from "../../platform/course/course.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { record, replay } from "../../tools/pixels/agent.mjs"
import { factsBatch } from "../../tools/pixels/facts.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { compareDevices, compareLegs, compareRuns, makeCourse, passed, whereIn } from "../../tools/pixels/devices.mjs"
import { sized } from "../../tools/pixels/build.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const { REND_DEVICES = "native,interpreter" } = process.env, chosen = REND_DEVICES.split(",") // such as native,windows,chromium
const machineCode = chosen.filter(device => ["native", "windows", "android", "android-app", "ios-simulator"].includes(device))
const located = ({ device }) => device !== "android-app" // which only sends digests
const wsl = /microsoft/i.test(release()) && existsSync("/mnt/c/Windows/System32/cmd.exe")

/** A game with one line changed. rend.pixels.bgra() is true in machine code and false in a module. */
function edited(name, file, from, to) {
  const text = readFileSync(file, "utf8"), wrong = text.replace(from, to)
  assert.notEqual(wrong, text, "the edit must fit the game")
  return () => ({ ...readGame(name), edits: new Map([[file, wrong]]) })
}
const quiver = (from, to) => edited("quiver", "examples/quiver/src/quiver.blood", from, to)
const foxfire = (from, to) => edited("foxfire", "examples/foxfire/src/trail.blood", from, to)
const planted = { skip: !machineCode.length && "faults are planted in machine code. Add native, windows, android, android-app or ios-simulator to REND_DEVICES" }
const clamp = "w.points = std.num.min(w.points, MOST)\n"

test("a course comes back from its bytes and covers every policy", async () => {
  const project = await sized(readGame("foxfire")), legs = await makeCourse(project, 10000)
  const { legs: read, ticks, words } = decodeCourse(encodeCourse(legs, { report: 1000, words: project.words }))
  assert.deepEqual(read, legs)
  assert.equal(ticks, 10000)
  assert.equal(words, project.words)
  assert.ok(legs.length > project.policies.length, `${legs.length} legs`)
  assert.deepEqual(await makeCourse(project, 10000), legs, "the course is the same every time")
})

test("the report names the part and the ticks between which it changed", () => {
  const run = (...rows) => ({ ticks: rows.length * 1000, checkpoints: rows.map((row, i) => [(i + 1) * 1000, ...row]) })
  const right = run(["a", "b", "c"], ["d", "e", "f"])
  assert.equal(compareRuns(right, run(["a", "b", "c"], ["d", "e", "f"])), undefined)
  assert.deepEqual(compareRuns(right, run(["a", "b", "c"], ["d", "x", "f"])), { parts: ["picture"], after: 1000, before: 2000 })
  assert.deepEqual(compareRuns(right, run(["x", "b", "x"], ["d", "e", "f"])), { parts: ["world", "session"], after: 0, before: 1000 })
  assert.deepEqual(compareRuns(right, run(["a", "b", "c"])).parts, ["length"])
})

/** The digests of a made-up machine whose world, session and picture `spoil` may change at a tick. */
function fake(ticks, spoil = () => {}, every = 10) {
  const s = new Uint32Array(4), output = new Uint32Array(2), picture = new Uint32Array(3)
  let tick = 0
  const world = { s, output, reset() {}, tick() { tick++; s.fill(tick); output.fill(1); spoil(tick, { s, output }) }, frame() { picture.fill(tick); spoil(tick, { picture }); return picture } }
  return play(world, { ticks, report: 1000, words: 4, legs: [{ seed: 1, profile: 0, version: 1, every, runs: [[0, 0, 0, ticks]] }] })
}

test("no difference can hide, not in a top bit and not behind the last full thousand", async () => {
  const right = await fake(2000), top = 0x80000000
  assert.equal(compareRuns(right, await fake(2000)), undefined)
  for (const [part, at] of [["s", 0], ["s", 3], ["output", 1], ["picture", 2]]) for (const bit of [1, 1 << 15, top]) {
    const wrong = await fake(2000, (tick, parts) => { if (parts[part]) parts[part][at] ^= bit })
    assert.deepEqual(compareRuns(right, wrong)?.parts, [{ s: "world", output: "session", picture: "picture" }[part]], `${part} ${bit}`)
  }
  const short = await fake(1999)
  assert.equal(short.checkpoints.at(-1)[0], 1999)
  assert.deepEqual(compareRuns(short, await fake(1999, (tick, { s }) => { if (s && tick === 1999) s[0]++ })), { parts: ["world"], after: 1000, before: 1999 })
  assert.throws(() => compareRuns(right, { ticks: 2000, checkpoints: [[1000], [2000]] }), /no digests/)
})

test("a picture that changes the world is found, and the flag that waits for one is not", async () => {
  const legs = [10, 0, 1].map(every => ({ seed: 1, every, source: 0 }))
  const ends = async spoil => (await Promise.all(legs.map(({ every }) => fake(200, spoil, every)))).flatMap(run => run.ends)
  // As in the engine, a tick asks for a picture with bit 8 of the first word and drawing clears it.
  let waits = 0
  const flag = await Promise.all(legs.map(({ every }) => {
    waits = 0
    return fake(200, (tick, { output, picture }) => { if (picture) waits = 0; else output[0] = 1 | waits; waits = picture ? 0 : 8 }, every)
  }))
  assert.equal(compareLegs(legs, flag.flatMap(run => run.ends)), undefined)
  assert.equal(compareLegs(legs, await ends(() => {})), undefined)
  // Drawing leaves a mark in the next world, or in the next words for a player.
  for (const part of ["s", "output"]) {
    const spoiled = await Promise.all(legs.map(({ every }) => { let drawn = 0; return fake(200, (tick, parts) => { if (parts.picture) drawn++; else parts[part][1] += drawn }, every) }))
    assert.match(compareLegs(legs, spoiled.flatMap(run => run.ends)), /seed 1, drawing nothing, are not those of seed 1, drawing every 10 ticks\. A picture must only read the world/)
  }
  // A recording also has to end as it says.
  const [[hash]] = await ends(() => {}), taped = promised => legs.map(leg => ({ ...leg, file: "a.tape", promised }))
  assert.equal(compareLegs(taped(hash), await ends(() => {})), undefined)
  assert.match(compareLegs(taped((hash ^ 1) >>> 0), await ends(() => {})), /a\.tape ends in world hash \d+, and the recording names \d+/)
})

test("a tick of the course has a leg and an input", () => {
  const first = { runs: [[1, 0, 0, 3], [0, 5, 6, 2]] }, second = { runs: [[8, 0, 0, 4]] }
  assert.deepEqual(whereIn([first, second], 1), { leg: first, input: 0, keys: 1, x: 0, y: 0 })
  assert.deepEqual(whereIn([first, second], 4), { leg: first, input: 3, keys: 0, x: 5, y: 6 })
  assert.deepEqual(whereIn([first, second], 6), { leg: second, input: 0, keys: 8, x: 0, y: 0 })
  assert.deepEqual(whereIn([first, second], 9), { leg: second, input: 3, keys: 8, x: 0, y: 0 })
})

test("a command passes only when every device that ran agrees", () => {
  const same = { same: true }, skipped = { skipped: "no phone" }
  assert.equal(passed({ results: [same, skipped], broken: [] }, true), true)
  assert.equal(passed({ results: [same], broken: [{ game: "targets" }] }, false), true)
  for (const [results, broken] of [[[same], [{ game: "targets" }]], [[], []], [[skipped], []], [[same, { same: false }], []], [[same, { error: "stopped" }], []]]) {
    assert.equal(passed({ results, broken }, true), false)
  }
})

test("two phones on the page both count, and neither a bad address nor a lost connection ends the command", async () => {
  const said = [], { error } = console
  let address
  const opened = new Promise(done => { console.error = text => { address = text.match(/http\S+/)?.[0]; done() } })
  const waiting = compareDevices(["quiver", "foxfire"], ["page"], { ticks: 1000, report: entry => said.push(entry) })
  await opened.finally(() => { console.error = error })
  const { hostname, port } = new URL(address)
  const lose = text => new Promise(done => {
    const socket = dial(Number(port), hostname, () => socket.write(text, () => setTimeout(() => socket.destroy(), 100)))
    socket.on("error", () => {}).on("close", done)
  })
  await lose("GET // HTTP/1.1\r\nHost: any\r\n\r\n")
  await lose('POST /any/quiver/result HTTP/1.1\r\nHost: any\r\nContent-Length: 500\r\n\r\n{"tick')
  const get = async path => { const reply = await fetch(address + "any/" + path); assert.equal(reply.status, 200, path); return reply }
  const visits = [], right = {}
  for (const _ of [1, 2]) visits.push((await (await get("")).text()).match(/visit: "(\w+)"/)[1])
  assert.notEqual(...visits)
  for (const name of ["quiver", "foxfire"]) {
    const project = await (await get(name + "/settings")).json(), art = new Uint8Array(await (await get(name + "/art")).arrayBuffer())
    const { fromModule } = await import("../../tools/pixels/machine.mjs")
    const world = await fromModule({ ...readGame(name), ...project }, await (await get(name + "/game.wasm")).arrayBuffer(), { art: art.length ? art : undefined, visual: true, interactive: true })
    right[name] = await play(world, decodeCourse(new Uint8Array(await (await get(name + "/course")).arrayBuffer())))
  }
  const answer = async (visit, name, result) => (await fetch(`${address}any/${name}/result`, { method: "POST", headers: { "user-agent": "phone " + visit }, body: JSON.stringify({ ...result, visit }) })).text()
  assert.equal(await answer(visits[0], "quiver", { ticks: 1000 }), "Refused.")
  assert.equal(await answer(visits[0], "quiver", right.quiver), "the same in every tick")
  const wrong = structuredClone(right.quiver)
  wrong.checkpoints[0][1] = "00000000"
  assert.equal(await answer(visits[1], "quiver", wrong), "not the same")
  assert.equal(await answer(visits[0], "foxfire", right.foxfire), "the same in every tick")
  const { results } = await waiting
  assert.deepEqual(results.map(({ game, same, agent }) => [game, same, agent]), [["quiver", true, "phone " + visits[0]], ["quiver", false, "phone " + visits[1]], ["foxfire", true, "phone " + visits[0]]])
  assert.deepEqual(said, results)
})

test("two unchanged games agree everywhere", async () => {
  const { results, broken } = await compareDevices(["quiver", "foxfire"], chosen, { ticks: 3000 })
  assert.deepEqual(broken, [])
  assert.equal(results.length, 2 * chosen.length)
  for (const result of results) assert.equal(result.same, true, JSON.stringify(result))
})

test("one wrong number is found, with its tick and its field", planted, async () => {
  const words = await compareDevices(["quiver"], machineCode, { ticks: 2000,
    read: quiver("s[AGE] += 1\n", "s[AGE] += if rend.pixels.bgra() && s[AGE] == 40 { 2 } else { 1 }\n") })
  const typed = await compareDevices(["foxfire"], machineCode, { ticks: 2000,
    read: foxfire(clamp, clamp + "        if rend.pixels.bgra() && w.distance > 5000 && w.points < MOST { w.points += 1 }\n") })
  assert.equal(words.results.length + typed.results.length, 2 * machineCode.length)
  for (const result of [...words.results, ...typed.results]) assert.equal(result.same, false, JSON.stringify(result))
  for (const { first, differs } of words.results.filter(located)) {
    assert.deepEqual([first.tick, differs.parts.includes("world")], [41, true])
    assert.equal(first.there, first.here + 1)
  }
  for (const { first } of typed.results.filter(located)) assert.ok(first.field === "points" || first.field === "record", JSON.stringify(first))
})

test("a wrong picture is found although the world is right", planted, async () => {
  const read = edited("quiver", "examples/quiver/src/view.blood", "    hud(s, mut pixels)\n", "    hud(s, mut pixels)\n    if rend.pixels.bgra() { pixels[7] = pixels[7] ^ 0x80000000 }\n")
  const { results } = await compareDevices(["quiver"], machineCode, { ticks: 1000, read })
  assert.equal(results.length, machineCode.length)
  for (const { same, differs, error } of results) assert.deepEqual([same, differs?.parts, error], [false, ["picture"], undefined])
})

test("a game that stops on the device fails and says why", planted, async () => {
  const { results } = await compareDevices(["quiver"], machineCode, { ticks: 1000,
    read: quiver("s[AGE] += 1\n", "s[AGE] += if rend.pixels.bgra() && s[AGE] == 40 { 1 / (s[AGE] - 40) } else { 1 }\n") })
  assert.equal(results.length, machineCode.length)
  for (const { same, error } of results) {
    assert.notEqual(same, true)
    assert.match(error, /game trapped: .*(zero|divi)/i)
  }
})

test("Windows is not claimed where it cannot run", { skip: wsl || process.platform === "win32" || !chosen.includes("windows") }, async () => {
  const { results: [result] } = await compareDevices(["quiver"], ["windows"], { ticks: 1000 })
  assert.match(result.skipped, /only Windows can run it/)
  assert.equal(result.same, undefined)
})

/** Walk with a server that says how the wind blows, in a folder of its own, and a recording of it. The first message is the size of
 *  the screen. In input 2 both pictures arrive together with a fact, and later more of them do. */
async function dock(t) {
  mkdirSync(".rend/qa", { recursive: true })
  const dir = mkdtempSync(join(process.cwd(), ".rend/qa/devices-")), home = join(dir, "walk"), file = join(dir, "dock.walk")
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync("tests/games/walk", home, { recursive: true })
  const settings = JSON.parse(readFileSync(join(home, "export.json"))), rules = join(home, "src/walk.blood"), source = readFileSync(rules, "utf8")
  Object.assign(settings, { screen: { min: [128, 64], max: [256, 128] }, messages: { words: 4, queue: 2, requests: 2, facts: { wind: { words: 1 } } } })
  writeFileSync(join(home, "export.json"), JSON.stringify(settings))
  const text = source.replace("ready: [u32; 2] = [0; 2]\n", "ready: [u32; 2] = [0; 2],\n    blown: u32 = 0,\n    server: rend.Server = rend.Server.new()\n")
    .replace("    fn picture(", `    fn server(mut w: Self, part: u32, mut words: [u32]) -> u32 { w.server.pass(part, mut words) }
    fn told(mut w: Self, fact: u32) { w.blown = w.blown * 31 + w.server.fact(fact)[0] + w.arrivals }
    fn picture(`).replace("        w.tick += 1\n", "        w.tick += 1\n        if w.tick % 80 == 5 { let _ = w.server.ask([w.tick, w.blown]) }\n")
  assert.equal(text.split("server").length, 6)
  writeFileSync(rules, text)
  const world = await machine(readGame(home))
  // Opening shows this size, and input 0 repeats it in the file.
  const first = Uint32Array.of(1, 6, 200, 100, 0, 0, 0, 0)
  const run = record(world, { seed: 5, profile: 0, first }, tick => {
    if (tick === 300) return
    return [tick % 80 === 0 ? 1 : 0, 0, 0, tick === 0 ? first : tick % 80 === 2 ? factsBatch(world, { wind: [7 + tick] }) : undefined]
  })
  writeFileSync(file, run.bytes)
  return { home, file, run, world, text }
}

test("a recording with its screen, pictures and facts plays the same everywhere, however often it is drawn", async t => {
  const { home, file, run, world, text } = await dock(t), tape = world.codec.openTape(run.bytes)
  const kinds = batch => { const list = []; for (let at = 0; at < batch.length; at += 2 + batch[at + 1]) list.push([batch[at], batch[at + 1]]); return list }
  assert.deepEqual(kinds(tape.at(2)[3]).map(([kind]) => kind).sort(), [4, 6], "one fact")
  assert.equal(kinds(tape.at(2)[3]).find(([kind]) => kind === 4)[1], 4, "and two pictures in one tick")
  assert.ok(tape.first?.length)
  assert.equal(replay(world, tape).hash, run.hash)
  const read = () => readGame(home)
  const { games: [game], results, broken } = await compareDevices(["dock"], chosen, { read, recordings: [file], draw: [10, 0, 1, 7] })
  assert.deepEqual(broken, [])
  assert.equal(results.length, chosen.length)
  for (const result of results) assert.equal(result.same, true, JSON.stringify(result))
  assert.deepEqual(game.legs.map(leg => [leg.every, leg.hash]), [10, 0, 1, 7].map(every => [every, run.hash]))
  assert.match((await compareDevices(["dock"], chosen, { read })).broken[0].error, /only a recording has some\. Add --recording FILE/)
  // The hash and checksum of this file fit each other, but no run ends in that world.
  const lying = Uint8Array.from(run.bytes), other = join(home, "../lying.walk")
  const words = new Uint32Array(lying.buffer)
  words[4] ^= 1
  words[5] = 0
  words[5] = world.codec.worldHash(words)
  writeFileSync(other, lying)
  const refused = await compareDevices(["dock"], chosen, { read, recordings: [other] })
  assert.deepEqual([refused.results.length, passed(refused, true)], [0, false])
  assert.match(refused.broken[0].error, /lying\.walk ends in world hash \d+, and the recording names \d+/)
  // Machine code that hears one of the facts wrong is caught at the input that carried it.
  if (!machineCode.length) return
  const wrong = text.replace("w.blown * 31 +", "w.blown * (if rend.pixels.bgra() && w.tick > 100 { 30 } else { 31 }) +")
  assert.notEqual(wrong, text)
  writeFileSync(join(home, "src/walk.blood"), wrong)
  const bad = await compareDevices(["dock"], machineCode, { read, recordings: [file], draw: [0, 7] })
  assert.equal(bad.results.length, machineCode.length)
  for (const { device, same, first, input, command } of bad.results) {
    assert.equal(same, false)
    if (!located({ device })) continue
    assert.deepEqual([first.tick, first.field, input.tick, input.names], [163, "blown", 162, "none"])
    assert.equal(command, `./rend devices dock --on ${device} --recording ${file} --draw 0`)
  }
})
