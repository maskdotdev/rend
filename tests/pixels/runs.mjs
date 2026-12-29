// node --test tests/pixels/runs.mjs
// Runs that people play on a page of ./rend share. A page can send anything, so nothing unchecked may be kept, and a kept
// run must replay as it was played, even after the rules have changed. Everything here goes through the two real commands.
// tests/pixels/share.mjs plays in a browser.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"
import { readGame } from "../../tools/export/project.mjs"
import { playtest } from "../../tools/pixels/agent.mjs"
import { headless } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { archery, refusal, report, runs, share } from "./sharing.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const home = mkdtempSync(join(tmpdir(), "rend-runs-")), rulesFile = "examples/quiver/src/quiver.blood"
after(() => rmSync(home, { recursive: true, force: true }))
const quiver = readGame("quiver"), world = await machine(quiver)
const harder = text => {
  const changed = text.replace("s[DRAW] += 1\n", "s[DRAW] += 2\n")
  assert.notEqual(changed, text, "the edit must fit the game")
  return changed
}
const easy = { ...quiver, edits: new Map([[rulesFile, harder(readFileSync(rulesFile, "utf8"))]]) }
const rulesOf = async project => basename(dirname(await headless(project)))
const rules = await rulesOf(quiver), changed = await rulesOf(easy)
const run = (options, from = world) => playtest(from, options)
const at = (hour, minute, second, name) => `20261226-${[hour, minute, second].map(n => String(n).padStart(2, "0")).join("")}000-${name}`
const visit = at(9, 5, 7, "ab12cd34"), first = run({ seed: 2, policy: 0 })
const sent = (more = {}, bytes = first.bytes) => ({ visit, run: 1, copy: 1, rules, player: "0123abcd", over: false, left: false, began: 1500, last: 9000, marks: [],
  tape: Buffer.from(bytes).toString("base64"), screen: { width: 844, height: 390, touch: true }, ...more })
let folders = 0
const fresh = () => join(home, String(folders++))

/** Serves Quiver for one test. `send` posts a run as its page would and returns the status, `to` is where they are kept. */
async function serve(t, games = ["quiver"]) {
  const server = await share(games, { home: fresh() }), own = { origin: server.url, "content-type": "application/json" }
  t.after(server.close)
  const send = async (body, name = "quiver") => {
    const pass = server.pass(name, body?.visit)
    return (await fetch(`${server.url}/${name}/run`, { method: "POST", headers: own, body: JSON.stringify(body && !Array.isArray(body) ? { pass, ...body } : body) })).status
  }
  return { ...server, own, send, to: join(server.home, "quiver") }
}

test("a page cannot make the computer keep something else", async t => {
  const { send, to, said } = await serve(t), broken = Buffer.from(first.bytes)
  broken[20] ^= 1
  const wrong = {
    "nothing": null, "a list": [], "a path": sent({ visit: "../../x" }), "a longer visit": sent({ visit: visit + "/../../x" }), "a run with a path": sent({ run: "1/../../x" }),
    "a negative run": sent({ run: -1 }), "rules with a path": sent({ rules: "../" + rules.slice(3) }), "an odd player": sent({ player: "Ana Perez" }),
    "a changed recording": sent({ tape: broken.toString("base64") }), "no recording": sent({ tape: "" }), "another kind of recording": sent({ tape: Buffer.from("hello").toString("base64") }),
    "a word of its own": sent({ marks: [{ at: 1, says: "<b>" }] }), "an endless text": sent({ marks: [{ at: 1, says: "Dull", text: "x".repeat(201) }] }),
    "too many marks": sent({ marks: Array(201).fill({ at: 1, says: "Dull" }) }), "a time before the page": sent({ began: -5 }), "no screen": sent({ screen: undefined }),
  }
  for (const [what, value] of Object.entries(wrong)) assert.equal(await send(value), 400, what)
  assert.equal(existsSync(to), false)
  assert.equal(said.filter(line => /^quiver refused a run\. /.test(line)).length, Object.keys(wrong).length, said.join("\n"))
})

