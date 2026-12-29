// node --test tests/pixels/devices.mjs
// ./rend devices must notice when a device plays another game. Each fault here exists only in machine code, so Node plays
// the right game and the device a wrong one. With Playwright it also asks a browser, and under WSL real Windows.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { connect as dial } from "node:net"
import { release, tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { decodeCourse, encodeCourse, play } from "../../platform/course/course.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { compareDevices, compareRuns, makeCourse, passed } from "../../tools/pixels/devices.mjs"
import { library, sized } from "../../tools/pixels/build.mjs"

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
  const { legs: read, ticks, words } = decodeCourse(encodeCourse(legs, { every: 10, report: 1000, words: project.words }))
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
function fake(ticks, spoil = () => {}) {
  const s = new Uint32Array(4), output = new Uint32Array(2), picture = new Uint32Array(3)
  let tick = 0
  const world = { s, output, reset() {}, tick() { tick++; s.fill(tick); output.fill(1); spoil(tick, { s, output }) }, frame() { picture.fill(tick); spoil(tick, { picture }); return picture } }
  return play(world, { ticks, every: 10, report: 1000, words: 4, legs: [{ seed: 1, profile: 0, version: 1, runs: [[0, 0, 0, ticks]] }] })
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

// Linking the library alone misses runtime functions the player calls after a trap.
// Use the actual adapter even on a Mac with no phone connected or simulator running.
if (process.platform === "darwin") for (const [sdk, target] of [
  ["iphoneos", "ios-arm64"],
  ["iphonesimulator", "ios-simulator-arm64"],
]) {
  test(`the ${sdk} library links with the native player`, async t => {
    if (spawnSync("xcrun", ["--sdk", sdk, "--show-sdk-path"]).status !== 0) return t.skip("Install the " + sdk + " SDK")
    const minimum = execFileSync("plutil", ["-extract", "MinimumOSVersion", "raw", "-o", "-", "platform/course/ios/Info.plist"], { encoding: "utf8" }).trim()
    const triple = "arm64-apple-ios" + minimum + (sdk === "iphonesimulator" ? "-simulator" : "")
    const lib = await library(await sized(readGame("particles")), target)
    const dir = mkdtempSync(join(tmpdir(), "rend-link-"))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    execFileSync("xcrun", ["--sdk", sdk, "clang", "-target", triple, "-Wl,-fatal_warnings", "-dynamiclib", "-DREND_NATIVE",
      "-I", lib, "-I", "platform/desktop",
      "platform/portable/native.c", join(lib, "game.a"), "-o", join(dir, "player.dylib")])
  })
}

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
