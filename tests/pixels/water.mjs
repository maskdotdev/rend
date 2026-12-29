// node tests/pixels/water.mjs [cpu|chromium|webkit|firefox|chrome|edge ...]
// Plays tests/games/pier, which is all water, on every tier. The rules may never notice the choice. Balanced and low have to
// match the CPU reference, and high has to show the same things in the same places. Then it takes the water apart and
// expects the checks to see that, since a pond without a reflection is what this package is for.
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Skip } from "../../tools/lib/browsers.mjs"
import { decodePng } from "../../tools/lib/png.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { difference } from "../../tools/pixels/pictures.mjs"
import { gameProject } from "../../tools/pixels/project.mjs"
import { quadPainter } from "../../tools/pixels/quads.mjs"
import { forget, tidy, unique } from "./moth.mjs"
import { drawIn, say } from "./quads.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), read = file => readFileSync(join(root, file))
export const TIERS = ["high", "balanced", "low"], CALM = 1 << 18
const SHAPES = { wide: [640, 360], tall: [390, 640] }

/** The fixture under a name of its own, after `edit` changed its rules. Blood exports nothing from a folder named tests. */
export function pier(edit = text => text) {
  mkdirSync(join(root, ".rend/qa"), { recursive: true })
  const home = mkdtempSync(join(root, ".rend/qa/pier-")), name = unique("pier"), rules = join(home, "src/pier.blood")
  forget(home, ...["recorders", "workers", "pixels"].map(kind => join(root, ".rend", kind, name)))
  cpSync(join(root, "tests/games/pier"), home, { recursive: true })
  writeFileSync(join(home, "package.blood"), readFileSync(join(home, "package.blood"), "utf8").replace('"pier"', `"${name}"`))
  writeFileSync(rules, edit(readFileSync(rules, "utf8")).replace("namespace pier", "namespace " + name))
  const project = JSON.parse(readFileSync(join(home, "export.json")))
  return { name, home: relative(root, home), renderer: project.renderer, ...gameProject(project, "export.json", home) }
}

/** The shader files of the fixture, joined like packet-art.mjs joins them. */
export const fragment = ["tests/games/pier/own.frag", "engine/shaders/water.frag", "tests/games/pier/planks.frag"].map(read).join("\n#line 4\n")
export const pictures = { atlas: decodePng(read("tests/games/pier/atlas.png")), back: { width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255) } }

const open = (world, [w, h]) => world.reset(3, 0, 1, new Uint32Array([1, 6, w, h, 0, 0, 0, 0]))
const kinds = words => Array.from({ length: words[32] }, (_, i) => words[47 + 8 * i] & 255)
/** One moment in both shapes on every tier, as jobs for `drawIn`. The float dips in it. */
export async function moments(game) {
  const world = await machine(game, true), jobs = []
  for (const [shape, size] of Object.entries(SHAPES)) {
    open(world, size)
    for (let tick = 0; tick < 101; tick++) world.tick(0)
    for (const [i, tier] of TIERS.entries()) jobs.push({ name: `${tier}, ${shape}`, tier, size, words: Uint32Array.from(world.frame(128 | i << 16)), w: size[0], h: size[1] })
  }
  return jobs
}

const at = (data, w, x, y) => [...data.subarray(4 * (w * y + x), 4 * (w * y + x) + 3)]
/** The posts are brown. The water and its crests are blue, so a crest cannot pass for a post. */
const warm = ([red, , blue]) => red - blue

/** What everybody has to see, on every tier and in every shape. */
export function pond(data, [w, h]) {
  const shore = h / 2 - 20, side = Math.floor(Math.min(w, h) / 3), [left, top] = [w - side - 12, h - side - 12]
  for (let i = 3; i < data.length; i += 4) assert.equal(data[i], 255, "the picture has a hole")
  // Every post stands in the water once more, upside down, and fades with the depth.
  const mean = list => list.reduce((a, b) => a + b) / list.length
  // A crest of the waves can cross a single row, so seven of them speak for a depth.
  const seen = depth => Array.from({ length: Math.floor((w - 60) / 90) }, (_, i) => mean([-3, -2, -1, 0, 1, 2, 3].map(row =>
    warm(at(data, w, 90 * i + 20, shore + depth + row)) - warm(at(data, w, 90 * i + 60, shore + depth + row)))))
  const near = seen(7), deep = seen(54)
  assert.ok(near.every(by => by > 24), `posts without a reflection: ${near}`)
  assert.ok(mean(near) > 1.4 * mean(deep), `the reflection does not fade: ${mean(near)} and ${mean(deep)}`)
  // The window keeps the second pond inside. Its frame is two pixels wide.
  for (let i = -2; i < side + 2; i++) for (const [x, y] of [[left + i, top - 1], [left + i, top + side], [left - 1, top + i], [left + side, top + i]])
    assert.deepEqual(at(data, w, x, y), [240, 230, 200], `the water leaves its window at ${x}, ${y}`)
}