test("a run grows with its copies and an old copy changes nothing", async t => {
  const { send, to } = await serve(t), half = run({ seed: 2, policy: 0, limit: 40 }), note = () => JSON.parse(readFileSync(join(to, `${visit}-1.json`), "utf8"))
  assert.equal(await send(sent({ copy: 1 }, half.bytes)), 200)
  assert.equal(note().inputs, 40)
  assert.equal(await send(sent({ copy: 3, left: true, extra: "ignored" })), 200)
  assert.equal(await send(sent({ copy: 2 }, half.bytes)), 200, "the page must not send it again")
  assert.deepEqual(readdirSync(to).sort(), [`${visit}-1.json`, `${visit}-1.qvr`])
  assert.deepEqual(readFileSync(join(to, `${visit}-1.qvr`)), Buffer.from(first.bytes))
  assert.deepEqual(note(), {
    format: 1, game: "quiver", visit, run: 1, copy: 3, rules, metrics: ["hits", "shots", "centers"], player: "0123abcd", inputs: first.inputs, over: false, left: true,
    began: 1500, last: 9000, marks: [], screen: { width: 844, height: 390, touch: true },
  })
})

test("the report says what happened, under the rules of each run", async t => {
  const { send, home } = await serve(t), other = await machine(easy), later = at(10, 0, 0, "cd34ef56")
  const old = run({ seed: 3, policy: 1 }, other), short = run({ seed: 4, policy: 0, limit: 30 })
  assert.notEqual(old.hash, run({ seed: 3, policy: 1 }).hash, "the edit must change this run")
  await send(sent({ rules: changed, visit, run: 1, began: 1000, last: 5000, marks: [{ at: 20, says: "Fun" }] }, old.bytes))
  await send(sent({ visit, run: 2, began: 6300, last: 9000, left: true }))
  await send(sent({ visit: later, player: "ffff0000", run: 1, left: true, marks: [{ at: 25, says: "Dull", text: "nothing \u001b[31mhappens" }], screen: { width: 1280, height: 720, touch: false } }, short.bytes))
  const found = await report(home, "quiver"), [one, two, three] = found.runs
  assert.deepEqual([found.kept, found.browsers, found.visits], [3, 2, 2])
  assert.deepEqual([one, two, three].map(({ outcome, verified, current, device }) => [outcome, verified, current, device]),
    [[old.outcome, true, false, "touch"], [first.outcome, true, true, "touch"], ["running", true, true, "keys"]])
  assert.deepEqual([one.metrics, two.metrics, three.metrics], [old.metrics, first.metrics, short.metrics])
  assert.deepEqual([one.again, one.left, two.again, two.left], [1.3, false, undefined, true])
  assert.equal(two.started, "2026-12-26T09:05:13.300Z")
  assert.deepEqual(two.ends.map(({ from, ...end }) => end), [{ at: first.inputs, outcome: first.outcome, metrics: first.metrics }])

  assert.deepEqual(found.look.map(({ run, what }) => [run, what.split(" ")[0]]).slice(0, 3), [[3, "Dull"], [1, "Fun"], [3, "left"]])
  assert.match(found.look[0].command, /^\.\/rend replay quiver \S+\.qvr --sheet \S+-25\.png --at 0,25,30$/)
  assert.match(found.look[1].command, new RegExp(` --rules ${changed.slice(0, 12)} --sheet `))
  assert.equal(new Set(found.look.map(({ command }) => command)).size, found.look.length)
  const text = await runs(home, "quiver")
  assert.match(text, /3 runs, 2 browsers, 2 visits/)
  assert.match(text, /again after 1\.3 s/)
  assert.match(text, /left before an end/)
  assert.match(text, /Dull at 0\.4 s: nothing  \[31mhappens/, "a note cannot control the terminal")
  assert.doesNotMatch(text, /score/i)
  assert.deepEqual((await report(home, "quiver", "--last", "1")).runs.map(({ visit }) => visit), [later])

  assert.deepEqual((await report(home)).map(({ last, seconds, ...rest }) => rest), [{ game: "quiver", runs: 3, browsers: 2, visits: 2, marks: 2, stopped: 0 }])
  assert.match(await runs(home), /^quiver +3 runs .*2 marks/)
  assert.match(await runs(fresh()), /Nobody/)
  assert.match(await runs(fresh(), "quiver"), /Nobody has played quiver/)
})

test("opening the page again is another run and not the end", async t => {
  const { send, home } = await serve(t), add = (visit, more) => send(sent({ visit, left: true, began: 2000, last: 12000, ...more }))
  await add(at(9, 0, 0, "00000001"))
  await add(at(9, 1, 0, "00000002"))
  await add(at(9, 2, 0, "00000003"), { player: "ffff0000" })
  await add(at(9, 50, 0, "00000004"))
  const found = await report(home, "quiver")
  assert.deepEqual(found.runs.map(({ again, back }) => [again, back]), [[50, undefined], [undefined, 2930], [undefined, undefined], [undefined, undefined]])
  assert.match(await runs(home, "quiver"), /again after 50 s[^]*back after 49 min[^]*then left/)
  assert.deepEqual(found.look.filter(({ what }) => /stopped playing/.test(what)).map(({ run }) => run), [4, 3, 2])
})

test("earlier rules may have measured something else", async t => {
  const { send, to, home } = await serve(t), file = join(to, `${visit}-1.json`)
  await send(sent({ marks: [{ at: 9, says: "Unfair", practice: true }] }))
  const note = JSON.parse(readFileSync(file, "utf8"))
  writeFileSync(file, JSON.stringify({ ...note, metrics: ["points", ...note.metrics] }))
  const { runs: [only], look } = await report(home, "quiver")
  assert.deepEqual([only.verified, only.outcome, only.metrics], [true, first.outcome, {}])
  assert.match(await runs(home, "quiver"), /Unfair in practice\n/)
  assert.ok(look.every(({ what }) => !/Unfair/.test(what)), "no picture of the run shows the practice")
})

test("a run whose rules are gone is still listed", async t => {
  const { send, home } = await serve(t)
  await send(sent({ rules: "0".repeat(24) }))
  assert.match(await runs(home, "quiver"), /cannot be replayed .*\n.*No build of quiver/)
  assert.deepEqual((await report(home, "quiver")).look, [])
})

test("the server answers its own pages and nobody else", async t => {
  // Two games in folders of their own. One does not compile.
  const games = mkdtempSync(join(home, "games-")), { game, source, original } = archery(games), broken = archery(games, "fletcher")
  writeFileSync(broken.source, "namespace fletcher\n\nfn nothing( {\n")
  const { url, said, says, own, offered, alive, home: kept } = await serve(t, [game, broken.game]), to = join(kept, "archery")
  const { hostname, port } = new URL(url)
  const ask = (path, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const call = request({ hostname, port, path, method, headers }, async response => {
      let text = ""
      for await (const chunk of response) text += chunk
      resolve({ status: response.statusCode, text, headers: response.headers })
    }).on("error", reject)
    call.end(body)
  })
  const open = async () => JSON.parse((await ask("/archery/")).text.match(/id="playtest">(.*)<\/script>/)[1])
  assert.deepEqual(offered, ["archery"])
  await says(/^fletcher is not offered\. ./)
  const list = await ask("/")
  assert.match(list.text, /href="\/archery\/"/)
  assert.doesNotMatch(list.text, /fletcher/, "a game that does not build is not offered")
  for (const { headers } of [list, await ask("/archery/"), await ask("/other")]) {
    assert.match(headers["content-security-policy"], /default-src 'none'/)
    assert.deepEqual(["cache-control", "cross-origin-resource-policy", "x-content-type-options", "referrer-policy"].map(name => headers[name]), ["no-store", "same-origin", "nosniff", "no-referrer"])
  }

  const info = await open(), again = await open()
  assert.deepEqual([info.game, info.flag], ["archery", "top-left"])
  assert.match(info.rules, /^[0-9a-f]{24}$/)
  assert.notEqual(again.visit, info.visit)
  assert.equal(again.rules, info.rules)

  const body = JSON.stringify(sent({ visit: info.visit, pass: info.pass, over: true, marks: [{ at: 1, says: "Fun", text: "olé" }] }))
  const post = (headers, text = body, path = "/archery/run") => ask(path, { method: "POST", headers, body: text }).then(({ status }) => status)
  assert.equal(await post({ "content-type": "application/json" }), 403, "no origin")
  assert.equal(await post({ ...own, origin: "http://elsewhere.test" }), 403)
  assert.equal(await post({ ...own, host: "elsewhere.test" }), 403)
  assert.equal((await ask("/archery/", { headers: { host: "elsewhere.test" } })).status, 403)
  assert.equal(await post({ ...own, "content-type": "text/plain" }), 403)
  assert.equal(await post(own, "{"), 400)
  assert.equal(await post(own, JSON.stringify(sent({ visit: "x", pass: info.pass }))), 400)
  assert.equal(await post(own, JSON.stringify(sent({ visit: info.visit }))), 400, "no pass")
  assert.equal(await post(own, JSON.stringify(sent({ pass: info.pass }))), 400, "the pass of another visit")
  assert.equal(await post(own, JSON.stringify(sent({ visit: info.visit, pass: "é".repeat(64) }))), 400)
  assert.equal(await post(own, "x".repeat((6 << 20) + 1)), 413)
  assert.equal(await post(own, body, "/riftfall/run"), 404)
  for (const path of ["/../../package.json", "/archery/other", "/archery", "/export.json", "//", "/archery/files/" + "0".repeat(24) + ".png", "/archery/files/../../../../package.json"]) {
    assert.equal((await ask(path)).status, 404, path)
  }
  assert.equal((await ask("/archery/run")).status, 405)
  assert.equal(await post(own, body, "/archery/"), 405)
  assert.deepEqual(readdirSync(kept), ["secret"], "nothing was kept so far")
  await new Promise(resolve => { // hangs up halfway
    const call = request({ hostname, port, path: "/archery/run", method: "POST", headers: { ...own, "content-length": 1000 } }).on("error", resolve)
    call.write("{", () => call.destroy())
    call.on("close", resolve)
  })
  // The two bytes of é in two packets.
  const bytes = Buffer.from(body), cut = bytes.indexOf("é") + 1
  assert.equal(await new Promise((resolve, reject) => {
    const call = request({ hostname, port, path: "/archery/run", method: "POST", headers: own }, response => { response.resume(); resolve(response.statusCode) }).on("error", reject)
    call.setNoDelay(true)
    call.write(bytes.subarray(0, cut), () => setTimeout(() => call.end(bytes.subarray(cut)), 60))
  }), 200)
  assert.equal(JSON.parse(readFileSync(join(to, `${info.visit}-1.json`), "utf8")).marks[0].text, "olé")
  assert.deepEqual(readdirSync(to).sort(), [`${info.visit}-1.json`, `${info.visit}-1.qvr`])
  await says(new RegExp(`${info.visit} run 1, .* s, over, Fun$`))

  // An edit is in the next page. Its build must not hold up anyone else.
  writeFileSync(source, harder(original))
  const ends = [], edited = open().then(page => { ends.push("page"); return page })
  assert.equal(await post(own, JSON.stringify({ ...JSON.parse(body), copy: 2 })), 200)
  ends.push("run")
  assert.notEqual((await edited).rules, info.rules, "a page is as new as the source")
  assert.deepEqual(ends, ["run", "page"])
  writeFileSync(source, original + "\nfn broken( {\n")
  assert.equal((await open()).rules, (await edited).rules, "a broken edit leaves the last page")
  await says(/^archery keeps its last page\. /)
  assert.equal((await ask("/fletcher/")).status, 503)
  writeFileSync(source, original)
  assert.equal((await open()).rules, info.rules)
  assert.ok(alive(), said.join("\n"))
})

test("a wrong start says what to do", async t => {
  const { url } = await serve(t), taken = new URL(url).port
  assert.match(await refusal("quiver", "--port", taken), /^rend: Something else uses this port\. Choose another with --port$/)
  assert.match(await refusal("quiver", "--port", "65536"), /^rend: --port must be a whole number from 0 to 65535$/)
  for (const host of ["0.0.0.0", "::", "localhost", "300.1.1.1"]) assert.match(await refusal("quiver", "--host", host), /^rend: --host needs one address of this computer/, host)
  assert.match(await refusal("quiver", "--host", "192.0.2.1", "--port", "0"), /^rend: 192\.0\.2\.1 is no address of this computer\. It has /)
  assert.match(await refusal("quiver", "--flag", "right"), /^rend: --flag needs a place from top-left, top, bottom-left, bottom-right$/)
  assert.match(await refusal("nosuchgame"), /^rend: .*nosuchgame/)
  assert.match(await refusal("quiver", "--score"), /^rend: share has no --score option/)
})
