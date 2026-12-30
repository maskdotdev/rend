// node tests/pixels/worlds.mjs [CHECK]
// Checks typed worlds without a browser. The game in docs/worlds.md is built from that page, then broken in the
// ways a game can break.
// packets.mjs plays the same games in Chromium.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { inflateSync } from "node:zlib"
import { adopt, load, refusal } from "../../platform/web/pixel-preview.mjs"
import { recordings } from "../../platform/web/sound.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { fork } from "./reference-fork.mjs"
import { pageHost } from "../../tools/lib/embed.mjs"
import { playtest, replay } from "../../tools/pixels/agent.mjs"
import { artwork, sized, wasm, web } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { gameProject } from "../../tools/pixels/project.mjs"
import { playTrials } from "../../tools/pixels/worker.mjs"
import { quadCamera } from "../../tools/pixels/camera.mjs"
import { opened, packAtlas } from "../../tools/pixels/packet-art.mjs"
import { atlasPages } from "../../platform/web/quads.mjs"
import { block, forget, moth, tidy, tiles, unique } from "./moth.mjs"
import { arrivals, practice, tries } from "./practice.mjs"
import { layouts } from "../../tools/pixels/world.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), exec = promisify(execFile)
process.chdir(root)
mkdirSync(".rend/qa", { recursive: true })
const change = (before, after) => text => {
  assert.equal(text.split(before).length, 2, `the page no longer has '${before}'`)
  return text.replace(before, after)
}
const facts = ({ outcome, inputs, metrics, hash }) => ({ outcome, inputs, metrics, hash })

/** One native batch must match a Wasm run of each seed. */
async function agrees(project, policy, count, ticks = 14400) {
  const [world, batch] = await Promise.all([machine(project), playTrials(project, { seed: 1, count, policy, ticks, rows: true })])
  const names = { running: "unfinished" }
  for (const row of batch.rows) {
    const { outcome, ...run } = facts(playtest(world, { seed: row.seed, policy: project.policies.indexOf(policy), limit: ticks }))
    assert.deepEqual(facts(row), { outcome: names[outcome] ?? outcome, ...run }, `${project.name} ${policy} seed ${row.seed}`)
  }
  assert.ok(new Set(batch.rows.map(row => row.hash)).size > 1, "different seeds should end in different worlds")
  return batch
}

async function example() {
  const project = moth(), world = await machine(project)
  const [still, dodger] = await Promise.all([agrees(project, "still", 60), agrees(project, "dodger", 60)])
  assert.ok(dodger.wins > still.wins + 10, "the page's bot should be worth copying")

  const { bytes, ...run } = playtest(world, { seed: 3, policy: 0 }), tape = world.codec.openTape(bytes), at = run.inputs >> 1
  assert.deepEqual(facts(replay(world, tape)), facts(run))
  const branch = fork(world, tape, { at, input: [1, 0, 0], policy: 0 }), child = world.codec.openTape(branch.bytes)
  assert.deepEqual(facts(replay(world, child)), facts(branch))
  // The same branch on a machine that never ran the parent's bot, so no note can have crossed over.
  assert.deepEqual(facts(fork(await machine(project), tape, { at, input: [1, 0, 0], policy: 0 })), facts(branch))

  // Another input under a correct checksum and the old final hash.
  const other = new world.codec.Tape(tape.seed, tape.profile)
  world.reset(tape.seed)
  for (let tick = 0; tick < tape.length; tick++) {
    const [keys] = tape.at(tick), used = tick === at ? keys ^ 1 : keys
    other.append(used, 0, 0)
    world.tick(used)
  }
  const wrong = world.codec.openTape(other.encode(world.s))
  assert.notEqual(wrong.finalHash, tape.finalHash)
  assert.throws(() => replay(world, { ...wrong, finalHash: tape.finalHash }), /diverged/)
  const torn = bytes.slice()
  torn[30] ^= 1
  assert.throws(() => world.codec.openTape(torn), /checksum/)

  // An edit to the rules must not replay an older recording.
  const heavier = await machine(moth(change("1 + rend.below(seed ^ 0x9a3d", "2 + rend.below(seed ^ 0x9a3d")))
  assert.throws(() => replay(heavier, tape), /diverged/)
}

const NOTES = 32 // words a bot may keep, as rend.play.NOTES

/** The host's promise to a bot: it reads the world and changes only its notes. */
async function notes(project, policy) {
  const { instance: { exports: game } } = await WebAssembly.instantiate(readFileSync(await wasm(project, true)), {})
  game.__wasm_call_ctors()
  const words = game.rend_size() / 4, array = count => game.blood_alloc(count * 4, 16) >>> 0
  const [world, copy, output, plan] = [words, words, 16, NOTES].map(array)
  const view = (at, count) => new Uint32Array(game.memory.buffer, at, count)
  const step = (at, keys) => assert.equal(game.rend_advance(keys, 0, 0, 3, at, 1, plan, NOTES, at, 0, output, 16), 1)
  view(plan, NOTES).fill(7)
  assert.equal(game.rend_open(5, 0, 1, 0, world, 1, plan, NOTES, world, 0, output, 16), 1)
  assert.ok(view(plan, NOTES).every(note => note === 0), "a run must open without the notes of another")
  const inputs = []
  let used = false
  for (let tick = 0; tick < 400; tick++) {
    const before = view(world, words).slice()
    inputs.push(game.rend_agent(world, 1, policy, plan, NOTES) >>> 0)
    assert.deepEqual(view(world, words), before, `${project.name}: the bot changed the world at tick ${tick}`)
    used ||= view(plan, NOTES).some(Boolean)
    step(world, inputs.at(-1))
  }
  assert.ok(used, `${project.name}: this policy should keep notes`)
  assert.equal(game.rend_open(5, 0, 1, 0, copy, 1, plan, NOTES, copy, 0, output, 16), 1)
  view(plan, NOTES).fill(0xffffffff)
  for (const keys of inputs) step(copy, keys)
  assert.deepEqual(view(copy, words), view(world, words), `${project.name}: a replay without the bot ended in another world`)
}