async function rules(game) {
  const world = await machine(game, true), { worldHash } = world.codec, ends = new Set(), counts = []
  for (const choice of [undefined, ...[0, 1, 2].flatMap(tier => [tier << 16, tier << 16 | CALM])]) {
    open(world, SHAPES.wide)
    for (let tick = 0; world.outcome() === "running"; tick++) {
      if (choice !== undefined) for (const blend of [64, 256]) world.frame(blend | choice)
      world.tick(world.agent(0))
      assert.ok(tick < 2000, "the run has no end")
    }
    ends.add(`${world.outcome()} ${worldHash(world.s)}`)
  }
  assert.equal(ends.size, 1, "a tier changed the run")
  open(world, SHAPES.wide)
  for (const bad of [3 << 16, 1 << 19, 1 << 31, 257]) assert.throws(() => world.frame(bad >>> 0), /refused/)
  world.tick(0)
  for (const tier of [0, 1, 2]) {
    const drawn = kinds(world.frame(256 | tier << 16)), own = drawn.filter(kind => kind >= 128)
    assert.deepEqual([...new Set(own)].sort(), tier ? [] : [128, 129, 130], TIERS[tier] + " has the wrong materials")
    counts.push(`${drawn.length} quads on ${TIERS[tier]}`)
    // Calm water has no time, so a picture between two ticks is the same one and costs nothing.
    const still = [0, 100, 256].map(blend => Uint32Array.from(world.frame(blend | tier << 16 | CALM)).subarray(40))
    assert.deepEqual(still[1], still[0])
    assert.deepEqual(still[2], still[0])
    const [early, late] = [100, 256].map(blend => Uint32Array.from(world.frame(blend | tier << 16)).subarray(40))
    // Low never moves the water.
    if (tier === 2) assert.deepEqual(late, early)
    else assert.notDeepEqual(late, early)
  }
  console.log(`rules: ${[...ends]} on every tier, ${counts.join(", ")}`)
}

async function main(browsers) {
  let failed = false
  const fail = message => { failed = true; console.log(message) }
  const game = pier(), broken = pier(text => {
    const without = text.replace("        pond.mirror(mut c, POST, at)\n", "")
    assert.notEqual(without, text)
    return without
  })
  const [, jobs, dry] = await Promise.all([rules(game), moments(game), moments(broken)])
  const painter = await quadPainter(pictures), draw = ({ words, w, h }) => Buffer.from(painter.draw(words, w, h))
  const plain = jobs.filter(({ tier }) => tier !== "high")
  for (const job of plain) pond(draw(job), job.size)
  for (const job of dry.filter(({ tier }) => tier !== "high")) assert.throws(() => pond(draw(job), job.size), /without a reflection/)
  console.log("cpu: every post has its reflection on balanced and low, and the check sees when they are missing")

  // Every list also on a canvas of another size, in the same visit.
  const sized = [...jobs, ...jobs.map(job => ({ ...job, name: job.name + " at 1.5", w: job.w * 1.5, h: job.h * 1.5 }))]
  await Promise.all(browsers.map(async browser => {
    try {
      const all = [...sized, ...dry.filter(({ tier }) => tier === "high")], { card, drawn } = await drawIn(browser, all, { pictures, fragment })
      console.log(`${browser} draws on ${card}`)
      for (const [i, job] of all.entries()) {
        const { name, tier, size, w, h } = job
        if (i >= sized.length) { assert.throws(() => pond(drawn[i], size), /without a reflection/); continue }
        if (w === size[0]) pond(drawn[i], size)
        const like = tier === "high" ? { ...jobs.find(other => other.tier === "balanced" && other.size === size), w, h } : job, right = draw(like)
        const result = difference(right, drawn[i], w)
        if (tier === "high") {
          // No reference defines a material. It still has to be the same pond as balanced.
          const alike = result.mean < 9
          ;(alike ? console.log : fail)(`${browser}: ${alike ? "like balanced" : "OTHER than balanced"}, ${name}. ${say(result)}`)
        } else (result.same ? console.log : fail)(`${browser}: ${result.same ? "same" : "OTHER"}, ${name}. ${say(result)}`)
      }
    } catch (error) { (error instanceof Skip ? console.log : fail)(`${browser}: ${error instanceof Skip ? "skipped" : "FAILED"}, ${error.message}`) }
  }))
  if (failed) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.length > 2 ? process.argv.slice(2).filter(name => name !== "cpu") : ["chromium"]) } finally { tidy() }
}
