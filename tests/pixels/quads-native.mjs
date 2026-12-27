// node tests/pixels/quads-native.mjs [--program FILE] [--times N]
// Draws lists with platform/desktop/quads.c and with platform/web/quads.mjs in Chromium, on the same graphics card, and
// compares every pixel. Then it plants faults in what the C renderer gets, and each has to break a limit. --program
// takes a finished build of tests/native-quads. --times measures the calls for that many pictures of the swarm. On
// Linux GALLIUM_DRIVER chooses the card for both, such as d3d12 or llvmpipe. Needs Playwright in .rend/qa.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs, promisify } from "node:util"
import { inflateSync } from "node:zlib"
import { swarm } from "../../benchmarks/swarm/project.mjs"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { artwork } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { difference } from "../../tools/pixels/pictures.mjs"
import { crowd, drawIn, facts, list, paint, quad } from "./quads.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const options = { program: { type: "string" }, times: { type: "string" } }
const { values: { program = build(), times = "0" } } = parseArgs({ options }), linux = process.platform === "linux"
// Two cards round some blends to different sides, and that alone can exceed the mean. So Chromium takes the C renderer's.
const flags = linux ? ["--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist"] : []

function build() {
  const folder = ".rend/quads/" + process.platform, cmake = (...args) => execFileSync("cmake", args, { stdio: ["ignore", 2, 2] })
  const sdl = execFileSync("sh", ["-c", ". ./tools/lib/portable.sh; rend_sdl_source"], { encoding: "utf8" }).trim()
  cmake("-S", "tests/native-quads", "-B", folder, "-DCMAKE_BUILD_TYPE=Release", "-DSDL_SOURCE=" + sdl)
  cmake("--build", folder, "--target", "quads", "--parallel", "4")
  return join(folder, "quads")
}

/** The block of artwork that a package would hold for these pictures and a material of the game. */
function pack({ atlas, back }, material = "") {
  const fragment = (material && "#define REND_MATERIAL 1\n") + readFileSync("engine/shaders/quads.frag") + material
  const pngs = [atlas, back].map(picture => encodePng({ ...picture, channels: 4 }))
  const parts = [readFileSync("engine/shaders/quads.vert"), Buffer.from(fragment), ...pngs]
  const size = parts.reduce((sum, part) => sum + part.length, 0), footer = Buffer.alloc(44)
  footer.write("RPA1")
  ;[0, 3, ...parts.map(part => part.length)].forEach((word, i) => footer.writeUInt32LE(word, 4 + 4 * i))
  return Buffer.concat([...parts, Buffer.alloc(-size & 3), footer])
}

mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(process.cwd(), ".rend/qa/quads-"))
let files = 0
const save = bytes => { const file = join(dir, String(files++)); writeFileSync(file, bytes); return file }
async function native(art, jobs, count = "0") {
  const outs = jobs.map(() => save(""))
  const { stdout } = await promisify(execFile)(program, [save(art), count, ...jobs.flatMap(({ words, w, h }, i) => [save(words), w, h, outs[i]])].map(String),
    { timeout: 60e3, env: { ...process.env, ...(linux && { SDL_VIDEO_DRIVER: "offscreen" }) } })
  const [card, spent] = stdout.trim().split("\n")
  return { card, spent, drawn: outs.map(file => readFileSync(file)) }
}

const say = ({ mean, off, worst }) => `${mean.toFixed(4)} of 255 on average, ${(off * 100).toFixed(4)}% off by more than 8, at most ${worst}`
const edited = (words, edit) => { const copy = words.slice(); edit(copy); return copy }

