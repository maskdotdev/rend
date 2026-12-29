// node tests/games/elsewhere.mjs
// Keeps the Moth in a repository of its own outside this one, in a folder with another name, and uses it from there with
// every command. Nothing may be written into its folder, and nothing in a download may tell where it was.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { called, chooseGames, findGame, readGame } from "../../tools/export/project.mjs"
import { root, wasm } from "../../tools/pixels/build.mjs"
import { findKnobs, withPatch, withValues, writePatch } from "../pixels/knobs-reference.mjs"
import { sources } from "../../tools/pixels/sources.mjs"
import { block, forget, tidy, unique } from "../pixels/moth.mjs"

const name = unique("moth"), outside = realpathSync(mkdtempSync(join(tmpdir(), "rend-elsewhere-"))), home = join(outside, "night garden")
const launcher = join(root, "rend"), rules = join(home, "src/moth.blood"), kept = join(outside, "runs")
forget(outside, ...["pixels", "workers", "tests", "share", "check", "exports"].map(kind => join(root, ".rend", kind, name)))
process.env.BLOOD = execFileSync(launcher, ["blood-path"], { encoding: "utf8" }).trim()

// Every command starts in the game's folder, as its owner would.
const rend = (...args) => execFileSync(launcher, args.map(String), { cwd: home, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
const report = (...args) => JSON.parse(rend(...args))
const fails = (args, message) => assert.throws(() => rend(...args), error => { assert.match(error.stderr, message); return true })
const files = () => readdirSync(home, { recursive: true }).filter(file => !file.startsWith(".git")).sort()

function make() {
  mkdirSync(join(home, "src"), { recursive: true })
  mkdirSync(join(home, "luck/src"), { recursive: true })
  mkdirSync(kept)
  // The rules use a second package that lives in the same folder.
  writeFileSync(join(home, "package.blood"), `Package { name: "${name}", caps: [], deps: [Dep { name: "rend" }, Dep { name: "luck", source: .Path { path: "luck" } }] }\n`)
  writeFileSync(join(home, "luck/package.blood"), 'Package { name: "luck", caps: [], deps: [] }\n')
  writeFileSync(join(home, "luck/src/luck.blood"), "namespace luck\n\npub fn long() -> u32 { 1800 }\n")
  writeFileSync(join(home, "export.json"), block("export.json"))
  for (const file of ["src/moth.blood", "src/moth_tests.blood"]) {
    writeFileSync(join(home, file), block(file).replace("namespace moth", "namespace " + name).replace("w.tick == LONG", "w.tick == luck.long()"))
  }
  execFileSync("git", ["init", "-q", home])
}

function found() {
  const project = readGame(home)
  assert.deepEqual([project.name, called(project), called(readGame("quiver"))], [name, `'${home}'`, "quiver"])
  assert.deepEqual(findGame("examples/quiver"), findGame("quiver"))
  const { packages, files } = sources(project)
  assert.deepEqual(packages.map(({ at }) => at), ["games/" + name, "engine", `games/${name}/luck`])
  assert.ok([...files.keys()].every(file => !file.includes("..")))

  const refused = (file, text, message) => {
    const path = join(home, file), before = readFileSync(path, "utf8")
    writeFileSync(path, text)
    try { assert.throws(() => sources(readGame(home)), message) } finally { writeFileSync(path, before) }
  }
  const manifest = readFileSync(join(home, "package.blood"), "utf8")
  refused("package.blood", manifest.replace(name, "quiver"), /has the name of examples\/quiver/)
  refused("package.blood", manifest.replace(name, "Moth"), /needs a lowercase name/)
  // The name can stand anywhere in the record.
  writeFileSync(join(home, "package.blood"), `// name: "old"\n` + manifest.replace(`name: "${name}", `, "").replace("] }\n", `], name: "${name}" }\n`))
  assert.equal(readGame(home).name, name)
  writeFileSync(join(home, "package.blood"), manifest)
  cpSync(join(home, "luck"), join(outside, "luck"), { recursive: true })
  refused("package.blood", manifest.replace('path: "luck"', 'path: "../luck"'), /must be in this repository or the game's folder/)
  symlinkSync(join(outside, "luck/src/luck.blood"), join(home, "src/link.blood"))
  assert.throws(() => sources(readGame(home)), /link\.blood must be .* without links/)
  rmSync(join(home, "src/link.blood"))
  assert.throws(() => readGame(outside), /There is no game at .*package\.blood/)
  const twin = join(outside, "Twin")
  cpSync(home, twin, { recursive: true })
  assert.throws(() => chooseGames([home, twin]), /are both called/)
  assert.deepEqual([...chooseGames([home, home, "quiver"])], [[name, home], ["quiver", "quiver"]])
  // A folder can start with a capital letter, and the launcher still knows it for a game.
  assert.throws(() => execFileSync(launcher, ["live", "Twin/.", "status"], { cwd: outside, encoding: "utf8", stdio: "pipe" }), /Start \.\/rend dev Twin\/\. --paused first/)
  rmSync(twin, { recursive: true })
}

function terminal() {
  assert.match(rend("test", ".", "--format=compact"), /executed=1 passed=1/)
  const tape = join(kept, "first.moth"), other = join(kept, "other.moth")
  const played = report("playtest", ".", "--policy", "dodger", "--seed", 1, "--save", tape)
  assert.equal(played.game, name)
  assert.equal(report("replay", ".", tape, "--sheet", join(kept, "sheet.png")).hash, played.hash)
  assert.equal(report("inspect", home, tape, "--at", 20, "--json").at.tick, 20)
  assert.equal(report("fork", ".", tape, "--at", 200, "--keys", "ArrowLeft", "--policy", "dodger", "--save", other).verified ?? true, true)
  assert.equal(report("playtest", ".", "--policy", "dodger", "--trials", 20).runs, 20)
  const checked = report("check", ".", "--json")
  assert.ok(checked.passed, JSON.stringify(checked.checks.flatMap(({ findings }) => findings)))
  return played
}

/** A patch counts from the game's folder, so its own repository can apply it. */
function patches() {
  const project = readGame(home), knobs = findKnobs(project, ["REACH:4..20"]), changed = withValues(project, knobs, [12])
  const text = writePatch(changed), file = join(kept, "reach.patch")
  assert.match(text, /^--- a\/src\/moth\.blood\n\+\+\+ b\/src\/moth\.blood\n/)
  assert.deepEqual(withPatch(project, text).edits, changed.edits)
  writeFileSync(file, text)
  const batch = ["playtest", ".", "--policy", "still", "--trials", 50]
  assert.notDeepEqual(report(...batch, "--patch", file).metrics, report(...batch).metrics)
  const before = readFileSync(rules, "utf8")
  execFileSync("git", ["-C", home, "apply", "-p1", file])
  assert.match(readFileSync(rules, "utf8"), /REACH: i32 = 12/)
  writeFileSync(rules, before)
}

async function downloads() {
  const [made] = report("export", ".", "--version", 1, "--json").exports
  assert.equal(dirname(dirname(dirname(made.artifact))), join(root, ".rend/exports", name))
  report("export", "check", ".", "--version", 1, "--json")
  for (const file of [made.artifact, made.receipt]) {
    const text = readFileSync(file, "latin1")
    for (const place of [outside, basename(outside), basename(home)]) assert.ok(!text.includes(place), `${file} says where the game was`)
  }
  // The same files inside this repository make the same module.
  const copy = join(root, ".rend/qa", name)
  forget(copy)
  cpSync(home, copy, { recursive: true, filter: path => basename(path) !== ".git" })
  assert.deepEqual(readFileSync(await wasm(readGame(home))), readFileSync(await wasm(readGame(copy))))
}

/** Starts a command that keeps running, and waits for the address it prints. */
async function serve(...args) {
  const child = spawn(launcher, args.map(String), { cwd: home, stdio: ["ignore", "pipe", "pipe"] })
  let text = ""
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { text += data })
  const url = await until(() => {
    if (child.exitCode !== null) throw Error(text)
    return text.match(/^http:\S+/m)?.[0]
  })
  return { url, child, said: () => text }
}

async function until(ready) {
  for (let tries = 0; tries < 1200; tries++) {
    const answer = await ready()
    if (answer) return answer
    await sleep(100)
  }
  throw Error("Nothing happened for two minutes")
}

// Sending SIGINT only requests shutdown. A live command can still find the preview until its process exits.
async function stop(child) {
  child.kill("SIGINT")
  await until(() => child.exitCode !== null || child.signalCode !== null)
}

async function pages() {
  const dev = await serve("dev", ".", "--target", "web", "--no-open", "--paused", "--seed", 3)
  try {
    const { origin } = new URL(dev.url), current = async () => (await (await fetch(origin + "/preview")).json()).revision
    assert.equal((await fetch(dev.url)).status, 200)
    const first = await current(), before = readFileSync(rules, "utf8")
    // Nobody has the page open, so the command finds the preview by the game's folder and gets no answer from a player.
    assert.ok(readdirSync(join(root, ".rend/pixels")).some(file => file.startsWith(`.live-${name}.${dev.child.pid}.`)))
    writeFileSync(rules, before.replace("0x141832ff", "0x182034ff"))
    await until(async () => await current() !== first)
    writeFileSync(join(home, "luck/src/luck.blood"), "namespace luck\n\npub fn long() -> u32 { 900 }\n")
    const second = await current()
    await until(async () => await current() !== second)
    writeFileSync(rules, before)
    writeFileSync(join(home, "luck/src/luck.blood"), "namespace luck\n\npub fn long() -> u32 { 1800 }\n")
    await until(async () => await current() === first)
  } finally { await stop(dev.child) }
  fails(["live", ".", "status"], new RegExp(`No active preview for ${name}. Start ./rend dev \\. --paused first`))
  const share = await serve("share", ".", "--port", 0)
  try {
    const page = await until(async () => { const answer = await fetch(`${share.url}/${name}/`); return answer.status === 200 && answer.text() })
    assert.ok(page.includes(`"game":"${name}"`))
    await until(() => share.said().includes("Ready: " + name))
  } finally { await stop(share.child) }
  assert.match(rend("runs", "."), new RegExp(`Nobody has played ${name} .* \\./rend share '${home}'`))
}

try {
  make()
  found()
  const before = files()
  terminal()
  patches()
  await downloads()
  await pages()
  assert.deepEqual(files(), before, "a command wrote into the game's folder")
  assert.ok(!existsSync(join(home, ".rend")))
  console.log("Tested, played, checked, patched, exported, edited and shared a game in its own repository")
} finally { tidy() }
