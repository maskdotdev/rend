// node tests/games/bounded.mjs [--browser] [--mac]
// Satchel with a real save slot. No test touches the developer's own profile.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { replay } from "../../tools/pixels/agent.mjs"
import { native, web } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"

const home = mkdtempSync(join(tmpdir(), "bounded-")), folder = join(home, "game")
const config = join(folder, "export.json"), run = join(home, "run.sat")
const first = [1, 9, 2, 1, 3], second = [2, 4, 9, 3, 1, 2, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0]
const batch = words => Uint32Array.of(6, words.length, ...words)
const start = { room: 3, gold: 9, hearts: 4, start: 2 }
const initial = [1, 9, 5, 1, 0] // two presses clear the first room
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { encoding: "utf8" }))
process.env.BLOOD ??= execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()

function game() {
  cpSync("tests/games/satchel", folder, { recursive: true })
  const raw = JSON.parse(readFileSync(config))
  const save = { mac: "SatchelTrial", web: "satchel.trial", words: 16, schema: 2 }
  raw.tape.magic = ["SAT3"]
  const configure = (changes = {}) => writeFileSync(config, JSON.stringify({ ...raw, save: { ...save, ...changes } }))
  configure()
  assert.throws(() => readGame(folder), /cannot combine bounded saves/)
  delete raw.messages
  for (const bad of [{ words: 1024 }, { words: 0 }, { schema: 0 }, { schema: undefined }]) {
    configure(bad)
    assert.throws(() => readGame(folder), /save\.(words|schema)/)
  }
  configure()
  return readGame(folder)
}

async function check(project) {
  const world = await machine(project, true, true), opening = batch(first)
  for (const bad of [[], [0], [3], [1, 1000, 2, 1, 3], second.slice(0, 15)]) {
    assert.throws(() => world.reset(1, 0, 1, batch(bad)), /rend_open/)
  }
  world.reset(1, 0, 1, batch([1, 9, 0, 0, 3]))
  assert.equal(world.agent(0), 2, "the first decision needs the restored inventory")
  world.reset(1, 0, 1, opening)
  assert.deepEqual(world.observe(), start)
  assert.deepEqual([...world.request()], second)
  assert.equal(world.draw().readUInt32LE((22 * 64 + 8) * 4), 0xff4ad2ff)
  const before = world.s.slice()
  world.reset(1, 0, 1, batch(second))
  assert.deepEqual(world.s, before)
  assert.deepEqual([...world.request()], second)
  const tape = new world.codec.Tape(1, 0)
  world.reset(1, 0, 1, opening)
  while (world.outcome() === "running") {
    const keys = world.agent(0), data = tape.length ? undefined : opening
    world.tick(keys, 0, 0, data)
    assert.equal(world.request().length, 0, "seeded play tried to save")
    assert(tape.append(keys, 0, 0, data))
  }
  assert.throws(() => tape.append(0, 0, 0, opening), /only at the start/)
  const bytes = tape.encode(world.s)
  writeFileSync(run, bytes)
  const fresh = await machine(project)
  const result = replay(fresh, fresh.codec.openTape(bytes), 0)
  assert.deepEqual(result.at.metrics, start)
  assert.equal(result.outcome, "win")
  assert.equal(cli("replay", folder, run).hash, result.hash)
  cli("fork", folder, run, "--at", "0", "--recorded", "--keys", "Space", "--save", run + ".copy")
  assert.deepEqual(readFileSync(run + ".copy"), Buffer.from(bytes))
  console.log("ok   restored before the first decision and picture, replayed and forked", result.inputs, result.hash)
  return fresh
}

