// node --test tests/pixels/runs.mjs
// Runs that people play on a page of ./rend share. A page can send anything, so nothing unchecked may be kept, and a kept
// run must replay as it was played, even after the rules have changed. tests/pixels/share.mjs plays in a browser.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"
import { readGame } from "../../tools/export/project.mjs"
import { playtest } from "../../tools/pixels/agent.mjs"
import { wasm } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { describe, describeAll, keep, overview, readRuns, rounds, visitName } from "../../tools/pixels/runs.mjs"
import { share } from "../../tools/pixels/share.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const home = mkdtempSync(join(tmpdir(), "rend-runs-")), rulesFile = "examples/quiver/src/quiver.blood"
after(() => rmSync(home, { recursive: true, force: true }))
const quiver = readGame("quiver"), world = await machine(quiver)
const easy = { ...quiver, edits: new Map([[rulesFile, readFileSync(rulesFile, "utf8").replace("s[DRAW] += 1\n", "s[DRAW] += 2\n")]]) }
assert.notEqual(easy.edits.get(rulesFile), readFileSync(rulesFile, "utf8"), "the edit must fit the game")
const rulesOf = async project => basename(dirname(await wasm(project, true)))
const rules = await rulesOf(quiver), changed = await rulesOf(easy)
const run = (options, from = world) => playtest(from, options)
const visit = visitName(new Date(Date.UTC(2026, 11, 26, 9, 5, 7)), "ab12cd34")
const first = run({ seed: 2, policy: 0 })
const sent = (more = {}, bytes = first.bytes) => ({ visit, run: 1, copy: 1, rules, player: "0123abcd", over: false, left: false, began: 1500, last: 9000, marks: [],
  tape: Buffer.from(bytes).toString("base64"), screen: { width: 844, height: 390, touch: true }, ...more })
let folders = 0
const fresh = () => join(home, String(folders++))

test("a page cannot make the computer keep something else", () => {
  const to = fresh(), broken = Buffer.from(first.bytes)
  broken[20] ^= 1
  for (const [what, value] of Object.entries({
    "nothing": null, "a list": [], "a path": sent({ visit: "../../x" }), "a longer visit": sent({ visit: visit + "/../../x" }), "a run with a path": sent({ run: "1/../../x" }),
    "a negative run": sent({ run: -1 }), "rules with a path": sent({ rules: "../" + rules.slice(3) }), "an odd player": sent({ player: "Ana Perez" }),
    "a changed recording": sent({ tape: broken.toString("base64") }), "no recording": sent({ tape: "" }), "another kind of recording": sent({ tape: Buffer.from("hello").toString("base64") }),
    "a word of its own": sent({ marks: [{ at: 1, says: "<b>" }] }), "an endless text": sent({ marks: [{ at: 1, says: "Dull", text: "x".repeat(201) }] }),
    "too many marks": sent({ marks: Array(201).fill({ at: 1, says: "Dull" }) }), "a time before the page": sent({ began: -5 }), "no screen": sent({ screen: undefined }),
  })) assert.throws(() => keep(quiver, value, to), undefined, what)
  assert.equal(existsSync(to), false)
})

test("a run grows with its copies and an old copy changes nothing", () => {
  const to = fresh(), half = run({ seed: 2, policy: 0, limit: 40 })
  assert.equal(keep(quiver, sent({ copy: 1 }, half.bytes), to).inputs, 40)
  assert.equal(keep(quiver, sent({ copy: 3, left: true, extra: "ignored" }), to).inputs, first.inputs)
  assert.equal(keep(quiver, sent({ copy: 2 }, half.bytes), to), null)
  assert.deepEqual(readdirSync(to).sort(), [`${visit}-1.json`, `${visit}-1.qvr`])
  assert.deepEqual(readFileSync(join(to, `${visit}-1.qvr`)), Buffer.from(first.bytes))
  const note = JSON.parse(readFileSync(join(to, `${visit}-1.json`), "utf8"))
  assert.deepEqual([note.inputs, note.left, note.extra], [first.inputs, true, undefined])
})