try {
  const project = swarm(), world = await machine(project, true), pictures = paint(), hand = pack(pictures)
  world.reset(1)
  for (let tick = 0; tick < 200; tick++) world.tick(world.agent(0))
  const birds = { words: Uint32Array.from(world.frame(256)), w: 1920, h: 1080 }
  const art = inflateSync(readFileSync(await artwork(project)).subarray(4)) // as a package has it
  const plain = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
  const flock = { atlas: decodePng(readFileSync("benchmarks/swarm/assets/atlas.png")), back: plain }
  const water = "\nvec4 material(int which, vec2 uv, uint data, vec2 effects) { return vec4(uv, 0.5 + 0.5 * sin(uTime * 3.0), 1.0); }"
  const pool = { w: 320, h: 180, words: list({ width: 320, height: 180, clock: 100 }, [quad({ kind: 128, x: 160, y: 90, w: 300, h: 150 })]) }

  const known = Object.entries(facts).map(([what, { words, size: [w, h] = [64, 32], check }]) => ({ what, words, w, h, check }))
  const crowds = [[320, 180], [777, 437], [1920, 1080], [500, 500]].map(([w, h], i) =>
    ({ what: `a crowd at ${w} x ${h}`, w, h, words: crowd({ width: 320, height: 180 }, 900, i + 1) }))
  const small = [...known, ...crowds]
  const wanted = await drawIn("chromium", small, { pictures, flags }), found = await native(hand, small)
  const wantedBirds = await drawIn("chromium", [birds], { pictures: flock, flags }), foundBirds = await native(art, [birds], times)
  const wantedPool = await drawIn("chromium", [pool], { pictures, fragment: water, flags })
  const foundPool = await native(pack(pictures, water), [pool])
  console.log(`Web on ${wanted.card}\nNative on ${found.card}`)
  let failed = false
  known.forEach(({ what, w, check }, i) => {
    try { check(found.drawn[i], w) } catch (error) { failed = true; console.log(`WRONG   ${what}. ${error.message}`) }
  })
  console.log(`${known.length} facts of docs/drawing.md checked`)
  const compare = (what, a, b) => {
    const result = difference(a, b)
    failed ||= !result.same
    console.log(`${result.same ? "same  " : "OTHER "}  ${what}: ${say(result)}`)
  }
  compare("a material that moves", wantedPool.drawn[0], foundPool.drawn[0])
  small.forEach(({ what }, i) => compare(what, wanted.drawn[i], found.drawn[i]))
  compare("the swarm", wantedBirds.drawn[0], foundBirds.drawn[0])
  if (foundBirds.spent) console.log("        " + foundBirds.spent)

  // What a wrong renderer could do. Chromium drew the right list, and only C sees the fault.
  const smaller = Buffer.from(art), level = smaller.indexOf("LEVELS = 3.0")
  assert(level > 0, "The vertex shader no longer names its levels")
  smaller.write("LEVELS = 0.0", level)
  const last = crowds.length - 2, first = await native(hand, [
    { ...crowds[last], words: edited(crowds[last].words, words => words.fill(0, 40, 48)) },
    { ...crowds[last], words: edited(crowds[last].words, words => { words[33] = 0 }) }])
  const second = await native(art, [
    { ...birds, words: edited(birds.words, words => { words[35] = 0 }) },
    { ...birds, words: edited(birds.words, words => {
      for (let i = 40; i < words.length; i += 8) words[i] = words[i] & 0xff000000 | words[i] + 64 & 0xffffff
    }) }])
  const third = await native(smaller, [birds]), right = wanted.drawn[known.length + last]
  for (const [what, a, b] of [["the background is missing", right, first.drawn[0]], ["the lights are off", right, first.drawn[1]],
    ["the swarm has no dark", wantedBirds.drawn[0], second.drawn[0]], ["the swarm is half a pixel aside", wantedBirds.drawn[0], second.drawn[1]],
    ["the smaller copies of the atlas are not read", wantedBirds.drawn[0], third.drawn[0]]]) {
    const result = difference(a, b)
    failed ||= result.same
    console.log(`${result.same ? "MISSED" : "found "}  ${what}: ${say(result)}`)
  }
  assert(!failed, "The native renderer and the comparison did not both pass")
} finally {
  rmSync(dir, { recursive: true, force: true })
}
