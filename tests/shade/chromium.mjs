// node tests/shade/chromium.mjs [SCENE...]
// Draws the shader pairs of this repository and a set of small programs in Blood, as ./rend replay --frame does, and with
// Chromium, and compares each pixel. Needs Playwright in .rend/qa. Pictures of what differs land in .rend/qa/runs.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { encodePng } from "../../tools/lib/png.mjs"
import { artwork } from "../../tools/pixels/build.mjs"
import { opened } from "../../tools/pixels/packet-art.mjs"
import { pictures } from "../../tools/pixels/pictures.mjs"
import { moth, tidy } from "../pixels/moth.mjs"
import { everything, frameOf, painting, pairs, programs } from "./scenes.mjs"
import { differ, withChromium } from "./webgl.mjs"

// Both sides round to 32 bits on their own, so a step such as floor falls to the other side in a few pixels. The most that
// any scene here shows is an average of 0.027 and 0.007% of the pixels. The road shader's grain
// differs in up to 0.026% of them on Apple silicon and 0.002% on x86, so only Apple silicon has the wider limit.
const MEAN = 0.05, OFF = process.platform === "darwin" && process.arch === "arm64" ? 0.0004 : 0.0002
const lake = painting(700, 500), wanted = process.argv.slice(2)
const scenes = [
  ...Object.entries(pairs).map(([name, presentation]) => ({ name, width: 960, height: 540, presentation, frames: [0, 333].map(tick => everything(960, 540, tick)) })),
  { name: "sprites", renderer: "sprites", width: 960, height: 540, presentation: {}, frames: [everything(960, 540, 0)] },
  ...Object.entries(programs).map(([name, [{ text }]]) => ({ name, width: 256, height: 192, presentation: { fragment: ["own.frag"] }, own: text,
    frames: [frameOf(256, 192, 90, [{}, { kind: 5, x: 31, y: 21, w: 149, h: 101 }])] })),
].filter(({ name }) => !wanted.length || wanted.includes(name))
if (!scenes.length) throw Error("No scene has that name")
const runs = fileURLToPath(new URL("../../.rend/qa/runs/", import.meta.url))
mkdirSync(runs, { recursive: true })
let folder
try {
  await withChromium(async (chromium, gpu) => {
    console.log("Chromium draws with " + gpu)
    async function compare({ name, renderer = "stage", width, height, presentation, own, frames }) {
      const sprites = renderer === "sprites", atlas = sprites ? painting(512, 256, true) : painting(1024, 512, true)
      const game = moth(undefined, { width, height, renderer,
        presentation: { atlas: "atlas.png", ...!sprites && { background: "lake.png", material: [0, 1, 1, 0] }, ...presentation } })
      writeFileSync(join(game.home, "atlas.png"), encodePng(atlas))
      writeFileSync(join(game.home, "lake.png"), encodePng(lake))
      if (own) writeFileSync(join(game.home, "own.frag"), own)
      // The page gets its shaders from the same block. Its pictures are the ones above, so Blood also has to have packed those.
      const { vertex, fragment, material } = opened(readFileSync(await artwork(game))), texts = { vertex: [{ text: vertex.toString() }], fragment: [{ text: fragment.toString() }] }
      const paint = await chromium({ width, height, ...texts, lake, atlas, material })
      await pictures(game, async draw => {
        for (const [i, frame] of frames.entries()) {
          const theirs = await paint(frame), ours = await draw(Buffer.from(frame.buffer))
          const { most, mean, off } = differ(ours, theirs), good = mean <= MEAN && off <= OFF
          console.log(`${good ? "ok  " : "FAIL"} ${`${name} ${i}`.padEnd(14)} largest ${most}, average ${mean.toFixed(4)}, ${(100 * off).toFixed(3)}% of pixels off by more than 1`)
          if (good) continue
          process.exitCode = 1
          folder ??= mkdtempSync(join(runs, "shade-"))
          for (const [side, data] of Object.entries({ ours, theirs })) writeFileSync(join(folder, `${name}-${i}-${side}.png`), encodePng({ width, height, data }))
        }
      })
    }
    const waiting = [...scenes]
    await Promise.all(Array.from({ length: 4 }, async () => { while (waiting.length) await compare(waiting.shift()) }))
  })
} finally { tidy() }
if (folder) console.log("Pictures are in " + folder)
