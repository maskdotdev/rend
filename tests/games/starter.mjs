// node tests/games/starter.mjs
// Follows docs/first-game.md. Copies templates/lantern out of this repository, gives it a name of its own and uses the
// copy as a newcomer would. Needs no browser. Nothing may be written into the copy.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { inflateSync } from "node:zlib"
import { readGame } from "../../tools/export/project.mjs"
import { decodePng } from "../../tools/lib/png.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { findKnobs, withValues, writePatch } from "../pixels/knobs-reference.mjs"
import { survey } from "../../tools/pixels/paint.mjs"
import { forget, tidy, unique } from "../pixels/moth.mjs"

const name = unique("lantern"), outside = realpathSync(mkdtempSync(join(tmpdir(), "rend-starter-"))), home = join(outside, "my game")
const template = join(root, "templates/lantern"), launcher = join(root, "rend"), kept = file => join(outside, file)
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

/** The step "Make it yours". */
function rename() {
  edit("package.blood", '"lantern"', `"${name}"`)
  for (const file of files(join(home, "src"))) edit(join("src", file), "namespace lantern", "namespace " + name)
  edit("export.json", "org.example.lantern", "org.example.mygame")
  edit("export.json", '"display": "Lantern"', '"display": "My Game"')
  edit("export.json", '"Lantern"', '"MyGame"')
  edit("export.json", '"LAN1"', '"MYG1"')
  edit("export.json", '"extension": "lantern"', '"extension": "mygame"')
}

/** The four edits of "Change something". */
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
const script = page => inflateSync(Buffer.from(readFileSync(page, "utf8").match(/atob\("([^"]+)"\)/)[1], "base64")).toString()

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
    report("fork", ".", tape, "--at", 200, "--keys", "ArrowLeft", "--policy", "pilot", "--save", kept("other.mygame")),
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

async function download() {
  const { exports: [made] } = await report("export", ".", "--version", 1, "--json")
  await report("export", "check", ".", "--version", 1, "--json")
  const page = readFileSync(made.artifact)
  assert.ok(page.length < 100_000, `the page has ${page.length} bytes`)
  assert.match(script(made.artifact), /tone:\[587\]/)
  return page.length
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
  cpSync(template, home, { recursive: true })
  rename()
  sounds()
  const before = [files(home), contents()]
  const tape = kept("first.mygame")
  // The first command builds the game for all that follow.
  const played = await report("playtest", ".", "--policy", "pilot", "--seed", 1, "--save", tape)
  assert.deepEqual([played.game, played.outcome, played.inputs], [name, "win", 1800])
  // Building the page and the tests each wait for the compiler. The rest only plays.
  const [bytes, tests, [much, little]] = await Promise.all([download(), rend("test", ".", "--format=compact"), recording(tape, played), players(), checked()])
  assert.match(tests, /passed=[1-9]\d* failed=0 skipped=0 refused=0/)
  assert.deepEqual([files(home), contents()], before, "a command wrote into the game's folder")
  change()
  const edited = kept("changed.mygame")
  const [changed] = await Promise.all([report("playtest", ".", "--policy", "pilot", "--seed", 1, "--save", edited), editedPages()])
  assert.notEqual(changed.hash, played.hash)
  const end = await report("inspect", ".", edited, "--json")
  assert.deepEqual([end.hash, end.at.tick, end.at.world.score], [changed.hash, changed.inputs, changed.metrics.score])
  console.log(`Copied, renamed, tested, played, drew, checked and exported the starter, a page of ${bytes.toLocaleString("en")} bytes.
A picture paints its screen ${much} times over, and ${little} times with DETAIL at 0.`)
} finally { tidy() }