/** Every way a world can go wrong is named when the developer module is built. */
async function broken() {
  const refused = (message, ...edit) => assert.rejects(wasm(moth(change(...edit)), true), message)
  const reset = "w = World { seed }\n"
  await Promise.all([
    refused(/World has padding after lit, at byte 5\. .*u32/, "tick: u32 = 0,", "tick: u32 = 0, lit: bool = false,"),
    refused(/World has padding after lights\[0\]\.lit, at byte 29\./, "speed: i32 = 0, drop", "lit: bool = false, speed: i32 = 0, drop"),
    refused(/World\.outcome depends on what the memory held before the run\. reset must assign/, reset, "w = World { seed, outcome: w.outcome }\n"),
    refused(/Opening a run trapped in memory full of ones\. .*reads a field before it assigns it/, reset, "let next = w.passed * 1000\n        w = World { seed, passed: next - next }\n"),
    refused(/World\.passed depends on .* before the run/, reset, "let old = w.passed; w = World { seed, passed: old }\n"),
    refused(/World\.draw drew nothing\. The quads renderer needs 1 to 1,024 quads/, "        c.solid(rend.Area { x: 0, y: 0, w: WIDTH, h: 180 }, 0x141832ff)\n", "        if w.seed == 7 { return }\n"),
    assert.rejects(wasm(moth(undefined, { renderer: "pixels" }), true), /World\.paint must fill the picture/),
    assert.rejects(wasm(moth(change(reset, "w = World { seed, passed: profile }\n"), { tape: { magic: ["MOT1"], extension: "moth", profile: 3 } }), true),
      /World\.profile gives 0 for a run that opened with profile 3, and reset builds another world from it/),
    // Blood itself keeps a bot out of the world.
    refused(/failed/, "notes[0] = 1 + safest(w).to_u32()", "w.passed = 1"),
  ])
}

/** A world larger than the first guess of the native worker, with fields of every size. */
async function large() {
  const project = moth(text => change("    x: i32 = 160,", "    x: i32 = 160, small: [u8; 4] = [7; 4], wide: u64 = 1, on: [bool; 4] = [true; 4], half: [u16; 2] = [3; 2], trail: [i32; 3000] = [0; 3000],")(
    change("        w.tick += 1\n", "        w.tick += 1\n        w.wide += w.tick.to_u64() << 30\n        w.small[2] = (w.tick & 255).to_u8()\n        w.on[1] = !w.on[1]\n        w.half[1] = 0xfffe\n        w.trail[w.tick.to_u64()] = 0 - w.x\n")(text)))
  await agrees(project, "dodger", 12)
}

function names() {
  const guard = (type, size, align) => `_Static_assert(sizeof(${type}) == ${size}, "");\n_Static_assert(_Alignof(${type}) == ${align}, "");\n`
  const header = "typedef uint8_t g_Kind;\ntypedef struct g_Foe {\n    int32_t x;\n    g_Kind kind;\n    bool on[2];\n} g_Foe;\n" + guard("g_Foe", 8, 4) +
    "typedef struct g_World {\n    uint32_t tick;\n    g_Foe foes[2][3];\n    double far;\n} g_World;\n" + guard("g_World", 64, 8)
  const world = layouts(header).get("g_World")
  const places = type => type.fields.map(({ name, at, counts, type }) => [name, at, type.size, ...counts])
  assert.deepEqual(places(world), [["tick", 0, 4], ["foes", 4, 8, 2, 3], ["far", 56, 8]])
  assert.deepEqual(places(world.fields[1].type), [["x", 0, 4], ["kind", 4, 1], ["on", 5, 1, 2]])
  // A layout that disagrees with the compiler's own numbers is not used.
  assert.equal(layouts(header.replace("== 64", "== 72")).get("g_World"), undefined)
  assert.equal(layouts(header.replace("double far", "g_Odd far")).get("g_World"), undefined)
}

