// node tests/games/starter.mjs [--browser]
// Follows docs/first-game.md outside the repository. Only creation and our edits can write into the game.
// --browser also replays the custom material in Chromium and plays the export there as its player would, from a
// folder of its own and without a network: a loss, another try, and the best score after the browser was closed.
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { createRequire } from "node:module"
import { createInterface } from "node:readline"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { readGame } from "../../tools/export/project.mjs"
import { pageHost } from "../../tools/lib/embed.mjs"
import { decodePng } from "../../tools/lib/png.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { findKnobs, withValues, writePatch } from "../pixels/knobs-reference.mjs"
import { survey } from "../../tools/pixels/paint.mjs"
import { forget, tidy, unique } from "../pixels/moth.mjs"

const name = unique("lantern").replace("_", ""), outside = realpathSync(mkdtempSync(join(tmpdir(), "rend-starter-"))), home = join(outside, "my game")
const launcher = join(root, "rend"), kept = file => join(outside, file)
forget(outside, ...["pixels", "workers", "tests", "check", "exports"].map(kind => join(root, ".rend", kind, name)))

const run = promisify(execFile)
const rend = async (...args) => (await run(launcher, args.map(String), { cwd: home, maxBuffer: 1 << 26 })).stdout
const report = async (...args) => JSON.parse(await rend(...args))
const files = folder => readdirSync(folder, { recursive: true }).sort()
const contents = () => files(home).filter(file => /\.\w+$/.test(file)).map(file => readFileSync(join(home, file), "utf8"))

/** Changes the text of a file as the guide says, and fails when the guide no longer fits the file. */
function edit(file, from, to) {
  const path = join(home, file), text = readFileSync(path, "utf8")
  assert.ok(text.includes(from), `${file} has no ${from}`)
  writeFileSync(path, text.replaceAll(from, to))
}

async function create() {
  const make = (...args) => run(launcher, ["new", ...args, "--json"], { cwd: outside })
  const created = JSON.parse((await make("my game", "--name", name)).stdout)
  assert.deepEqual([created.ok, created.target, created.name, created.quality], [true, home, name, "standard"])
  assert.ok(created.next.endsWith("'" + home + "'"))
  const config = JSON.parse(readFileSync(join(home, "export.json")))
  assert.deepEqual([config.id, config.save.web, config.save.mac], ["org.example." + name, config.id + ".best", config.title])
  const before = contents()
  for (const [dir, ...flags] of [["my game"], ["new", "--name", "quiver"], ["new", "--name", "X!"], ["new", "--name", "fn"], ["new", "--quality", "ultra"]]) {
    await assert.rejects(make(dir, ...flags), error => {
      const problem = JSON.parse(error.stdout)
      assert.deepEqual([error.code, problem.ok, problem.target], [1, false, kept(dir)])
      return !!problem.error && !!problem.next
    })
  }
  assert.equal(existsSync(kept("new")), false)
  assert.deepEqual(contents(), before)
}

/** The five edits of "Change something". */
function change() {
  edit("src/lantern.blood", "GLIDE: i32 = 1180", "GLIDE: i32 = 1500")
  edit("src/scene.blood", "0x2b8583ff", "0x7a4a8cff")
  edit("src/lantern.blood", "beat == 6", "beat % 3 == 0")
  edit("sound.json", '"tone": [587]', '"tone": [392]')
  edit("export.json", '"KeyA": 1', '"KeyJ": 1')
}