async function browser(project, world) {
  const html = readFileSync(await web(project))
  const module = "data:text/javascript;base64," + readFileSync("platform/web/save-store.mjs").toString("base64")
  const { chromium } = await loadPlaywright(), client = await chromium.launch()
  try {
    const page = await client.newPage(), url = "http://localhost/satchel"
    await page.route("http://localhost/**", route => route.fulfill({ contentType: "text/html",
      body: route.request().url() === url ? html : "<body></body>" }))
    await page.goto(url + "/storage")
    const slot = async words => page.evaluate(async ({ module, game, save, words }) => {
      const { openSaveStore } = await import(module)
      const store = await openSaveStore(game, save.web, save.words)
      try {
        const row = await store.load()
        if (words) await store.commit(row.head, Uint32Array.from(words))
        return { head: row.head, words: row.words && [...row.words] }
      } finally { store.close() }
    }, { module, game: project.id, save: project.save, words })
    async function waitForRoom(room) {
      for (let i = 0; i < 150; i++) {
        const error = await page.locator("#failure").textContent()
        if (error && await page.locator("#failure").isVisible()) throw Error(error)
        const row = await slot()
        if (row.words[0] === 2 && row.words[3] === room) return row
        await page.waitForTimeout(40)
      }
      assert.fail("Missing room " + room + " in " + JSON.stringify(await slot()))
    }
    await slot(initial)
    await page.goto(url)
    assert.equal((await waitForRoom(0)).head, 2)
    await page.keyboard.press("Space")
    await page.waitForTimeout(90)
    await page.keyboard.press("Space")
    const saved = await waitForRoom(1)
    assert.equal(saved.words[2], 12)
    const download = page.waitForEvent("download", { timeout: 5000 })
    await page.keyboard.press("v")
    const tape = world.codec.openTape(readFileSync(await (await download).path()))
    assert.deepEqual(tape.first, batch(initial))
    assert.equal(replay(world, tape).metrics.room, 1)
    await page.reload()
    await page.waitForFunction(() => document.getElementById("game").getContext("2d").getImageData(11, 22, 1, 1).data[0] === 255)
    assert.deepEqual(await slot(), saved)
    await slot([3, 123])
    await page.reload()
    await page.waitForSelector("#failure", { state: "visible", timeout: 5000 })
    assert.match(await page.locator("#failure").textContent(), /newer/)
    assert.deepEqual((await slot()).words, [3, 123])
    console.log("ok   Chromium migration, checkpoint, download, reload and refusal of a newer save")
  } finally { await client.close() }
}

try {
  const project = game(), world = await check(project)
  if (process.argv.includes("--browser")) await browser(project, world)
  if (process.argv.includes("--mac")) await mac(project, world)
} finally { rmSync(home, { recursive: true, force: true }) }

async function mac(project, world) {
  const app = await native(project, { qa: true, qaHeader: "tests/games/bounded_qa.h" })
  const path = join(home, project.id), recording = join(home, "window.sat")
  mkdirSync(path)
  const file = n => join(path, project.save.mac + "-" + n + ".save")
  // Write the previous release's file independently of the player.
  const body = Buffer.from(Uint32Array.of(0x31565352, 1, initial.length, ...initial).buffer)
  const digest = createHash("sha256").update(project.id + "\0" + project.save.mac + "\0").update(body).digest()
  writeFileSync(file(0), Buffer.concat([body, digest]))
  function play(words, room) {
    world.reset(1, 0, 1, batch(words))
    execFileSync(join(app, "Contents/MacOS", project.title), [], { timeout: 30000, env: {
      ...process.env, REND_SAVE_FOLDER: home, RECORDING: recording, EXPECTED_START: String(world.codec.worldHash(world.s)),
    } })
    const tape = world.codec.openTape(readFileSync(recording))
    assert.deepEqual(tape.first, batch(words))
    assert.equal(replay(world, tape).metrics.room, room)
  }
  const writer = join(home, "writer")
  execFileSync("xcrun", ["clang", "-fobjc-arc", "-framework", "Foundation", "tests/games/bounded_crash.m", "-o", writer])
  for (const before of [true, false]) {
    const env = { ...process.env, REND_SAVE_FOLDER: home }
    if (before) env.BEFORE_RENAME = "1"
    else delete env.BEFORE_RENAME
    const result = spawnSync(writer, [], { env, timeout: 10000 })
    assert.equal(result.signal, "SIGKILL", result.stderr.toString())
    assert.equal(existsSync(file(1)), !before)
    assert.equal(existsSync(join(path, project.save.mac + ".tmp")), before)
    // The real player must see the old or new *complete* generation and start the tape with that exact one.
    play(before ? initial : [2, 3, 9, 0, 1, 5, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0], 1)
    if (before) {
      writeFileSync(file(0), Buffer.concat([body, digest]))
      rmSync(file(1))
    }
  }
  const migrated = readFileSync(file(1)), checkpoint = readFileSync(file(0))
  const payload = data => Array.from({ length: data.readUInt32LE(8) }, (_, i) => data.readUInt32LE(12 + i * 4))
  assert.equal(payload(migrated)[0], 2)
  assert.equal(payload(checkpoint)[3], 1)
  play(payload(checkpoint), 1)
  // A torn newest file and an unfinished temporary write must leave the migration playable.
  writeFileSync(file(0), checkpoint.subarray(0, 13))
  writeFileSync(join(path, project.save.mac + ".tmp"), checkpoint.subarray(0, 19))
  play(payload(migrated), 1)
  assert.deepEqual(readFileSync(file(0)), checkpoint)
  console.log("ok   Mac migration, checkpoint, recording, reopen, two killed writes and recovery in a private folder")
}