function projects() {
  const settings = JSON.parse(block("export.json"))
  const refused = (extra, message) => assert.throws(() => gameProject({ ...settings, ...extra }, "export.json", root), message)
  refused({ reader: null }, /needs an object for reader/)
  refused({ reader: { entries: 0, bytes: 1 } }, /reader.entries from 1 to 4096/)
  refused({ reader: { entries: 1, bytes: 1.5 } }, /reader.bytes from 1 to 1048576/)
  refused({ reader: { limit: 1 } }, /unsupported reader setting 'limit'/)
  refused({ renderer: "pixels", words: 1, reader: { entries: 1, bytes: 1 } }, /typed world for reader/)
  refused({ history: 9 }, /has history, which needs a world of words/)
  refused({ backdrop: true }, /has backdrop, which needs a world of words/)
  refused({ audio: { rate: 8000 } }, /needs art to hold its audio/)
  refused({ renderer: "draw" }, /needs a renderer \(quads, pixels, sprites or stage\)/)
  refused({ presentation: { atlas: "atlas.jpg" } }, /project-relative atlas file/)
  for (const atlas of [[], Array(15).fill("tile.png")]) refused({ presentation: { atlas } }, /1 to 14 PNG/)
  for (const file of ["tile.webp", "../tile.png", null, { from: "tiles", art: "a.png" }]) {
    refused({ presentation: { atlas: ["a.png", file] } }, /project-relative atlas file/)
  }
  refused({ renderer: "stage", presentation: { atlas: ["tile.png"] } }, /needs an atlas file/)
  refused({ presentation: { sky: "sky.png" } }, /unsupported presentation setting 'sky'/)
  refused({ presentation: { atlas: "../../elsewhere/atlas.png" } }, /project-relative atlas file/)
  refused({ sounds: { table: "sound.mjs", recordings: { hit: "hit.wav" } } }, /recording for hit that ends in \.mp3/)
  for (const vibration of [null, [], {}, { 0: [10] }, { 32: [10] }, { "01": [10] }, { tap: [10] },
    { 1: 25 }, { 1: [] }, { 1: [0] }, { 1: [1.5] }, { 1: [20, 20] }, { 1: [20, -1, 20] },
    { 1: [1, 2, 3, 4, 5, 6, 7] }, { 1: [121] }, { 1: [120, 120, 120] }]) refused({ vibration }, /needs .*vibration/)
  const vibration = { 1: [20], 31: [50, 40, 50] }
  assert.deepEqual(gameProject({ ...settings, vibration }, "export.json", root).vibration, vibration)
  assert.match(refusal({}, { vibration }), /changed vibration.*Refresh/)
  const track = { file: "wind.wav" }
  refused({ music: null }, /object for music/)
  refused({ music: { tracks: [] } }, /list of music tracks/)
  refused({ music: { tracks: [track], fade: 0 } }, /music fade/)
  refused({ music: { tracks: [{ file: "../wind.wav" }] } }, /file for music track 1/)
  refused({ music: { tracks: [{ ...track, volume: 2 }] } }, /volume from 0 to 1/)
  refused({ music: { tracks: [{ ...track, loopStart: 2, loopEnd: 2 }] } }, /loopEnd after/)
  refused({ music: { tracks: [{ ...track, delay: 4 }] } }, /unsupported music track/)
  refused({ music: { tracks: [track] }, words: 8 }, /typed world for music/)
  refused({ buttons: { primary: "Jump" } }, /button for primary, which has no mask in controls/)
  assert.deepEqual(gameProject(settings, "export.json", join(root, "examples/moth")).buttons, { left: "←", right: "→" })
  // Fingers, controllers and the bot work without a word about them. Any world can ask for buttons.
  const { typed, words, history, demo, pad, touch, presentation } = gameProject(settings, "export.json", join(root, "examples/moth"))
  assert.deepEqual([typed, words, history, demo, pad, touch], [true, undefined, NOTES, true, true, true])
  assert.deepEqual([presentation.atlas, presentation.background, presentation.quads], [undefined, undefined, 1024])
  refused({ presentation: { clips: 1 } }, /true or false for clips/)
  refused({ presentation: { outlines: 0 } }, /true or false for outlines/)
  refused({ renderer: "stage", presentation: { clips: true } }, /unsupported presentation setting 'clips'/)
  refused({ presentation: { quads: 15 } }, /quads from 16 to 1048576/)
  refused({ presentation: { material: [0, 1, 1, 0] } }, /unsupported presentation setting 'material'/)
  // A list is one Canvas in either world. A history and old recordings still belong to a world of words.
  const list = gameProject({ ...settings, words: 9, history: 17, tape: { magic: ["ONE1", "TWO2"] } }, "export.json", root)
  assert.deepEqual([list.typed, list.words, list.history, list.frameSpan, list.frameWords], [false, 9, 17, 1, 40 + 8 * 1024])
  refused({ words: 9, presentation: { quads: 15 } }, /quads from 16 to 1048576/)
  // Every choice is checked, including an inactive one. A presenter may
  // select its own cache and pictures, never a different game or save.
  const pair = { ...settings, words: 9, history: 17, renderer: "pixels",
    presentations: { pixels: { backdrop: true }, quads: { quads: 4096 } } }
  const first = gameProject(pair, "export.json", root)
  const second = gameProject(pair, "export.json", root, "quads")
  assert.deepEqual([first.backdrop, first.presentation, second.backdrop, second.presentation.quads], [true, undefined, false, 4096])
  assert.deepEqual([first.words, first.history, first.tape], [second.words, second.history, second.tape])
  assert.throws(() => gameProject(pair, "export.json", root, "sprites"), /does not declare/)
  refused({ presentations: { pixels: {} } }, /default renderer/)
  refused({ presentations: { quads: {}, pixels: { backdrop: true } } }, /world of words/)
  refused({ ...pair, presentation: {} }, /cannot set both/)
  refused({ ...pair, presentations: { pixels: {}, quads: { words: 10 } } }, /unsupported presentation setting 'words'/)
  assert.throws(() => readGame("riftfall", { renderer: "stage" }), /does not declare/)
  const stage = gameProject({ ...settings, renderer: "stage" }, "export.json", join(root, "examples/moth")).presentation
  assert.deepEqual([stage.atlas, stage.background, stage.material], [undefined, undefined, [0, 1, 1, 0]])
  const counted = gameProject({ ...settings, renderer: "stage", words: 9, buttons: { left: "L" } }, "export.json", root)
  assert.deepEqual([counted.typed, counted.words, counted.history, counted.buttons], [false, 9, 0, { left: "L" }])
  // Two games may share a file, and every path becomes one from the repository.
  assert.equal(readGame("driftline").sounds.recordings.impact, "examples/foxfire/assets/impact.mp3")
  refused({ tape: { magic: ["ONE1", "TWO2"] } }, /exactly one tape magic/)
}

/** An earlier moment of a run comes back whole: the world, the bot's notes and the picture. The website rewinds this way. */
async function moments() {
  for (const [name, policy] of [["driftline", "hands"], ["foxfire", "pilot"]]) {
    const project = readGame(name), world = await machine(project, true), bot = project.policies.indexOf(policy)
    const on = ticks => { for (; ticks > 0; ticks--) world.tick(world.agent(bot)) }
    const now = () => ({ world: world.s.slice(), notes: world.notes.slice(), picture: Buffer.from(world.draw()) })
    world.reset(5)
    on(301)
    const early = now()
    assert.ok(early.notes.some(Boolean), "this bot keeps notes")
    on(120)
    const late = now()
    assert.ok(!late.picture.equals(early.picture))
    world.restore(early.world)
    world.notes.set(early.notes)
    assert.deepEqual(now(), early, name)
    on(120)
    assert.deepEqual(now(), late, name + " must go on the same")
  }
}