/** The sounds are data, all code is Blood, and a mistake in the data has a name before anything is built. */
function sounds() {
  for (const file of files(home).filter(file => /\.\w+$/.test(file))) assert.match(file, /\.(blood|json)$/)
  const table = join(home, "sound.json"), text = readFileSync(table, "utf8")
  const rules = readFileSync(join(home, "src/lantern.blood"), "utf8")
  const events = rules.split("sound.json answers these numbers.\n")[1].split("\n\n")[0].match(/\d+$/gm)
  assert.deepEqual(Object.keys(JSON.parse(text).cues), events, "every event needs a sound")
  const cue = part => JSON.stringify({ cues: { 3: part } })
  for (const [broken, message] of [
    [text.replace("[587],", "[587]"), /sound\.json — .*line 4 column \d+/],
    ["[]", /sound\.json needs \{ "cues"/],
    [JSON.stringify({ cues: {}, voice: {} }), /Only a \.mjs table can have a voice/],
    [JSON.stringify({ cues: { 32: { tone: [440] } } }), /cue '32'.*from 1 to 31/],
    [cue([]), /at least one part in cue 3/],
    [cue({ gain: 1 }), /one of sound, tone and noise in each part of cue 3/],
    [cue([{ tone: [440], gian: 1 }]), /unsupported 'gian' in cue 3/],
    [cue({ tone: 440 }), /for tone in cue 3/],
    [cue({ noise: [900, 0] }), /for noise in cue 3/],
    [cue({ sound: "bell" }), /name of a recording .* for sound in cue 3/],
  ]) {
    writeFileSync(table, broken)
    assert.throws(() => readGame(home), message)
  }
  writeFileSync(table, text)
}

/** The script of a page, which carries the sounds. */
const script = page => pageHost(readFileSync(page, "utf8"))

/** The numbers and colors that a picture must have to show more than an empty stage. */
function pictured(file) {
  const { width, height, data } = decodePng(readFileSync(file)), colors = new Set()
  for (let i = 0; i < data.length; i += 4) colors.add(data[i] << 16 | data[i + 1] << 8 | data[i + 2])
  assert.ok(colors.size > 1000, `${file} has only ${colors.size} colors`)
  return { width, height, data }
}

async function recording(tape, played) {
  const frame = kept("full.png"), light = kept("light.png"), sheet = kept("sheet.png"), patch = kept("light.patch")
  const game = readGame(home), plain = withValues(game, findKnobs(game, ["DETAIL:0..1"]), [0])
  writeFileSync(patch, writePatch(plain))
  const at = ["--at", 900, "--frame"], bytes = readFileSync(tape)
  const [much, little, whole, full, cheap, other] = await Promise.all([
    survey(game, bytes),
    survey(plain, bytes),
    report("replay", ".", tape, "--sheet", sheet),
    report("replay", ".", tape, ...at, frame),
    report("replay", ".", tape, "--patch", patch, ...at, light),
    report("fork", ".", tape, "--at", 200, "--keys", "ArrowLeft", "--policy", "pilot", "--save", kept("other.lantern")),
  ])
  // Fewer shapes change the picture and nothing else.
  for (const each of [whole, full, cheap]) assert.equal(each.hash, played.hash)
  assert.notEqual(other.hash, played.hash)
  pictured(sheet)
  const [a, b] = [pictured(frame), pictured(light)]
  assert.deepEqual([a.width / a.height, b.width], [640 / 360, a.width])
  assert.notDeepEqual(a.data, b.data)
  assert.ok(little.times < 0.7 * much.times, `less detail still paints ${little.times} screens instead of ${much.times}`)
  return [much, little].map(({ times }) => times.toFixed(1))
}

async function players() {
  const [pilot, still] = await Promise.all(["pilot", "still"].map(policy => report("playtest", ".", "--policy", policy, "--trials", 100)))
  assert.ok(pilot.wins >= 90, `the pilot won ${pilot.wins} of 100`)
  assert.equal(still.losses, 100)
  assert.ok(pilot.metrics.score > 10 * still.metrics.score)
}

async function checked() {
  const { passed, checks } = await report("check", ".", "--json")
  assert.ok(passed, JSON.stringify(checks))
}

async function download(folder = ".") {
  const { exports: [made] } = await report("export", folder, "--version", 1, "--json")
  await report("export", "check", folder, "--version", 1, "--json")
  const page = readFileSync(made.artifact)
  assert.ok(page.length < 100_000, `the page has ${page.length} bytes`)
  assert.match(script(made.artifact), /tone:\[587\]/)
  assert.equal(made.downloadBytes, page.length)
  assert.ok(made.compressedBytes > 0 && made.compressedBytes < 50_000)
  return [page.length, made.compressedBytes, made.artifact]
}

async function variants(tape, played, standard, cheap) {
  for (const tier of ["light", "shader"]) {
    const other = name + tier, folder = kept(other)
    forget(...["pixels", "workers", "exports"].map(kind => join(root, ".rend", kind, other)))
    const made = await report("new", folder, "--quality", tier, "--json")
    assert.deepEqual([made.name, made.quality], [other, tier])
    const game = readGame(folder), shader = tier === "shader"
    assert.deepEqual(game.presentation.fragment, shader ? ["pond.frag"] : undefined)
    const again = kept(tier + ".lantern")
    const run = await report("playtest", folder, "--policy", "pilot", "--seed", 1, "--save", again)
    assert.equal(run.hash, played.hash)
    assert.deepEqual(readFileSync(again), readFileSync(tape))
    const { times, parts } = await survey(game, readFileSync(tape))
    if (shader) {
      const material = parts.filter(([kind]) => kind.startsWith("material"))
      assert.equal(material.length, 1)
      assert.ok(Math.abs(material[0][1] - 50 / 360) < 1e-6)
      if (process.argv.includes("--browser")) {
        const replay = await report("replay", folder, tape, "--target", "web", "--browser", "chromium", "--evidence", kept("proof"))
        assert.equal(replay.evidence.chromium.recording, "identical")
      }
    } else assert.equal(times.toFixed(1), cheap)
    const [size, gzip] = await download(folder)
    assert.ok(gzip <= standard[1] + 2048, tier + " adds over 2 KiB compressed")
    console.log(tier, { size, gzip, screens: times.toFixed(2) })
  }
}

/** The export as somebody gets it. The page has no test hook, so the recordings that V saves are the evidence, and the
 *  Blood player says what happened in them. */
async function takenHome(artifact) {
  const found = createRequire(import.meta.url).resolve("playwright", { paths: [join(root, ".rend/qa"), root] })
  const { default: { chromium } } = await import(pathToFileURL(found).href)
  const folder = kept("Für Mina"), page = join(folder, "Lantern.html"), key = "org.example." + name + ".best"
  mkdirSync(folder)
  copyFileSync(artifact, page)
  const visit = async play => {
    const browser = await chromium.launchPersistentContext(kept("profile"), { headless: true, offline: true, viewport: { width: 960, height: 540 } })
    try {
      const tab = await browser.newPage(), failures = []
      tab.on("pageerror", error => failures.push(error))
      await tab.goto(pathToFileURL(page).href)
      // The page asks for the key once it hears it. An earlier press would be lost.
      await tab.locator("#note", { hasText: "Press Space to start" }).waitFor()
      const best = () => tab.evaluate(key => Number(localStorage.getItem(key)), key)
      const saved = async file => {
        // V has nothing to save before the first tick, which a busy computer can delay. Then it is pressed again.
        const pressed = () => Promise.all([tab.waitForEvent("download", { timeout: 10000 }), tab.keyboard.press("KeyV")])
        let download
        for (let turn = 1; !download; turn++) {
          [download] = await pressed().catch(error => {
            if (turn === 6 || error.name !== "TimeoutError") throw error
            return []
          })
        }
        await download.saveAs(kept(file))
        return Number(download.suggestedFilename().match(/-(\d+)\.lantern$/)[1])
      }
      const result = await play({ tab, best, saved })
      assert.deepEqual(failures, [])
      return result
    } finally { await browser.close() }
  }
  /** Plays until the recording no longer grows, which ends within the thirty seconds of a night. */
  const over = async ({ tab, saved }, file, keys) => {
    for (let before = 0, turn = 0; turn < 60; turn++) {
      const key = keys[turn % keys.length]
      if (key) await tab.keyboard.down(key)
      await tab.waitForTimeout(700)
      if (key) await tab.keyboard.up(key)
      const length = await saved(file)
      if (length === before) return length
      before = length
    }
    assert.fail("the night never ended")
  }

  const first = await visit(async at => {
    assert.equal(await at.best(), 0)
    await at.tab.keyboard.press("Space")
    // Sparks fall alone at first. Whoever then stands still meets three thorns.
    for (let turn = 0; !await at.best(); turn++) {
      assert.ok(turn < 60, "no spark in " + turn + " turns")
      const key = turn % 2 ? "ArrowLeft" : "ArrowRight"
      await at.tab.keyboard.down(key)
      await at.tab.waitForTimeout(500)
      await at.tab.keyboard.up(key)
      await at.tab.keyboard.press("Space") // begins another night if this one is over
    }
    const length = await over(at, "lost.lantern", [null])
    await at.tab.screenshot({ path: kept("lost.png") })
    const best = await at.best()
    await at.tab.keyboard.press("Space")
    await at.tab.waitForTimeout(700)
    const again = await at.saved("again.lantern")
    assert.ok(again > 0 && again < length, `another try has ${again} inputs after ${length}`)
    return { best, length }
  })
  const lost = await report("replay", ".", kept("lost.lantern"))
  assert.deepEqual([lost.outcome, lost.inputs, lost.metrics.best], ["loss", first.length, first.best])

  // Closed and opened again. The new run knows the best score of the last visit.
  await visit(async at => {
    assert.equal(await at.best(), first.best)
    await at.tab.keyboard.press("Space")
    await at.tab.waitForTimeout(700)
    await at.saved("reopened.lantern")
  })
  const reopened = await report("inspect", ".", kept("reopened.lantern"), "--at", 0, "--json")
  assert.equal(reopened.at.world.record, first.best)
  return first
}

/** Whatever goes wrong in the first hour names the author's own file, the line and one thing to do that works. The
 *  folder has letters that no package name can have. */
async function failures() {
  const folder = kept("Nächt " + name), own = "naecht" + name, rules = join(folder, "src/lantern.blood"), settings = join(folder, "export.json")
  forget(...["pixels", "workers", "tests", "exports"].map(kind => join(root, ".rend", kind, own)))
  const made = await report("new", folder, "--json"), shown = JSON.parse(readFileSync(settings, "utf8"))
  assert.deepEqual([made.name, shown.display, shown.save.mac], [own, `Nächt ${name[0].toUpperCase()}${name.slice(1)}`, shown.title])

  /** The report of a command that must fail, which a person reads as text at the same time. */
  const failed = async (args, env) => {
    const error = await run(launcher, args.map(String), { cwd: outside, env: { ...process.env, ...env } }).then(() => assert.fail(args + " worked"), error => error)
    const problem = JSON.parse(error.stdout)
    assert.deepEqual([error.code, problem.ok, problem.feature], [1, false, args[0]])
    assert.ok(error.stderr.includes(problem.cause), error.stderr)
    return problem
  }
  const shell = async line => (await run("sh", ["-c", line], { cwd: root })).stdout
  const loss = kept("it's lost.lantern")

  // Each next step is a command to run as it stands.
  const night = JSON.parse((await run(launcher, ["new", "夜の庭", "--json"], { cwd: outside }).then(() => assert.fail(), error => error)).stdout)
  assert.match(night.next, /--name mygame$/)
  assert.equal(existsSync(kept("夜の庭")), false)
  const absent = await failed(["replay", folder, loss, "--json"])
  assert.match(absent.cause, /^There is no recording at /)
  assert.equal(JSON.parse(await shell(absent.next.replace("pilot", "still"))).outcome, "loss")
  const why = await run(launcher, ["inspect", folder, loss, "--why"], { cwd: outside }).then(() => assert.fail(), error => error.stderr.split("\nTry ")[1])
  assert.match(await shell(why), /fork /)
  const asleep = await failed(["live", folder, "status", "--json"])
  assert.equal(asleep.next, `./rend dev '${folder}' --paused`)
  const local = await failed(["dev", folder, "--server", "--json"])
  assert.match(local.next, /^\.\/rend dev '.+'$/)
  const unmade = await failed(["export", "check", folder, "--version", 7, "--json"])
  assert.match(unmade.next, /^\.\/rend export '.+' --version 7$/)
  for (const { next } of [local, unmade]) assert.ok(next.includes(`/Nächt ${name}'`), next)

  // Tools that are missing. Nothing of this game is built for the web yet.
  const linker = await failed(["export", folder, "--json"], { BLOOD_WASM_LD: "/nowhere/wasm-ld" })
  assert.deepEqual([/wasm-ld/.test(linker.cause), linker.next], [true, "Install the missing tool, then check with ./rend tools starter"])
  const bare = { PATH: "/usr/bin:/bin" }
  // Windows has the portable player, which Node still packs.
  const node = await failed(["export", folder, "--target", "windows", "--json"], bare)
  assert.deepEqual([/without Node\.js/.test(node.cause), node.next], [true, "Install Node.js, then run the same command again"])
  // A page needs neither Node nor Bun. tools/check-blood exports and checks the Mac app of a new game without them.
  const page = JSON.parse((await run(launcher, ["export", folder, "--json"], { cwd: outside, env: { ...process.env, ...bare } })).stdout)
  assert.ok(existsSync(page.exports[0].artifact))

  const good = readFileSync(rules, "utf8"), line = good.split("\n").findIndex(line => line.includes("const GLIDE")) + 1
  const broken = good.replace(/(GLIDE: i32 = )\d+/, "$1missing_speed"), next = `Correct ${rules}:${line} and run the same command again`
  writeFileSync(rules, broken)
  const problems = await Promise.all([["playtest", folder, "--policy", "pilot", "--json"], ["check", folder, "--json"],
    ["export", folder, "--json"], ["replay", folder, loss, "--sheet", kept("no.png"), "--json"],
    ["dev", folder, "--target", "web", "--no-open", "--json"], ["run", folder, "--target", "web", "--json"]].map(args => failed(args)))
  for (const problem of problems) {
    assert.deepEqual([problem.target, problem.cause, problem.file, problem.line, problem.next], [folder, "unbound_name: missing_speed", rules, line, next])
  }
  const tests = await run(launcher, ["test", folder], { cwd: outside }).then(() => assert.fail(), error => error)
  assert.equal(tests.code, 2)
  assert.ok((tests.stdout + tests.stderr).includes(`--> ${rules}:${line}:`), tests.stdout + tests.stderr)
  writeFileSync(rules, good)

  const config = readFileSync(settings, "utf8")
  writeFileSync(settings, config.replace(/"width": \d+/, '"width": "wide"'))
  for (const problem of await Promise.all([failed(["games", folder, "--json"]), failed(["export", folder, "--json"])])) {
    assert.deepEqual([problem.file, problem.line], [settings, config.split("\n").findIndex(line => line.includes('"width"')) + 1])
  }
  writeFileSync(settings, config)
  assert.equal(JSON.parse(await rend("replay", folder, loss, "--json")).outcome, "loss")
  const steered = kept("steered.lantern")
  await report("playtest", folder, "--policy", "pilot", "--seed", 1, "--save", steered)

  // The preview keeps the last game that worked, and takes the repaired one.
  const child = spawn(launcher, ["dev", folder, "--target", "web", "--no-open", "--json"], { cwd: outside, stdio: ["ignore", "pipe", "ignore"] })
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator](), said = async () => JSON.parse((await lines.next()).value)
    const { ok, game, url, revision } = await said(), current = async () => (await (await fetch(new URL("/preview", url))).json()).revision
    assert.deepEqual([ok, game], [true, folder])
    writeFileSync(rules, broken)
    const refused = await said()
    assert.deepEqual([refused.ok, refused.revision, refused.file, refused.line, refused.next], [false, revision, rules, line, `Correct ${rules}:${line} and save it`])
    assert.equal(await current(), revision)
    assert.equal((await fetch(url)).status, 200)
    writeFileSync(rules, good.replace(/(GLIDE: i32 = )\d+/, "$11500"))
    const end = Date.now() + 60_000
    while (await current() === revision) {
      assert.ok(Date.now() < end, "the repaired game never came")
      await new Promise(done => setTimeout(done, 50))
    }
  } finally {
    child.kill("SIGINT")
    await once(child, "close")
  }

  // Whoever never moved ends the same at any speed. The run that steered belongs to the rules before that edit.
  assert.equal(JSON.parse(await rend("replay", folder, loss, "--json")).outcome, "loss")
  for (const more of [[], ["--sheet", kept("old.png")]]) {
    const old = await failed(["replay", folder, steered, ...more, "--json"])
    assert.match(old.error, /^Replay diverged from the recorded state\./)
    assert.match(old.cause, /changed since this run was recorded/)
    assert.match(old.next, /^Undo the last edit to the rules, or record this version with /)
  }
}

