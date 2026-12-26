// node --test tests/pixels/devices.mjs
// ./rend devices must notice when a device plays another game. Each fault here exists only in machine code, so Node plays
// the right game and the device a wrong one. With Playwright it also asks a browser, and under WSL real Windows.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { release } from "node:os"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { decodeCourse, encodeCourse } from "../../platform/course/course.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { compareDevices, compareRuns, makeCourse } from "../../tools/pixels/devices.mjs"
import { sized } from "../../tools/pixels/build.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const { REND_DEVICES = "native,interpreter" } = process.env, chosen = REND_DEVICES.split(",") // such as native,windows,chromium
const machineCode = chosen.filter(device => ["native", "windows"].includes(device))
const wsl = /microsoft/i.test(release()) && existsSync("/mnt/c/Windows/System32/cmd.exe")

/** A game with one line changed. rend.pixels.bgra() is true in machine code and false in a module. */
function edited(name, file, from, to) {
  const text = readFileSync(file, "utf8"), wrong = text.replace(from, to)
  assert.notEqual(wrong, text, "the edit must fit the game")
  return () => ({ ...readGame(name), edits: new Map([[file, wrong]]) })
}
const quiver = (from, to) => edited("quiver", "examples/quiver/src/quiver.blood", from, to)
const foxfire = (from, to) => edited("foxfire", "examples/foxfire/src/trail.blood", from, to)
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

test("two unchanged games agree everywhere", async () => {
  const { results, broken } = await compareDevices(["quiver", "foxfire"], chosen, { ticks: 3000 })
  assert.deepEqual(broken, [])
  assert.equal(results.length, 2 * chosen.length)
  for (const result of results) assert.equal(result.same, true, JSON.stringify(result))
})

test("one wrong number is found, with its tick and its field", async () => {
  const words = await compareDevices(["quiver"], machineCode, { ticks: 2000,
    read: quiver("s[AGE] += 1\n", "s[AGE] += if rend.pixels.bgra() && s[AGE] == 40 { 2 } else { 1 }\n") })
  const typed = await compareDevices(["foxfire"], machineCode, { ticks: 2000,
    read: foxfire(clamp, clamp + "        if rend.pixels.bgra() && w.distance > 5000 && w.points < MOST { w.points += 1 }\n") })
  for (const result of [...words.results, ...typed.results]) assert.equal(result.same, false, JSON.stringify(result))
  for (const { first, differs } of words.results) {
    assert.deepEqual([first.tick, differs.parts.includes("world")], [41, true])
    assert.equal(first.there, first.here + 1)
  }
  for (const { first } of typed.results) assert.ok(first.field === "points" || first.field === "record", JSON.stringify(first))
})

test("a wrong picture is found although the world is right", async () => {
  const read = edited("quiver", "examples/quiver/src/view.blood", "    hud(s, mut pixels)\n", "    hud(s, mut pixels)\n    if rend.pixels.bgra() { pixels[7] = pixels[7] ^ 1 }\n")
  const { results } = await compareDevices(["quiver"], machineCode, { ticks: 1000, read })
  for (const { same, differs, error } of results) assert.deepEqual([same, differs?.parts, error], [false, ["picture"], undefined])
})

test("a game that stops on the device fails and says why", async () => {
  const { results } = await compareDevices(["quiver"], machineCode, { ticks: 1000,
    read: quiver("s[AGE] += 1\n", "s[AGE] += if rend.pixels.bgra() && s[AGE] == 40 { 1 / (s[AGE] - 40) } else { 1 }\n") })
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