async function refusals() {
  const fails = (message, ...args) => assert.rejects(exec("./rend", args), error => error.code === 1 && message.test(error.stderr), args.join(" "))
  const dir = mkdtempSync(join(root, ".rend/qa/refused-")), tape = join(dir, "run.drf"), old = join(dir, "old.drf")
  forget(dir)
  await exec("./rend", ["playtest", "driftline", "--policy", "idle", "--save", tape])
  const bytes = readFileSync(tape)
  bytes.write("DRF1")
  writeFileSync(old, bytes)
  const retired = /This is a DRF1 recording\. It comes from an earlier version of this game, whose world held other fields/
  await Promise.all([fails(retired, "replay", "driftline", old, "--rematch", "--target", "web"),
    fails(retired, "replay", "driftline", old), fails(retired, "inspect", "driftline", old), fails(retired, "fork", "driftline", old, "--recorded", "--at", "1", "--keys", "none"),
    fails(/--browser goes with --evidence/, "replay", "driftline", tape, "--target", "web", "--browser", "chromium")])
}

/** Several pages travel in one block of artwork and arrive in order. */
async function pages() {
  const missing = moth(change("        // Between two ticks", "        c.page(1) //"))
  await assert.rejects(wasm(missing, true), /World.draw chose a missing page.*Canvas.page/)
  const { game, repaint } = tiles(), world = await machine(game, true)
  world.reset(1)
  const list = world.frame(256), draw = await quadCamera(game)
  const colors = draw(list, game.width, game.height)
  assert.deepEqual([...colors.slice(0, 4)], [255, 0, 0, 255])
  assert.deepEqual([...colors.slice(400, 404)], [0, 255, 0, 255])
  world.tick(0)
  assert.throws(() => world.frame(256), /missing page.*Canvas.page/)
  const path = await artwork(game), { atlas } = opened(readFileSync(path))
  assert.deepEqual(atlas, ["a.png", "b.png"].map(file => readFileSync(join(game.home, file))))
  const parts = packAtlas(atlas)
  assert.match((await built(game)).script, /Invalid atlas page count/)
  assert.throws(() => atlasPages(parts.subarray(0, -1)), /Missing atlas page 1/)
  assert.throws(() => packAtlas([Buffer.alloc(8 << 20), Buffer.alloc(8 << 20)]), /16 MiB/)
  repaint([0, 0, 255])
  assert.notEqual(await artwork(game), path)
  repaint([0, 0, 255], 15)
  await assert.rejects(artwork(game), /b.png.*multiple of 8/)

  // The file and the one-element list are the very same recipe and export.
  const single = moth(undefined, { presentation: { atlas: "@examples/sunskip/assets/atlas.png" } })
  const settings = JSON.parse(block("export.json"))
  const one = { ...single, ...gameProject({ ...settings, presentation: { atlas: [single.presentation.atlas] } }, "export.json", join(root, single.home)) }
  assert.deepEqual(one, single)
  assert.equal(await web(one), await web(single))
  assert.doesNotMatch((await built(single)).script, /Invalid atlas page count|REND_ONLY_MATERIAL/)
  const preview = await built(single, { preview: true })
  assert.match(preview.script, /Invalid atlas page count/)
  assert.match(preview.script, /REND_ONLY_MATERIAL/)
  const effect = moth(undefined, { presentation: { fragment: ["pond.frag"] } })
  const shader = join(root, effect.home, "pond.frag")
  const pond = readFileSync(join(root, "templates/materials/pond.frag"), "utf8")
  writeFileSync(shader, pond)
  const ordered = await built(effect)
  assert.match(ordered.script, /REND_ONLY_MATERIAL/)
  assert.doesNotMatch(ordered.script, /Invalid atlas page count|REND_SPLIT/)
  assert.match((await built(effect, { preview: true })).script, /REND_SPLIT/)
  writeFileSync(shader, "#define REND_SPLIT 1\n" + pond)
  assert.match((await built(effect)).script, /REND_SPLIT/)
}

