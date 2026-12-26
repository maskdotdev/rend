// node tests/shade/chromium.mjs
// Draws every shader pair of this repository and a set of small programs with tools/shade and with Chromium, and
// compares each pixel. Needs Playwright in .rend/qa. Pictures of what differs land in .rend/qa/runs.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { encodePng } from "../../tools/lib/png.mjs"
import { painter } from "../../tools/shade/painter.mjs"
import { everything, frameOf, painting, pairs, programs, staged } from "./scenes.mjs"
import { differ, withChromium } from "./webgl.mjs"

// Both sides round to 32 bits on their own, so a step such as floor falls to the other side in a few pixels. The most that
// any scene here shows is an average of 0.027 and 0.007% of the pixels. Driftline's road grain
// differs in up to 0.026% of them on Apple silicon and 0.002% on x86, so only Apple silicon has the wider limit.
const MEAN = 0.05, OFF = process.platform === "darwin" && process.arch === "arm64" ? 0.0004 : 0.0002
const lake = painting(700, 500), atlas = painting(128, 96, true)
const scenes = [
  ...Object.entries(pairs()).flatMap(([name, pair]) => [0, 333].map(tick => ({ name: `${name} ${tick}`, width: 960, height: 540, ...pair, frame: everything(960, 540, tick) }))),
  ...Object.entries(programs).map(([name, fragment]) => ({ name, width: 256, height: 192, vertex: staged(256, 192), fragment,
    frame: frameOf(256, 192, 90, [{}, { kind: 5, x: 31, y: 21, w: 149, h: 101 }]) })),
]
const runs = fileURLToPath(new URL("../../.rend/qa/runs/", import.meta.url))
mkdirSync(runs, { recursive: true })
await withChromium(async (chromium, gpu) => {
  console.log("Chromium draws with " + gpu)
  let folder
  for (const { name, frame, ...scene } of scenes) {
    const setup = { ...scene, lake, atlas }, theirs = await (await chromium(setup))(frame), ours = (await painter(setup))(frame)
    const { most, mean, off } = differ(ours, theirs), good = mean <= MEAN && off <= OFF
    console.log(`${good ? "ok  " : "FAIL"} ${name.padEnd(14)} largest ${most}, average ${mean.toFixed(4)}, ${(100 * off).toFixed(3)}% of pixels off by more than 1`)
    if (good) continue
    process.exitCode = 1
    folder ??= mkdtempSync(join(runs, "shade-"))
    for (const [side, data] of Object.entries({ ours, theirs })) writeFileSync(join(folder, `${name}-${side}.png`), encodePng({ ...scene, data }))
  }
  if (folder) console.log("Pictures are in " + folder)
})
