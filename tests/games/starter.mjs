// node tests/games/starter.mjs
// Follows docs/first-game.md. Copies templates/lantern out of this repository, gives it a name of its own and uses the
// copy as a newcomer would. Needs no browser. Nothing may be written into the copy.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { readGame } from "../../tools/export/project.mjs"
import { decodePng } from "../../tools/lib/png.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { findKnobs, withValues, writePatch } from "../../tools/pixels/knobs.mjs"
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
  edit("sound.mjs", "tone: [587]", "tone: [392]")
}

async function sounds() {
  const { cues } = await import(pathToFileURL(join(home, "sound.mjs")))
  const rules = readFileSync(join(home, "src/lantern.blood"), "utf8")
  const events = rules.split("sound.mjs answers these numbers.\n")[1].split("\n\n")[0].match(/\d+$/gm)
  assert.deepEqual(Object.keys(cues), events, "every event needs a sound")
}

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
  return page.length
}

try {
  cpSync(template, home, { recursive: true })
  rename()
  await sounds()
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
  const changed = await report("playtest", ".", "--policy", "pilot", "--seed", 1, "--save", kept("changed.mygame"))
  assert.notEqual(changed.hash, played.hash)
  console.log(`Copied, renamed, tested, played, drew, checked and exported the starter, a page of ${bytes.toLocaleString("en")} bytes.
A picture paints its screen ${much} times over, and ${little} times with DETAIL at 0.`)
} finally { tidy() }
