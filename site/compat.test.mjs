// node site/compat.test.mjs [GAME]
// Rules and drawings that visitors saved from the site must keep compiling and playing. This takes both games as they were
// when they still used the cabinet package, builds them like Studio does and compares every tick and picture with the
// games of today. A change to the rules ends that comparison: then only require that the old files build and play.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { cartridges, compileArcade } from "./cartridges.mjs"
import { projects, variant } from "./public/edits.mjs"
import { readGame } from "../tools/export/project.mjs"
import { sized, wasm } from "../tools/pixels/build.mjs"
import { fromModule } from "../tools/pixels/machine.mjs"

process.chdir(fileURLToPath(new URL("../", import.meta.url)))
mkdirSync(".rend/site", { recursive: true })
const SAVED = "5c72c67" // the last commit with those files
const saved = (path) => execFileSync("git", ["show", SAVED + ":" + path], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
try {
  saved("examples/cabinet/package.blood")
} catch {
  console.log("Skipped. This copy of Rend has no history to take the old files from.")
  process.exit()
}
const words = (machine) => {
  const { buffer, byteOffset, byteLength } = machine.draw()
  const all = new Uint32Array(buffer, byteOffset, byteLength / 4)
  return Buffer.from(all.slice(0, 40 + 12 * all[32]).buffer)
}
for (const name of process.argv[2] ? [process.argv[2]] : Object.keys(cartridges)) {
  const src = "examples/" + name + "/src/"
  const files = { rules: saved(src + projects[name].file), scene: saved(src + "scene.blood") }
  assert.match(files.rules, /cabinet\./)
  const built = await compileArcade(name, files)
  const path = await wasm(readGame(name), true)
  const project = await sized(readGame(name), dirname(path))
  const world = JSON.parse(built.world)
  assert.deepEqual(world.fields, project.fields, "a page reads both by the same names")
  const [old, now] = [
    await fromModule({ ...project, ...world }, built.module, { visual: true }),
    await fromModule(project, readFileSync(path), { visual: true }),
  ]
  let ticks = 0
  for (const [seed, bot] of [[0, true], [777, true], [5, false], [6, false]]) {
    for (const machine of [old, now]) machine.reset(seed)
    for (let tick = 0; old.outcome() === "running"; tick++, ticks++) {
      const keys = bot ? old.agent(0) : (Math.imul(tick >> 4, 0x9e3779b1) >>> 20) & project.keys
      if (bot) assert.equal(now.agent(0), keys, name + " seed " + seed + " tick " + tick)
      for (const machine of [old, now]) machine.tick(keys)
      assert.ok(Buffer.from(old.s).equals(Buffer.from(now.s)), name + " seed " + seed + " tick " + tick)
      if (tick % 5 === 0) assert.ok(words(old).equals(words(now)), "the picture of " + name + " at tick " + tick)
    }
    assert.equal(now.outcome(), old.outcome())
  }
  // The presets change files of either age.
  const edited = await compileArcade(name, variant(name, files, 3))
  assert.notDeepEqual(edited.module, built.module)
  await assert.rejects(compileArcade(name, { ...files, rules: files.rules + "\nfn broken(" }), /road\.blood|trail\.blood/)
  console.log(name, "as visitors saved it builds and plays the same for", ticks, "ticks")
}