/** What a page carries, taken apart as its presenter does it. */
async function media() {
  const parts = async project => {
    const packed = readFileSync(await artwork(project)), raw = inflateSync(packed.subarray(4)), tail = raw.length - 44
    assert.equal(raw.length, packed.readUInt32LE(0))
    let at = raw.readUInt32LE(tail + 4)
    const own = raw.subarray(0, at)
    return [own, ...[12, 16, 20, 24].map(word => raw.subarray(at, at += raw.readUInt32LE(tail + word)))]
  }
  const [own, vert, frag, atlas, lake] = await parts(readGame("driftline"))
  assert.equal(own.length, 0)
  assert.ok(atlas.equals(readFileSync("examples/driftline/assets/atlas.png")) && lake.equals(readFileSync("examples/driftline/assets/coast.webp")))
  assert.match(frag.toString(), /#line 4\n/)
  assert.ok(!vert.includes("REND_SIZED_STAGE 1") && !frag.includes("//"), "comments only make a page larger")
  // A game without pictures gets empty ones of the size that every presenter expects.
  const [, sized, , blank, dot] = await parts(moth(undefined, { renderer: "stage" })), size = png => [png.readUInt32BE(16), png.readUInt32BE(20)]
  assert.match(sized.toString(), /^#define REND_SIZED_STAGE 1\n/)
  assert.deepEqual([blank, dot].map(size), [[1024, 512], [1, 1]])
  const [, , quads, small, none] = await parts(moth())
  assert.ok(!quads.includes("REND_MATERIAL 1") && !quads.includes("//"))
  assert.deepEqual([small, none].map(size), [[8, 8], [1, 1]])
  // Every sound that a table names is in the package.
  for (const name of ["driftline", "foxfire"]) {
    const { sounds } = readGame(name), { cues } = await import(join(root, sounds.table))
    assert.deepEqual(recordings(cues).sort(), Object.keys(sounds.recordings).sort(), name)
  }
}

/** The same picture with the feature off, on but unused, and with a window left open for one tick. */
async function clips() {
  const missing = moth(change("        c.solid(", "        c.clip(rend.area(0, 0, 10, 10))\n        c.solid("))
  await assert.rejects(wasm(missing, true), /Enable presentation\.clips/)
  const plain = moth(), game = moth(change("        c.solid(", `        if w.tick == 1 { c.clip(rend.area(12, 16, 120, 90)) }
        if w.tick == 2 {
            for i in 0..256 {
                c.clip(rend.area(i.to_i32(), 0, 1, 10))
                c.unclip()
            }
        }
        c.solid(`), { presentation: { clips: true, quads: 16 } })
  const a = await machine(plain, true), b = await machine(game, true)
  await agrees(game, "dodger", 2)
  const shaders = async project => opened(readFileSync(await artwork(project)))
  const base = await shaders(plain), made = await shaders(game)
  assert.ok(!base.vertex.includes("uBoxes") && !base.fragment.includes("vEdges"))
  assert.ok(made.vertex.includes("uBoxes") && made.fragment.includes("vEdges"))
  a.reset(5)
  b.reset(5)
  const first = a.frame(256).slice()
  assert.deepEqual(b.frame(256), first)
  b.tick(0)
  const frame = b.frame(256)
  assert.equal(frame[38], 1)
  assert.deepEqual([...frame.slice(-4)], [12, 16, 132, 106].map(n => n * 256))
  const pixels = (await quadCamera(game))(frame, 320, 180)
  assert.equal(pixels[0], 0)
  assert.equal(pixels[4 * (16 * 320 + 12)], 0x14)
  b.tick(0)
  assert.throws(() => b.frame(256), /at most 255 different clip boxes/)
  b.reset(5)
  assert.deepEqual(b.frame(256), first)
}

/** One typed world under every renderer. Its rules, recording and bot must not notice. */
async function renderers() {
  const paint = `    fn paint(w: Self, before: Self, blend: u32, art: [u32], mut pixels: [u32]) {
        for i in 0..pixels.len() { pixels[i] = rend.pixels.opaque(0x141832) }
        rend.rect(mut pixels, 320, w.x - 6, GROUND - 4, 12, 8, rend.pixels.color(0xe8ecff), 255)
    }

    fn keep(`
  const seen = []
  for (const renderer of ["quads", "pixels", "sprites", "stage"]) {
    const project = moth(change("    fn keep(", paint), { renderer }), world = await machine(project, true)
    const { bytes, ...run } = playtest(world, { seed: 3, policy: 0 }), picture = world.draw()
    assert.equal(world.outcome() !== "running", true)
    // The ground, eight lights and the moth. A list has no more words than it needs.
    assert.equal(picture.length, renderer === "quads" ? 4 * (40 + 8 * 10) : renderer === "pixels" ? 320 * 180 * 4 : 12328 * 4)
    if (renderer === "pixels") assert.equal(picture.readUInt32LE(4 * (160 * 320 + world.s[4])), 0xffffece8, "the moth is where the rules put it")
    seen.push([Buffer.from(bytes).toString("hex"), run])
    const page = readFileSync(await web(project))
    assert.ok(page.length < 32000, renderer + " takes too much for a small game")
    if (renderer === "quads") assert.doesNotMatch(pageHost(page.toString()), /REND_VARIANTS|REND_SIMPLE/,
      "a fixed page without adaptive pictures must not ship the variant linker")
  }
  for (const other of seen) assert.deepEqual(other, seen[0])
}

/** A demo is a run of the first policy with its notes. It never waits and asks for the next one at its end. */
async function demos() {
  for (const project of [moth(), readGame("foxfire")]) {
    const world = await machine(project), { inputs, hash } = playtest(world, { seed: 6, policy: 0, limit: 20000 })
    const live = await sized(project).then(async all => load(all, readFileSync(await wasm(project)), []))
    const view = name => new Uint32Array(live.game.memory.buffer, live.at[name], live.size[name])
    const session = [live.at.run, 1, live.at.history, NOTES, live.at.previous, 1, live.at.output, 16]
    assert.equal(live.game.rend_open(6, 0, 1, 2, ...session), 1)
    let ticks = 0
    for (; ticks < 20000; ticks++) {
      assert.equal(live.game.rend_advance(0, 0, 0, 1, ...session), 1)
      if (view("output")[0] & 128) break
    }
    assert.deepEqual([ticks, world.codec.worldHash(view("run"))], [inputs, hash], project.name)
  }
}

/** A running session may move into new rules, but only while its bytes mean the same. */
async function adoption() {
  const build = async project => ({ ...await sized(project), code: readFileSync(await wasm(project)) })
  const [first, faster, swapped, trap] = await Promise.all([moth(), moth(change("w.x + 2, WIDTH", "w.x + 6, WIDTH")),
    moth(change("tick: u32 = 0, seed: u32 = 0, outcome", "seed: u32 = 0, tick: u32 = 0, outcome")),
    moth(change("        w.tick += 1\n", "        w.tick += 1\n        if w.seed == 41 { w.passed = w.passed / (w.tick - w.tick) }\n"))].map(build))
  assert.equal(first.words, faster.words)
  assert.equal(refusal(first, faster), undefined)
  assert.equal(first.words, swapped.words, "the size cannot tell these two apart")
  assert.match(refusal(first, swapped), /fields of World changed/)
  assert.match(refusal(first, { ...faster, keys: 7 }), /export.json changed keys/)
  // The page and the preview each decide what needs a restart, so their lists must be the same.
  const [page, preview] = [["platform/web/pixel-preview.mjs", /const BUILT = \[([^\]]*)\]/], ["tools/export/projects/src/dev_build.blood", /DEV_BUILT: \[str; \d+\] = \[([^\]]*)\]/]]
    .map(([file, list]) => readFileSync(new URL("../../" + file, import.meta.url), "utf8").match(list)[1].match(/\w+/g))
  assert.deepEqual(preview, page)
  assert(page.length > 20)

  const live = await load(first, first.code, []), view = name => new Uint32Array(live.game.memory.buffer, live.at[name], live.size[name])
  const session = [live.at.run, 1, live.at.history, NOTES, live.at.previous, 1, live.at.output, 16]
  assert.equal(live.game.rend_open(41, 0, 1, 0, ...session), 1)
  for (let tick = 0; tick < 50; tick++) assert.equal(live.game.rend_advance(2, 0, 0, 0, ...session), 1)
  live.game.rend_rest(live.at.output, 16)
  view("history")[3] = 77
  const read = () => ({ game: live.game, run: view("run"), history: view("history"), previous: view("previous"), output: view("output"), seed: 41, profile: 0, version: 1, access: 0 })
  const before = view("run").slice(), next = adopt(await load(faster, faster.code, []), read())
  const moved = () => new Uint32Array(next.game.memory.buffer, next.at.run, next.size.run)
  assert.deepEqual(moved(), before, "a swap must not play a tick")
  assert.deepEqual(new Uint32Array(next.game.memory.buffer, next.at.history, NOTES)[3], 77, "a bot keeps its notes")
  const go = keys => next.game.rend_advance(keys, 0, 0, 0, next.at.run, 1, next.at.history, NOTES, next.at.previous, 1, next.at.output, 16)
  go(0)
  assert.deepEqual(moved(), before, "a run that rests must go on resting")
  go(2)
  assert.equal(moved()[4], Math.min(before[4] + 6, 319))
  const doomed = await load(trap, trap.code, [])
  assert.throws(() => adopt(doomed, read()))
  assert.deepEqual(view("run"), before)
}

