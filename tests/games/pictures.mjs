// node tests/games/pictures.mjs [GAME...]
// Compares the pictures that tools/shade draws with those of the players' own presenter in Chromium, for every game that
// draws packets and for the Moth of docs/worlds.md. The CPU has no materials, so a game with detail that has some is compared
// on its two lower tiers, which draw without them. tests/pixels/water.mjs and metal.mjs compare such materials. Needs Playwright in .rend/qa. What differs lands in .rend/qa/runs.
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { encodePng } from "../../tools/lib/png.mjs"
import { playtest } from "../../tools/pixels/agent.mjs"
import { artwork } from "../../tools/pixels/build.mjs"
import { darkroom, develop } from "../../tools/pixels/camera.mjs"
import { catalog } from "../../tools/pixels/catalog.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { difference, pictures } from "../../tools/pixels/pictures.mjs"
import { capture, spread } from "../../tools/pixels/sheet.mjs"
import { moth, tidy } from "../pixels/moth.mjs"
import { differ } from "../shade/webgl.mjs"

// Chromium without a GPU rounds like tools/shade. What is left is one level here and there and a few pixels where a step
// such as floor falls to the other side. Quads have their own documented GPU comparison,
// including a local error limit so a missing detail cannot disappear in a full-frame average.
const MEAN = 0.01, OFF = 0.0005, MOVED = 0.005, MOMENTS = 12

const root = fileURLToPath(new URL("../../", import.meta.url)), chosen = process.argv.slice(2), light = moth()
const native = chosen[0] === "--blood"
if (native) chosen.shift()
process.chdir(root)
const games = [...catalog().filter(({ presentation }) => presentation), light], label = game => game === light ? "moth" : game.name
for (const name of chosen) if (!games.some(game => label(game) === name)) throw Error(`Choose from ${games.map(label).join(", ")}`)
mkdirSync(".rend/qa/runs", { recursive: true })
const folder = mkdtempSync(join(root, ".rend/qa/runs/pictures-"))
try {
  for (const game of games) {
    const name = label(game), { width, height, policies } = game, quads = !!game.presentation.quads
    if (chosen.length && !chosen.includes(name)) continue
    try { await artwork(game) } catch (error) {
      console.log(`skip ${name.padEnd(10)} ${error.message.split("\n")[0]}`)
      continue
    }
    const world = await machine(game, true), found = [], tiers = !!(game.presentation.detail && game.presentation.fragment)
    const plain = tiers ? { ...game, presentation: { ...game.presentation, fragment: undefined } } : game
    // Two agents see more of a game than one.
    for (const policy of policies.slice(0, 2).keys()) {
      const { bytes, inputs } = playtest(world, { seed: policy + 1, policy, limit: 7200 }), alpha = tiers ? 256 | policy + 1 << 16 : undefined
      const { shots } = capture(world, world.codec.openTape(bytes), spread(inputs, MOMENTS), () => world.draw(alpha))
      const frames = shots.map(({ pixels }) => pixels)
      const { pictures: ours, drawnBy } = native ? nativeFrames(game, frames) : await develop(plain, frames)
      if (drawnBy) throw Error(`${name} was drawn by ${drawnBy}`)
      await pictures(game, async present => {
        for (const [i, frame] of frames.entries()) {
          const theirs = await present(frame), by = (quads ? difference : differ)(ours[i], theirs, width)
          found.push(by)
          if (quads ? by.same : by.mean <= MEAN && by.off <= OFF && by.moved <= MOVED) continue
          process.exitCode = 1
          if (quads) console.log(`FAIL ${name} with ${policies[policy]} at ${shots[i].tick}: average ${by.mean.toFixed(4)}, ${(100 * by.off).toFixed(3)}% off by more than 8, worst square ${by.square.toFixed(4)}`)
          else console.log(`FAIL ${name} with ${policies[policy]} at ${shots[i].tick}: average ${by.mean.toFixed(4)}, ${(100 * by.off).toFixed(3)}% off by more than 1, ${(100 * by.moved).toFixed(3)}% one pixel over`)
          for (const [side, data] of Object.entries({ terminal: ours[i], chromium: theirs })) writeFileSync(join(folder, `${name}-${shots[i].tick}-${side}.png`), encodePng({ width, height, data }))
        }
        // A close-up is a larger canvas in the browser and a larger picture here.
        if (!quads) return
        const view = { x: width >> 2, y: height >> 2, w: width >> 1, h: height >> 1, zoom: 2 }, middle = shots.length >> 1
        const near = await darkroom(plain, view, async draw => Buffer.from(await draw(frames[middle]))), by = difference(near, await present(frames[middle], view), view.w * view.zoom)
        found.push(by)
        if (by.same) return
        process.exitCode = 1
        console.log(`FAIL ${name} close up at ${shots[middle].tick}: average ${by.mean.toFixed(4)}, ${(100 * by.off).toFixed(3)}% off by more than 8, worst square ${by.square.toFixed(4)}`)
      })
    }
    const most = key => Math.max(...found.map(by => by[key]))
    const summary = `${process.exitCode ? "    " : "ok  "} ${name.padEnd(10)} ${found.length} moments`
    if (quads) console.log(`${summary}, largest ${most("worst")}, average up to ${most("mean").toFixed(4)}, up to ${(100 * most("off")).toFixed(3)}% of pixels off by more than 8, worst square ${most("square").toFixed(4)}`)
    else console.log(`${summary}, largest ${most("most")}, average up to ${most("mean").toFixed(4)}, up to ${(100 * most("off")).toFixed(3)}% of pixels off by more than 1, up to ${(100 * most("moved")).toFixed(3)}% one pixel over`)
  }
} finally { tidy() }

// Require the Blood renderer itself. A host fallback would test a different implementation.
function nativeFrames(game, frames) {
  const size = game.width * game.height * 4
  const data = execFileSync("./rend", ["render", game.home], {
    input: Buffer.concat(frames), maxBuffer: size * frames.length + 1024,
  })
  if (data.length !== size * frames.length) throw Error("Incomplete native frame batch")
  return { pictures: frames.map((_, i) => data.subarray(i * size, (i + 1) * size)) }
}
