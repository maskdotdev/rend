// node --test tests/pixels/motion.mjs
// Plays tests/games/bell, which uses every part of engine/motion, and reads what it draws. A hammer has to be down
// in the tick that counts the blow and must not tremble while the hit-stop holds it. engine/motion/src/motion_tests.blood
// has the numbers.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { machine } from "../../tools/pixels/machine.mjs"
import { gameProject } from "../../tools/pixels/project.mjs"
import { forget, tidy, unique } from "./moth.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
after(tidy)
const exec = promisify(execFile)
const rend = async (...args) => JSON.parse((await exec("./rend", args.map(String))).stdout)

/** The fixture under its own name, after `edit` changed it. Blood exports nothing from a folder named tests. */
function bell(edit = text => text) {
  mkdirSync(".rend/qa", { recursive: true })
  const home = mkdtempSync(".rend/qa/bell-"), name = unique("bell"), rules = join(home, "src/bell.blood")
  forget(home, ...["recorders", "workers", "pixels"].map(kind => join(".rend", kind, name)))
  cpSync("tests/games/bell", home, { recursive: true })
  const rename = (file, before, edit = text => text) => writeFileSync(file, edit(readFileSync(file, "utf8")).replace(before + "bell", before + name))
  rename(join(home, "package.blood"), 'name: "')
  rename(rules, "namespace ", edit)
  const project = JSON.parse(readFileSync(join(home, "export.json")))
  return { name, home: relative(".", home), renderer: project.renderer, ...gameProject(project, "export.json", home) }
}

const HAMMER = 48, BELL = 0, FLASH = 72 // where their pictures begin in the atlas, all in the top row
const DOWN = 16000, STILL = 8
/** The quads of one picture, each as its 8 words. */
function quads(world, blend) {
  const frame = world.draw(blend), words = new Uint32Array(frame.buffer, frame.byteOffset, frame.byteLength / 4)
  return Array.from({ length: words[32] }, (_, i) => [...words.subarray(40 + i * 8, 48 + i * 8)])
}
const kind = quad => quad[7] & 255, turn = quad => (quad[7] >> 16) // signed, so a wind-up is below 0
const sprites = (list, x) => list.filter(quad => kind(quad) === 1 && quad[3] === x)
const sparks = list => list.filter(quad => kind(quad) !== 1 && quad[7] & 256)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Plays one run and gives `look` the pictures on the way to every tick, with how many ticks ago the last blow counted. */
async function watch(game, policy, look) {
  const world = await machine(game, true, true)
  world.reset(1)
  let blows = 0, since = Infinity, tick = 0
  for (; world.outcome() === "running"; tick++) {
    assert.ok(tick < 2000, "the run has no end")
    world.tick(world.agent(policy), 0, 0, undefined, false)
    const { rung, clashes } = world.observe()
    since = rung + clashes > blows ? 0 : since + 1
    blows = rung + clashes
    look([0, 64, 128, 192, 256].map(blend => quads(world, blend)), since, world)
  }
  return { blows, outcome: world.outcome() }
}

/** What moves on the way through a tick, by what it is. */
const moving = pictures => ({ hammer: pictures.some(list => !same(sprites(list, HAMMER), sprites(pictures[0], HAMMER))),
  bell: pictures.some(list => !same(sprites(list, BELL), sprites(pictures[0], BELL))),
  sparks: pictures.slice(1).every((list, i) => !same(sparks(list), sparks(pictures[i]))) })

const game = bell()

test("the hammer is down in the tick that counts the blow, and nothing flashes before", async () => {
  for (const [policy, blows, outcome] of [[0, 6, "win"], [1, 2, "loss"]]) {
    let counted = 0
    const run = await watch(game, policy, (pictures, since) => {
      const turns = pictures.map(list => {
        assert.equal(sprites(list, HAMMER).length, 1)
        return turn(sprites(list, HAMMER)[0])
      })
      if (since === 0) {
        counted++
        assert.equal(turns[4], DOWN)
        for (let i = 0; i < 4; i++) {
          assert.ok(turns[i] < turns[i + 1], "it falls until then")
          assert.equal(sprites(pictures[i], FLASH).length + sparks(pictures[i]).length, 0, "the blow is still on its way")
        }
        assert.equal(sprites(pictures[4], FLASH).length, 1)
      } else {
        const held = since <= STILL
        assert.ok(turns.every(one => held ? one === DOWN : one <= DOWN), `${since} ticks after a blow it is at ${turns}`)
        assert.ok(held || turns[4] < DOWN)
      }
    })
    assert.deepEqual(run, { blows, outcome })
    assert.equal(counted, blows)
  }
})

/** Whether any part trembles in a hit-stop, and whether the sparks fly on through all of it. */
async function hitStop(game) {
  let ticks = 0, hammer = false, bell = false, sparks = 0
  await watch(game, 0, (pictures, since, world) => {
    if (since < 1 || since > STILL) return
    const now = moving(pictures)
    assert.ok(world.output[0] & 16 || world.outcome() !== "running", "fast displays show the pictures in between")
    ticks++
    hammer ||= now.hammer
    bell ||= now.bell
    sparks += now.sparks
  })
  return { ticks, hammer, bell, sparks }
}

test("a hit-stop holds the hammer and the bell in every picture while the sparks fly on", async () => {
  // The last blow ends the run, so it has no stop.
  assert.deepEqual(await hitStop(game), { ticks: 5 * STILL, hammer: false, bell: false, sparks: 5 * STILL })
})

test("the old mistake is found: an age that goes on while its clock stands still", async () => {
  const before = "let age = motion.age(before.now, w.now, blend, w.struck)"
  const wrong = bell(text => {
    assert.equal(text.split(before).length, 2)
    return text.replace(before, "let age = motion.age(w.now - 1, w.now, blend, w.struck)")
  })
  const { hammer, bell: tower } = await hitStop(wrong)
  assert.deepEqual({ hammer, tower }, { hammer: true, tower: false })
})

test("a run is recorded, replayed, forked and shown close up", async () => {
  const at = "./" + game.home, file = join(game.home, "run.bell")
  const played = await rend("playtest", at, "--policy", "patient", "--seed", 1, "--save", file)
  assert.deepEqual([played.outcome, played.metrics.rung], ["win", 6])
  const shown = await rend("replay", at, file, "--sheet", join(game.home, "blow.png"), "--at", "12-14", "--between", 4, "--crop", "160,50,90,80")
  assert.deepEqual([shown.verified, shown.hash, shown.moments.length], [true, played.hash, 12])
  assert.ok(shown.moments.every(({ whole }) => !whole))
  // From the middle of the first stop, the other player strikes again while the bell still swings.
  const fork = await rend("fork", at, file, "--at", 16, "--keys", "none", "--policy", "hasty")
  assert.deepEqual([fork.outcome, fork.metrics.rung, fork.metrics.clashes], ["loss", 1, 1])
})