/** What the short script of a page unpacks and adds to it. */
async function started(html) {
  const failure = {}, host = { textContent: html.match(/id="host">([^<]*)</)[1], remove() { gone = true } }
  let gone = false, child
  const document = { getElementById: id => ({ host, failure })[id], createElement: () => ({}), body: { append(element) { child = element } } }
  const run = Object.getPrototypeOf(async () => {}).constructor
  await new run("document", html.match(/<script type="module">([^]*?)<\/script>/)[1])(document)
  assert.ok(gone && child?.type === "module", failure.textContent)
  return child.textContent
}

/** A built page and the script inside it. */
async function built(project, options) {
  const html = readFileSync(await web(project, options), "utf8")
  const script = pageHost(html)
  assert.equal(await started(html), script, "the page starts another program than its tools read")
  return { html, script }
}

/** Opens a real page with stand-ins for the parts of a browser. Its clock and its events are ours. */
async function browse({ html, script }, { coarse = true } = {}) {
  const element = (fields = {}) => Object.assign(new EventTarget(), { hidden: true, children: [], append(...list) { this.children.push(...list) },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 180 }), setPointerCapture() {} }, fields)
  let next, drawn = 0, now = 0
  const blobs = new Map()
  // Enough of WebGL 2 for the renderer to check its program and count what it draws.
  const uniforms = ["uStage", "uScreen", "uAtlas", "uBack"].map(name => ({ name }))
  const gl = new Proxy({ drawingBufferWidth: 320, drawingBufferHeight: 180, isContextLost: () => false,
    getExtension: () => null, getError: () => 0, getProgramParameter: (_, name) => name === "ACTIVE_UNIFORMS" ? uniforms.length : true, getActiveUniform: (_, i) => uniforms[i],
    getParameter: () => 4096, NO_ERROR: 0, drawArraysInstanced: (_, first, corners, count) => { drawn += count } },
  { get: (target, name) => name in target ? target[name] : /^[A-Z_0-9]+$/.test(name) ? name : () => ({}) })
  const elements = { game: element({ clientWidth: 320, clientHeight: 180, getContext: kind => kind === "webgl2" ? gl : { putImageData() {} } }), failure: element(), app: element(),
    ...Object.fromEntries(["note", "pads"].filter(id => html.includes(`id="${id}"`)).map(id => [id, element()])), bundle: { textContent: html.match(/id="bundle">([^<]*)</)[1], remove() {} } }
  const document = Object.assign(new EventTarget(), { fullscreenElement: null, getElementById: id => elements[id], createElement: () => element({ click() {} }) })
  const window = new EventTarget()
  const globals = { document, window, location: { search: "?seed=3&test", hash: "", origin: "http://localhost" }, matchMedia: () => ({ matches: coarse }), ResizeObserver: class { observe() {} }, ImageData: class {},
    addEventListener: window.addEventListener.bind(window), requestAnimationFrame: callback => { next = callback }, cancelAnimationFrame() {},
    setTimeout() {}, URL: Object.assign(class extends URL {}, { createObjectURL: data => { const url = "blob:http://localhost/" + blobs.size; blobs.set(url, data); return url }, revokeObjectURL() {} }), navigator: {},
    fetch: async url => new Response(blobs.get(url)), createImageBitmap: async blob => {
      const page = Buffer.from(await blob.arrayBuffer()), webp = page[0] === 82 && page.readUInt32LE(21)
      return { width: webp ? (webp & 16383) + 1 : page.readUInt32BE(16), height: webp ? (webp >> 14 & 16383) + 1 : page.readUInt32BE(20), close() {} }
    } }
  new Function(...Object.keys(globals), script)(...Object.values(globals))
  while (!next && elements.failure.hidden) await new Promise(setImmediate)
  assert.ok(elements.failure.hidden, elements.failure.textContent)

  const send = (to, type, fields) => to.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields))
  const key = (code, type = "keydown") => send(window, type, { code, repeat: false })
  const ticks = count => { for (; count > 0; count--) next(now += 1000 / 60); assert.ok(elements.failure.hidden, elements.failure.textContent) }
  const finger = (target, type) => send(target, type, { button: 0, pointerId: 7, pointerType: "touch" })
  const saved = async () => new Uint8Array(await [...blobs.values()].at(-1).arrayBuffer())
  return { ...elements, ...window.rendTest, window, key, ticks, finger, saved, drawn: () => drawn }
}