test("the report says what happened, under the rules of each run", async () => {
  const to = fresh(), other = await machine(easy), later = visitName(new Date(Date.UTC(2026, 11, 26, 10, 0, 0)), "cd34ef56")
  const old = run({ seed: 3, policy: 1 }, other), short = run({ seed: 4, policy: 0, limit: 30 })
  assert.notEqual(old.hash, run({ seed: 3, policy: 1 }).hash, "the edit must change this run")
  keep(quiver, sent({ rules: changed, visit, run: 1, began: 1000, last: 5000, marks: [{ at: 20, says: "Fun" }] }, old.bytes), to)
  keep(quiver, sent({ visit, run: 2, began: 6300, last: 9000, left: true }), to)
  keep(quiver, sent({ visit: later, player: "ffff0000", run: 1, left: true, marks: [{ at: 25, says: "Dull", text: "nothing \u001b[31mhappens" }], screen: { width: 1280, height: 720, touch: false } }, short.bytes), to)
  const report = await readRuns(quiver, { from: to }), [one, two, three] = report.runs
  assert.deepEqual([report.kept, report.browsers, report.visits], [3, 2, 2])
  assert.deepEqual([one, two, three].map(({ outcome, verified, current, device }) => [outcome, verified, current, device]),
    [[old.outcome, true, false, "touch"], [first.outcome, true, true, "touch"], ["running", true, true, "keys"]])
  assert.deepEqual([one.metrics, two.metrics, three.metrics], [old.metrics, first.metrics, short.metrics])
  assert.deepEqual([one.again, one.left, two.again, two.left], [1.3, false, undefined, true])
  assert.equal(two.started, "2026-12-26T09:05:13.300Z")
  assert.deepEqual(two.ends.map(({ from, ...end }) => end), [{ at: first.inputs, outcome: first.outcome, metrics: first.metrics }])

  assert.deepEqual(report.look.map(({ run, what }) => [run, what.split(" ")[0]]).slice(0, 3), [[3, "Dull"], [1, "Fun"], [3, "left"]])
  assert.match(report.look[0].command, /^\.\/rend replay quiver \S+\.qvr --sheet \S+-25\.png --at 0,25,30$/)
  assert.match(report.look[1].command, new RegExp(` --rules ${changed.slice(0, 12)} --sheet `))
  assert.equal(new Set(report.look.map(({ command }) => command)).size, report.look.length)
  const text = describe(report)
  assert.match(text, /3 runs, 2 browsers, 2 visits/)
  assert.match(text, /again after 1\.3 s/)
  assert.match(text, /left before an end/)
  assert.match(text, /Dull at 0\.4 s: nothing  \[31mhappens/, "a note cannot control the terminal")
  assert.doesNotMatch(text, /score/i)
  assert.deepEqual((await readRuns(quiver, { from: to, last: 1 })).runs.map(({ visit }) => visit), [later])

  assert.deepEqual(overview([quiver], () => to).map(({ last, seconds, ...rest }) => rest), [{ game: "quiver", runs: 3, browsers: 2, visits: 2, marks: 2, stopped: 0 }])
  assert.match(describeAll(overview([quiver], () => to)), /^quiver +3 runs .*2 marks/)
  assert.match(describeAll([]), /Nobody/)
  assert.match(describe(await readRuns(quiver, { from: fresh() })), /Nobody has played quiver/)
})

test("a round is one end, and waiting before the first key is no play", () => {
  // A world that gives these outcomes, one after each input.
  const play = (outcomes, keys) => {
    let tick = 0
    const fake = { project: { controls: { point: 2 } }, s: null, reset() {}, tick() { tick++ }, outcome: () => outcomes[tick - 1], observe: () => ({ tick }), codec: { worldHash: () => 7 } }
    return rounds(fake, { length: outcomes.length, finalHash: 7, at: tick => [keys[tick] ?? 0, 0, 0] })
  }
  const [r, w, l] = ["running", "win", "loss"], short = ({ idle, ends, outcome }) => [idle, ends.map(({ from, at, outcome }) => [from, at, outcome]), outcome]
  assert.deepEqual(short(play([r, r, r, r, l], [0, 2, 1])), [2, [[2, 5, l]], l], "a pointer that moves presses nothing")
  assert.deepEqual(short(play([r, w, w, l, l, r, r, l], [1, 0, 0, 0, 0, 1])), [0, [[0, 4, l], [5, 8, l]], l], "a won round that is lost later is one")
  assert.deepEqual(short(play([r, r, r], [])), [3, [], r])
})

test("opening the page again is another run and not the end", async () => {
  const to = fresh(), at = (minute, name) => visitName(new Date(Date.UTC(2026, 11, 26, 9, minute, 0)), name)
  const add = (visit, more) => keep(quiver, sent({ visit, left: true, began: 2000, last: 12000, ...more }), to)
  // Two pages of one second keep their order, whatever their random part.
  assert.ok(visitName(new Date(1500000000001), "ffffffff") < visitName(new Date(1500000000002), "00000000"))
  add(at(0, "00000001"))
  add(at(1, "00000002"))
  add(at(2, "00000003"), { player: "ffff0000" })
  add(at(50, "00000004"))
  const report = await readRuns(quiver, { from: to }), text = describe(report)
  assert.deepEqual(report.runs.map(({ again, back }) => [again, back]), [[50, undefined], [undefined, 2930], [undefined, undefined], [undefined, undefined]])
  assert.match(text, /again after 50 s[^]*back after 49 min[^]*then left/)
  assert.deepEqual(report.look.filter(({ what }) => /stopped playing/.test(what)).map(({ run }) => run), [4, 3, 2])
})

test("earlier rules may have measured something else", async () => {
  const to = fresh(), older = { ...quiver, metrics: { points: "sum", ...quiver.metrics } }
  keep(older, sent({ marks: [{ at: 9, says: "Unfair", practice: true }] }), to)
  const { runs: [only], look } = await readRuns(quiver, { from: to })
  assert.deepEqual([only.verified, only.outcome, only.metrics], [true, first.outcome, {}])
  assert.match(describe(await readRuns(quiver, { from: to })), /Unfair in practice\n/)
  assert.ok(look.every(({ what }) => !/Unfair/.test(what)), "no picture of the run shows the practice")
})

test("a run whose rules are gone is still listed", async () => {
  const to = fresh()
  keep(quiver, sent({ rules: "0".repeat(24) }), to)
  const report = await readRuns(quiver, { from: to })
  assert.match(describe(report), /cannot be replayed .*\n.*No build of quiver/)
  assert.deepEqual(report.look, [])
})

test("the server answers its own pages and nobody else", async () => {
  const to = fresh(), said = []
  let builds = 0, fails = false
  const server = await share(["quiver", "driftline"], { to: () => to, report: text => said.push(text), build: async name => {
    builds++
    if (name === "driftline" || fails) throw Error("does not compile")
    return { project: quiver, rules, html: "<p>game</p>" }
  } })
  try {
    await server.ready
    const { hostname, port } = new URL(server.url), own = { origin: server.url, "content-type": "application/json" }
    const ask = (path, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
      const call = request({ hostname, port, path, method, headers }, async response => {
        let text = ""
        for await (const chunk of response) text += chunk
        resolve({ status: response.statusCode, text, headers: response.headers })
      }).on("error", reject)
      call.end(body)
    })
    assert.deepEqual(server.offered(), ["quiver"])
    const list = await ask("/")
    assert.match(list.text, /href="\/quiver\/"/)
    assert.doesNotMatch(list.text, /driftline/, "a game that does not build is not offered")
    assert.match(list.headers["content-security-policy"], /default-src 'none'/)

    const page = await ask("/quiver/"), info = JSON.parse(page.text.match(/id="playtest">(.*)<\/script>/)[1])
    assert.deepEqual([info.game, info.rules], ["quiver", rules])
    assert.equal(builds, 3, "a page is as new as the source")
    assert.notEqual(JSON.parse((await ask("/quiver/")).text.match(/id="playtest">(.*)<\/script>/)[1]).visit, info.visit)
    fails = true
    assert.equal((await ask("/quiver/")).status, 200, "a broken edit leaves the last page")
    assert.equal((await ask("/driftline/")).status, 503)

    const body = JSON.stringify(sent({ visit: info.visit, pass: info.pass, over: true, marks: [{ at: 1, says: "Fun", text: "olé" }] }))
    const post = (headers, text = body, path = "/quiver/run") => ask(path, { method: "POST", headers, body: text }).then(({ status }) => status)
    assert.equal(await post({ "content-type": "application/json" }), 403, "no origin")
    assert.equal(await post({ ...own, origin: "http://elsewhere.test" }), 403)
    assert.equal(await post({ ...own, host: "elsewhere.test" }), 403)
    assert.equal(await post({ ...own, "content-type": "text/plain" }), 403)
    assert.equal(await post(own, "{"), 400)
    assert.equal(await post(own, JSON.stringify(sent({ visit: "x", pass: info.pass }))), 400)
    assert.equal(await post(own, JSON.stringify(sent({ visit: info.visit }))), 400, "no pass")
    assert.equal(await post(own, JSON.stringify(sent({ pass: info.pass }))), 400, "the pass of another visit")
    assert.equal(await post(own, JSON.stringify(sent({ visit: info.visit, pass: "é".repeat(64) }))), 400)
    assert.equal(await post(own, "x".repeat((6 << 20) + 1)).catch(() => 413), 413)
    assert.equal(await post(own, body, "/riftfall/run"), 404)
    for (const path of ["/../../package.json", "/quiver/other", "/quiver", "/export.json", "//"]) assert.equal((await ask(path)).status, 404, path)
    assert.equal(existsSync(to), false, "nothing was kept so far")
    await new Promise(resolve => { // hangs up halfway
      const call = request({ hostname, port, path: "/quiver/run", method: "POST", headers: { ...own, "content-length": 1000 } }).on("error", resolve)
      call.write("{", () => call.destroy())
      call.on("close", resolve)
    })
    // The two bytes of é in two packets.
    const bytes = Buffer.from(body), cut = bytes.indexOf("é") + 1
    assert.equal(await new Promise((resolve, reject) => {
      const call = request({ hostname, port, path: "/quiver/run", method: "POST", headers: own }, response => { response.resume(); resolve(response.statusCode) }).on("error", reject)
      call.setNoDelay(true)
      call.write(bytes.subarray(0, cut), () => setTimeout(() => call.end(bytes.subarray(cut)), 60))
    }), 200)
    assert.equal(JSON.parse(readFileSync(join(to, `${info.visit}-1.json`), "utf8")).marks[0].text, "olé")
    assert.ok(!said.some(text => /at .*:\d+:\d+/.test(text)), "no stack trace")
    assert.deepEqual(readdirSync(to).sort(), [`${info.visit}-1.json`, `${info.visit}-1.qvr`])
    assert.ok(said.some(text => text.includes(`${info.visit} run 1`)))
  } finally { await server.close() }
})