/** The edited game has its new sound and controls in both forms of the player. */
async function editedPages() {
  const game = readGame(home)
  for (const options of [{}, { online: true }]) {
    const text = script(await web(game, options))
    assert.match(text, /tone:\[392\]/)
    assert.doesNotMatch(text, /tone:\[587\]/)
    assert.match(text, /KeyJ:1\b/)
  }
}

try {
  await create()
  sounds()
  const before = [files(home), contents()]
  const tape = kept("first.lantern")
  // The first command builds the game for all that follow.
  const played = await report("playtest", ".", "--policy", "pilot", "--seed", 1, "--save", tape)
  assert.deepEqual([played.game, played.outcome, played.inputs], [name, "win", 1800])
  // Building the page and the tests each wait for the compiler. The rest only plays.
  const [bytes, tests, [much, little]] = await Promise.all([download(), rend("test", ".", "--format=compact"), recording(tape, played), players(), checked(), failures()])
  assert.match(tests, /passed=[1-9]\d* failed=0 skipped=0 refused=0/)
  assert.deepEqual([files(home), contents()], before, "a command wrote into the game's folder")
  if (process.argv.includes("--browser")) {
    const { best, length } = await takenHome(bytes[2])
    console.log(`Chromium lost a night after ${length} inputs, tried again and still had the best score of ${best} when it was reopened.`)
  }
  await variants(tape, played, bytes, little)
  change()
  const edited = kept("changed.lantern")
  const [changed] = await Promise.all([report("playtest", ".", "--policy", "pilot", "--seed", 1, "--save", edited), editedPages()])
  assert.notEqual(changed.hash, played.hash)
  const end = await report("inspect", ".", edited, "--json")
  assert.deepEqual([end.hash, end.at.tick, end.at.world.score], [changed.hash, changed.inputs, changed.metrics.score])
  console.log(`Created, tested, played, drew, checked, broke, repaired and exported the starter, ${bytes[0]} bytes (${bytes[1]} with gzip).
A picture paints its screen ${much} times over, and ${little} times with DETAIL at 0.`)
} finally { tidy() }