async function page() {
  const project = moth(), files = await built(project)
  assert.doesNotMatch(files.script, /vibrate|playEffect|hapticActuators|Vibration/)
  // Live reload can add a second background, a material or a clip. The fixed page
  // still checks each list, but needs none of those upload paths.
  const preview = await built(project, { preview: true })
  for (const feature of [/Invalid background list/, /getUniformBlockIndex/, /UNIFORM_BUFFER/, /\.upload\(/]) {
    assert.doesNotMatch(files.script, feature)
    assert.match(preview.script, feature)
  }
  const { stats, snapshot, waiting, note, pads, key, ticks, finger, saved, drawn, packets } = await browse(files)
  ticks(30)
  assert.deepEqual([stats().recorded, waiting(), note.textContent.split("\n")[0]], [0, true, "Moth"])
  assert.ok(drawn() > 0, "the waiting run is on screen")
  assert.equal(drawn(), packets()[32] - 1, "the opaque floor became the clear and the still list drew only once")

  // One button for each thumb. Each says its own key and nothing else.
  const [left, right] = pads.children.map(group => group.children[0])
  assert.deepEqual([left.textContent, right.textContent], ["←", "→"])
  const inputs = []
  const expect = (keys, count) => { ticks(count); for (; count > 0; count--) inputs.push(keys) }
  finger(right, "pointerdown")
  expect(2, 10)
  finger(right, "pointerup")
  key("ArrowLeft")
  expect(1, 5)
  key("ArrowLeft", "keyup")
  expect(0, 3)
  key("Escape")
  ticks(20)
  assert.deepEqual([stats().recorded, waiting(), note.textContent.split("\n")[0]], [inputs.length, true, "Paused"])
  key("ArrowRight")
  do ticks(1); while (!waiting())
  assert.match(note.textContent, /^The run is over/)

  // The waiting is not in the recording, so the terminal ends in the same world.
  key("KeyV")
  const world = await machine(project), tape = world.codec.openTape(await saved())
  for (const [tick, keys] of inputs.entries()) assert.equal(tape.at(tick)[0], keys, "input " + tick)
  assert.equal(tape.length, stats().recorded)
  const { outcome, hash } = replay(world, tape)
  assert.deepEqual([outcome, hash], ["loss", world.codec.worldHash(snapshot())])

  // A new press starts another run, once the old one has settled.
  key("ArrowRight", "keyup")
  ticks(1)
  key("ArrowRight")
  ticks(2)
  assert.equal(stats().recorded, tape.length)
  key("ArrowRight", "keyup")
  ticks(40)
  key("ArrowRight")
  ticks(3)
  assert.ok(stats().recorded <= 3 && !waiting())
}

/** A small game of words with one key. */
function counter(settings) {
  const home = mkdtempSync(join(root, ".rend/qa/counter-")), name = unique("counter")
  forget(home, join(root, ".rend/pixels", name))
  mkdirSync(join(home, "src"))
  writeFileSync(join(home, "package.blood"), `Package { name: "${name}", caps: [], deps: [Dep { name: "rend" }] }\n`)
  writeFileSync(join(home, "src/counter.blood"), `namespace ${name}

pub fn reset(seed: u32, profile: u32, mut s: [u32]) -> u32 {
    s[0] = 0
    1
}
pub fn tick(keys: u32, x: u32, y: u32, mut s: [u32]) -> u32 {
    s[0] = keys
    1
}
pub fn paint(s: [u32], prev: [u32], alpha: u32, mut pixels: [u32]) -> u32 { 1 }
`)
  return { name, home: relative(root, home), renderer: "pixels", ...gameProject({ renderer: "pixels", id: "org.example.counter", title: "Counter",
    display: "Counter", description: "Hold the key.", width: 16, height: 16, words: 1, keys: 1, bindings: { Space: 1 }, controls: { primary: 1 }, ...settings }, "export.json", home) }
}

/** The words and the buttons over the picture are separate. A page carries only the half that its game uses. */
async function overlay() {
  const halves = {
    words: [/id="note"/, /#note \{/, /to go on/],
    pads: [/id="pads"/, /#pads\b/, /"pad-"/, /"pointer"\s*\+/],
  }
  const carries = async (project, expected, options) => {
    const files = await built(project, options), all = files.html + files.script
    for (const [half, marks] of Object.entries(halves)) {
      for (const mark of marks) assert.equal(mark.test(all), expected.includes(half), `${project.title} ${JSON.stringify(project.buttons)} ${half} ${mark}`)
    }
    assert.doesNotMatch(files.html, /@media[^{}]*\{\s*\}/)
    return files
  }
  const typed = moth(), bare = { ...typed, buttons: {} }
  const full = await carries(typed, ["words", "pads"]), quiet = await carries(bare, ["words"])
  assert.ok(Buffer.byteLength(quiet.html) < Buffer.byteLength(full.html))
  for (const options of [{ online: true }, { preview: true }, { playtest: true }]) await carries(bare, ["words"], options)
  // A stage that fills the screen moves the buttons in a style sheet of its own.
  const resized = moth(undefined, { screen: { min: [160, 90], max: [1280, 720] } })
  await carries(resized, ["words", "pads"])
  await carries({ ...resized, buttons: {} }, ["words"])
  const numbered = counter({ buttons: { primary: "Go" } })
  const padded = await carries(numbered, ["pads"])
  for (const buttons of [{}, undefined]) await carries({ ...numbered, buttons }, [])

  // Without a button the words still know a finger from a keyboard, and a finger that comes late.
  const begin = "Press ← to start", desk = await browse(quiet, { coarse: false }), phone = await browse(quiet)
  desk.ticks(1)
  phone.ticks(1)
  assert.equal(desk.note.textContent, ["Moth", typed.description, begin].join("\n"))
  assert.equal(phone.note.textContent, "Moth\nTap to start")
  desk.finger(desk.window, "pointerdown")
  desk.ticks(1)
  assert.equal(desk.note.textContent, "Moth\nTap to start")

  const { note, key, ticks, waiting, stats, saved } = await browse(quiet, { coarse: false })
  key("ArrowRight")
  ticks(5)
  assert.ok(note.hidden && !waiting())
  key("ArrowRight", "keyup")
  key("Escape")
  ticks(20)
  assert.equal(note.textContent, "Paused\nPress ← to go on")
  key("ArrowRight")
  ticks(1)
  for (let left = 14400; !waiting(); left--) {
    assert.ok(left, "the run should end")
    ticks(1)
  }
  assert.match(note.textContent, /^(The run is over|You made it)\nPress ← to play again$/)
  assert.ok(stats().recorded > 5)
  key("KeyV")
  const again = await browse(await carries(bare, ["words"], { tape: await saved() }), { coarse: false })
  again.ticks(1)
  assert.deepEqual([again.stats().watching, again.note.textContent, again.note.className], [true, "Replay. Press ← to take over", "small"])
  again.key("ArrowRight")
  again.ticks(1)
  assert.ok(!again.stats().watching && again.note.hidden)

  // Buttons without words. The first finger brings them, and each holds its key.
  const game = await browse(padded, { coarse: false }), [button] = game.pads.children.flatMap(group => group.children)
  assert.ok(game.pads.hidden)
  game.finger(game.window, "pointerdown")
  assert.ok(!game.pads.hidden)
  assert.equal(button.textContent, "Go")
  game.finger(button, "pointerdown")
  game.ticks(2)
  assert.deepEqual([...game.snapshot()], [1])
  game.finger(button, "pointerup")
  game.ticks(2)
  assert.deepEqual([...game.snapshot()], [0])
}

/** The public commands, from a package to the check of what is inside it. */
async function packages() {
  const out = mkdtempSync(join(root, ".rend/qa/exports-")), rend = async (...args) => JSON.parse((await exec("./rend", args)).stdout)
  forget(out)
  for (const name of ["driftline", "foxfire"]) {
    const { exports: [made] } = await rend("export", name, "--version", "3", "--out", out, "--json")
    assert.deepEqual([made.target, made.renderer, made.files.map(file => file.name)], ["web", "stage", ["game.wasm", "game.rpk"]])
    const { results, play } = await rend("export", "check", name, "--version", "3", "--runs", "3", "--out", out, "--json")
    assert.deepEqual([results.length, play.runs, results[0].sha256], [1, 3, made.sha256])
  }
  const page = join(out, "foxfire/v3/web/index.html"), text = readFileSync(page, "utf8")
  writeFileSync(page, text.replace("<title>", "<title >"))
  await assert.rejects(rend("export", "check", "foxfire", "--version", "3", "--out", out), /changed after export/)

  // A game without art is little more than its rules and the player.
  const small = readFileSync(await web(moth()))
  assert.ok(small.length < 32000, `the Moth takes ${small.length} bytes`)

  // What only its author needs stays out of it. Each mark is found in the build that asks for that part.
  const all = async options => Object.values(await built(moth(), options)).join("\n"), offline = await all()
  for (const [option, mark] of Object.entries({ preview: /pixel-preview\.mjs/, playtest: /keepalive/, pace: /EXT_disjoint_timer_query/, online: /rel="preload"/ })) {
    assert.match(await all({ [option]: true }), mark)
    assert.doesNotMatch(offline, mark, `an offline page carries its ${option} part`)
  }
  assert.doesNotMatch(offline, /\bfetch\(|\bimport\(|XMLHttpRequest|WebSocket|sendBeacon|serviceWorker|indexedDB/, "an offline page can reach something outside")
  const names = async project => WebAssembly.Module.exports(new WebAssembly.Module(readFileSync(await wasm(project)))).map(({ name }) => name)
  const extra = /practice|press/, exported = await names(moth())
  assert.ok((await names({ ...moth(), typedPractice: true })).some(name => extra.test(name)))
  assert.deepEqual(exported.filter(name => extra.test(name)), [])
}

const checks = {
  names, projects, media, pages, clips, renderers, demos, adoption, page, overlay, packages, example, broken, large, refusals,
  notes: async () => { await notes(moth(), 0); await notes(readGame("foxfire"), 0); await notes(readGame("driftline"), 4) },
  driftline: async () => { for (const policy of readGame("driftline").policies) await agrees(readGame("driftline"), policy, 12) },
  foxfire: async () => { for (const [policy, count] of [["idle", 12], ["survivor", 12], ["pilot", 6]]) await agrees(readGame("foxfire"), policy, count) },
  moments, practice, tries, arrivals,
}
const [chosen] = process.argv.slice(2)
if (chosen) {
  try { await checks[chosen]() }
  finally { tidy() }
} else {
  // Playing blocks a process, so each check gets one of its own.
  const left = Object.keys(checks)
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let name; (name = left.shift());) {
      await exec(process.execPath, [fileURLToPath(import.meta.url), name], { maxBuffer: 1 << 26 }).then(() => console.log(`ok ${name}`),
        error => { console.error(`FAIL ${name}\n${error.stderr}`); process.exitCode = 1 })
    }
  }))
}
