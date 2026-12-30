// node tests/pixels/metal.mjs [lists|materials|swarm|faults|library|pacing|masks ...] [cpu|webkit|chrome|chromium|firefox|edge ...]
// Draws lists with the Mac player's Metal renderer and compares every pixel with the CPU reference and with the web
// renderer in a browser, within the limits of docs/drawing.md. The swarm and the faults also plant mistakes and
// expect the comparison to find each. The library is what the build compiled. It has to draw the very bytes that the
// shaders draw when the player compiles them, and a damaged one must not stop a game. Pacing plants a slow display and
// checks how the player waits for it. Every part can run on its own and at the same time as the others. It needs no
// window. WebKit from Playwright is the usual browser here, because it uses this computer's graphics card while Chromium
// without a window draws on the processor. The reference has no materials, so those need a browser.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { crc32 } from "node:zlib"
import { swarm } from "../../benchmarks/swarm/project.mjs"
import { building } from "../../tools/export/resolver.mjs"
import { encodePng } from "../../tools/lib/png.mjs"
import { artwork, native, root, sized } from "../../tools/pixels/build.mjs"
import { header } from "../../tools/pixels/host.mjs"
import { backgroundBytes, opened, packAtlas, quadShader } from "../../tools/pixels/packet-art.mjs"
import { difference } from "../../tools/pixels/pictures.mjs"
import { quadPainter } from "../../tools/pixels/quads.mjs"
import { metal, water } from "../shade/scenes.mjs"
import { BACKDROP, crowded, drawIn, facts, faults, flock, list, maskCases, material, materials, mixed, paged, paint, quad, say, spoil } from "./quads.mjs"

const project = await sized(swarm()), art = await artwork(project), macos = join(root, "platform/native/macos")
const parts = ["lists", "materials", "swarm", "faults", "library", "pacing", "masks"], asked = process.argv.slice(2), named = asked.filter(word => !parts.includes(word)), others = named.length ? named : ["cpu", "webkit"]
const wanted = part => asked.includes(part) || !asked.some(word => parts.includes(word))
const dir = mkdtempSync(join(tmpdir(), "rend-metal-")), kept = join(root, ".rend/qa/metal")
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))

const shader = (part, pages = 1) => Buffer.from(quadShader(readFileSync(join(root, "engine/shaders/quads." + part), "utf8"), pages, true))
const vertex = shader("vert"), fragment = shader("frag"), plain = { vertex, fragment }
const watery = { vertex, fragment: Buffer.concat([Buffer.from("#define REND_MATERIAL 1\n#line 4\n"), fragment, Buffer.from("\n#line 4\n" + water)]) }

/** The artwork that a player gets: both shaders, both pictures and the footer of packet-art.mjs. */
function block({ vertex, fragment }, atlas, back) {
  const parts = [vertex, fragment, packAtlas([atlas].flat()), back], footer = Buffer.alloc(44), bytes = Buffer.concat(parts)
  footer.write("RPA1")
  footer.writeUInt32LE(3, 8)
  parts.forEach((part, i) => footer.writeUInt32LE(part.length, 12 + 4 * i))
  return Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3), footer])
}

let builds = 0
/** Builds a program of this folder with the player's renderer. `edit` may change the translated shaders, `prebuilt: false`
 *  leaves their compiled library out and `harm` may spoil what the build made of them before it is linked. */
async function program(name, code, edit, { prebuilt = true, harm, frameWords = project.frameWords } = {}) {
  const folder = join(dir, String(builds++)), exe = join(folder, name)
  mkdirSync(folder)
  const found = await metal(code, { vertex: "engine/shaders/quads.vert", fragment: ["engine/shaders/quads.frag", "water.frag"] }), text = edit ? edit(found) : found
  if (edit) assert.notEqual(text, found, "the fault changes nothing")
  writeFileSync(join(folder, "project.h"), header({ ...project, frameWords }))
  // app_metal.blood writes quads_metal.h and the library here as it does for an app. The sum tells whether a block of
  // artwork still has these shaders.
  const library = JSON.parse(await building("metal-library", [folder], { metal: text, sum: crc32(code.fragment, crc32(code.vertex)), prebuilt }))
  assert.equal(library.length > 0, prebuilt, "this Mac has no Metal compiler")
  harm?.(folder)
  execFileSync("xcrun", ["clang", "-std=gnu11", "-O2", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=15.0", "-DREND_PACKED",
    ...(name === "pacing" || name === "masks" ? ["-DREND_QA"] : []), ...(code.vertex.includes("uBoxes") ? ["-DREND_CLIPS"] : []),
    "-I", folder, "-I", macos, join(root, `tests/pixels/${name}.m`), join(macos, "pixel_quads.m"), join(macos, "image.c"),
    ...["Foundation", "Metal", "QuartzCore", "ImageIO", "CoreGraphics"].flatMap(name => ["-framework", name]), "-lz", ...library, "-o", exe], { stdio: "inherit" })
  return { folder, exe }
}

/** Returns a function that draws jobs, { words, w, h }, with Metal. */
async function player(code, edit, { heard, ...options } = {}) {
  const { folder, exe } = await program("metal", code, edit, options)
  return (pictures, jobs, rejected) => {
    const file = name => join(folder, name)
    writeFileSync(file("art"), block(code, ...pictures))
    if (rejected) writeFileSync(file("bad"), block(code, ...rejected))
    const args = jobs.flatMap(({ words, w, h }, i) => {
      writeFileSync(file(i + ".list"), Buffer.from(words.buffer, words.byteOffset, words.byteLength))
      return [file(i + ".list"), w, h, file(i + ".bgra")]
    })
    // Metal's own checks stop the program at any wrong call.
    const { status, signal, stderr, error } = spawnSync(exe, [file("art"), ...(rejected ? [file("bad")] : []), ...args].map(String),
      { env: { ...process.env, MTL_DEBUG_LAYER: "1" }, stdio: ["ignore", "inherit", "pipe"], encoding: "utf8", timeout: 60000 })
    if (error || status) throw error ?? Error(stderr)
    assert.equal(signal, null, stderr)
    heard?.(stderr)
    return jobs.map((_, i) => {
      const pixels = readFileSync(file(i + ".bgra"))
      for (let at = 0; at < pixels.length; at += 4) [pixels[at], pixels[at + 2]] = [pixels[at + 2], pixels[at]]
      return pixels
    })
  }
}

const png = ({ width, height, data }) => encodePng({ width, height, data: Buffer.from(data) })
const packed = ({ atlas, back }) => [Array.isArray(atlas) ? atlas.map(png) : png(atlas), png(back)]
const painted = paint(), small = packed(painted)
const waves = list({ width: 320, height: 180, clock: 217 }, [quad({ kind: 128, x: 80, y: 90, w: 150, h: 160, color: 0x40ff8000, effect: 300 }),
  quad({ kind: 129, x: 240, y: 90, w: 140, h: 150, turn: 3000, color: 0xff408000, effect: 700, extra: 400 }), quad({ kind: 5, x: 160, y: 90, w: 60, h: 60, color: 0xffc04080 })])
const crowds = crowded().map(({ what, ...job }) => ({ ...job, name: what }))

let wrong = 0
const tell = (right, text) => { console.log(`${right ? "same  " : "OTHER "} ${text}`); if (!right) wrong++ }
async function reference(pictures, jobs) {
  const painter = await quadPainter(pictures)
  return { card: "the processor", drawn: jobs.map(({ words, w, h }) => Buffer.from(painter.draw(words, w, h))) }
}
/** Draws the jobs with Metal and with each of the others and says how far apart they are. Returns the function that draws
 *  with Metal, its pictures and those of the first of the others. */
async function both(code, own, pictures, jobs) {
  const files = packed(pictures), draw = await player(code), ours = draw(files, jobs), against = others.filter(who => who !== "cpu" || !own)
  const all = await Promise.all(against.map(who => who === "cpu" ? reference(pictures, jobs) : drawIn(who, jobs, { pictures, fragment: own })))
  for (const [n, { drawn, card }] of all.entries()) for (const [i, { name, w, h }] of jobs.entries()) {
    const who = against[n], result = difference(drawn[i], ours[i], w)
    if (!i) console.log(`${who} drew on ${card}`)
    tell(result.same, `${name}, ${w} x ${h}, ${say(result)}`)
    if (result.same) continue
    mkdirSync(kept, { recursive: true })
    for (const [by, data] of [["metal", ours[i]], [who, drawn[i]]]) writeFileSync(join(kept, `${name} ${w} ${by}.png`), encodePng({ width: w, height: h, data }))
  }
  return { draw: jobs => draw(files, jobs), ours, drawn: all[0]?.drawn }
}
/** Spoils what only Metal gets. The comparison has to notice. */
const found = (name, right, picture, w) => { const result = difference(right, picture, w); tell(!result.same, `${result.same ? "MISSED" : "found"}: ${name}, ${say(result)}`) }

if (wanted("lists")) {
  const draw = await player(plain)
  const colors = [Buffer.from([255, 0, 0, 255]), Buffer.from([0, 0, 255, 255])]
  const pages = colors.map((data, i) => encodePng({ width: i + 1, height: 1, data: Buffer.alloc(4 * (i + 1), data) }))
  const bank = backgroundBytes(pages)
  const job = page => {
    const words = list({ width: 64, height: 32 }, [quad({ kind: BACKDROP, x: 32, y: 16, w: 64, h: 32 })])
    words[17] = page
    return { words, w: 64, h: 32 }
  }
  const order = [1, 0, 0, 1, 0]
  const frames = draw([small[0], bank], order.map(job))
  for (const [i, frame] of frames.entries()) assert.deepEqual(frame, Buffer.alloc(64 * 32 * 4, colors[order[i]]))
  assert.throws(() => draw([small[0], bank], [job(2)]), /missing background page/)
  assert.throws(() => draw([small[0], bank.subarray(0, -1)], [job(0)]), /Invalid artwork for quads/)
  const broken = [small[0], backgroundBytes([pages[0], Buffer.of(0)])]
  assert.throws(() => draw(broken, [job(0)]), /decode a background page/)
  assert.deepEqual(draw([small[0], bank], order.map(job), broken), frames)
  const spoiled = text => text + "\n#warning " + "a".repeat(600) + "\n#error RendDeliberateShaderError\n", said = /the shaders do not compile: [^]*RendDeliberateShaderError/
  await assert.rejects(player(plain, spoiled), said, "a build must not hide what is wrong with a shader")
  const invalid = await player(plain, spoiled, { prebuilt: false })
  for (const files of [[small[0], bank], broken])
    assert.throws(() => invalid(files, [job(0)]), said)
  console.log("Metal retained backgrounds through failed reloads, retried a cold load and reported shader errors")
  const known = Object.entries(facts).map(([name, { words, size: [w, h] = [64, 32] }]) => ({ name, words, w, h })), { ours } = await both(plain, "", painted, [...known, ...crowds])
  const sheets = paged()
  await both({ vertex: shader("vert", 14), fragment: shader("frag", 14), atlas: sheets.atlas }, "", sheets,
    crowds.map(job => ({ ...job, name: "a crowd on 14 pages", words: mixed(job.words) })))
  for (const [i, [what, { size = [64, 32], check }]] of Object.entries(facts).entries()) {
    try { check(ours[i], size[0]) } catch (error) { tell(false, `${what}. ${error.message}`) }
  }
}
if (wanted("materials")) await both(watery, water, painted, [[320, 180], [1280, 720]].map(([w, h]) => ({ name: "materials", words: waves, w, h })))
if (wanted("materials")) {
  const code = { vertex, fragment: Buffer.from("#define REND_MATERIAL 1\n#line 4\n" + fragment + "\n#line 4\n" + material) }
  const { ours } = await both(code, material, painted, materials.map(job => ({ ...job, name: "clipped material" })))
  materials.forEach(({ check }, i) => check(ours[i]))
}
if (wanted("swarm")) {
  const { words, pictures } = await flock(), jobs = [[1920, 1080], [3024, 1964]].map(([w, h]) => ({ name: "the swarm at tick 200", words, w, h }))
  const { draw, ours, drawn } = await both(opened(readFileSync(art)), "", pictures, jobs), spoiled = Object.entries(faults.flock)
  assert.ok(ours.every(picture => picture.some((byte, i) => i % 4 < 3 && byte > 40)), "the swarm is black")
  draw(spoiled.map(([, fault]) => ({ ...jobs[0], words: spoil(words, fault) }))).forEach((picture, i) => found(spoiled[i][0], drawn[0], picture, jobs[0].w))
}
if (wanted("faults")) {
  const job = crowds[2], { draw, drawn: [right] } = await both(plain, "", painted, [job]), spoiled = Object.entries(faults.crowd)
  draw(spoiled.map(([, fault]) => ({ ...job, words: spoil(job.words, fault, job.w) }))).forEach((picture, i) => found(spoiled[i][0], right, picture, job.w))
  const edits = { "everything is upside down": text => text.replace(/\(1\.0f - (\(place_\d+\.y \* 2\.0f\))\)/, "($1 - 1.0f)"),
    "sprites are read half a texel away": text => text.replace(/clamp\(place_\d+,/, "0.5f + $&") }
  await Promise.all(Object.entries(edits).map(async ([name, edit]) => found(name, right, (await player(plain, edit))(small, [job])[0], job.w)))
}
if (wanted("masks")) {
  const { folder, exe } = await program("masks", plain), file = name => join(folder, name)
  // A player with room for fewer than 1,024 quads can never use the mask. It need not even build the pipeline.
  const short = await program("masks", plain, undefined, { frameWords: 40 + 1023 * 8 })
  for (const selector of ["newDepthStencilStateWithDescriptor:", "setStencilReferenceValue:"]) {
    assert.ok(readFileSync(exe).includes(selector), selector)
    assert.ok(!readFileSync(short.exe).includes(selector), "small player still includes " + selector)
  }
  writeFileSync(file("art"), block(plain, ...small))
  const args = [file("art")]
  for (const { name, expected, w, h, words, control } of maskCases()) {
    writeFileSync(file(name), words)
    writeFileSync(file(name + "-control"), control)
    args.push(String(w), String(h), String(expected), file(name), file(name + "-control"))
  }
  execFileSync(exe, args, { env: { ...process.env, MTL_DEBUG_LAYER: "1" }, stdio: "inherit" })
  console.log("Metal kept drawing order behind opaque panels through gaps, overlap, clipping, resize and trim")
}
if (wanted("library")) {
  const LOADS = /compiling the shaders, because the built ones do not load/, at = (folder, name) => join(folder, name)
  // Only the text for the player itself is broken. Whoever still draws did not compile it.
  const unreadable = folder => {
    const file = at(folder, "quads_metal.h"), text = readFileSync(file, "utf8")
    writeFileSync(file, text.replaceAll(/^(#define REND_\w+_SOURCE) /gm, '$1 "#error the player compiled this\\n" '))
    assert.notEqual(readFileSync(file, "utf8"), text)
  }
  const sheets = paged(), flown = await flock()
  const known = Object.values(facts).map(({ words, size: [w, h] = [64, 32] }) => ({ words, w, h }))
  const cases = [["quads", plain, painted, [...known, ...crowds]],
    ["14 pages", { vertex: shader("vert", 14), fragment: shader("frag", 14), atlas: sheets.atlas }, sheets, crowds.map(job => ({ ...job, words: mixed(job.words) }))],
    ["materials", watery, painted, [[320, 180], [1280, 720]].map(([w, h]) => ({ words: waves, w, h }))],
    ["the swarm", opened(readFileSync(art)), flown.pictures, [[1920, 1080], [3024, 1964]].map(([w, h]) => ({ words: flown.words, w, h }))]]
  for (const [name, code, pictures, jobs] of cases) {
    const files = packed(pictures), [compiled, ready] = await Promise.all([{ prebuilt: false }, { harm: unreadable, heard: text => assert.doesNotMatch(text, LOADS) }]
      .map(async options => (await player(code, undefined, options))(files, jobs)))
    const other = ready.filter((picture, i) => !picture.equals(compiled[i])).length
    tell(!other, `${name}, the built library against the compiled text, ${other} of ${jobs.length} pictures with another byte`)
  }
  const jobs = [crowds[2]], right = (await player(plain, undefined, { prebuilt: false }))(small, jobs)[0]
  const flip = folder => {
    const file = at(folder, "quads.metallib"), bytes = readFileSync(file)
    for (let i = bytes.length >> 1; i < bytes.length; i += 97) bytes[i] ^= 0x5a
    writeFileSync(file, bytes)
  }
  const harms = { "cut short": folder => truncateSync(at(folder, "quads.metallib"), 9000), "empty": folder => writeFileSync(at(folder, "quads.metallib"), ""),
    "something else": folder => writeFileSync(at(folder, "quads.metallib"), "not a library".repeat(999)), "damaged inside": flip }
  for (const [what, harm] of Object.entries(harms)) {
    let log = ""
    const picture = (await player(plain, undefined, { harm, heard: text => log = text }))(small, jobs)[0]
    tell(picture.equals(right) && LOADS.test(log), `a library ${what} leaves the same picture and says why`)
  }
  // The app gets the very library that was compared above, under its signature.
  const { folder } = await program("metal", opened(readFileSync(art))), app = await native(project)
  const inside = readFileSync(join(app, "Contents/MacOS", project.title)).includes(readFileSync(at(folder, "quads.metallib")))
  const signed = spawnSync("codesign", ["--verify", "--strict", "--deep", app]).status === 0
  tell(inside && signed, "the signed Mac app has this library inside")
  // Without Apple's shader compiler a build has the text alone.
  const tools = join(dir, "tools"), bare = join(dir, "bare"), request = { metal: "text", sum: 7, prebuilt: true }
  for (const folder of [tools, bare]) mkdirSync(folder)
  writeFileSync(join(tools, "xcrun"), "#!/bin/sh\necho 'error: cannot execute tool metal' >&2\nexit 1\n")
  chmodSync(join(tools, "xcrun"), 0o755)
  assert.equal(await building("metal-library", [bare], request, { PATH: tools + delimiter + process.env.PATH }), "[]")
  const alone = readFileSync(join(bare, "quads_metal.h"), "utf8")
  assert.match(alone, /^#define REND_QUADS_SUM 7u\n#define REND_QUADS_SOURCE /)
  assert.doesNotMatch(alone, /REND_QUADS_BUILT/)
  const neither = await player(plain, undefined, { harm: folder => { harms.empty(folder); unreadable(folder) } })
  assert.throws(() => neither(small, jobs), /the shaders do not compile: [^]*the player compiled this/)
}
if (wanted("pacing")) {
  const { folder, exe } = await program("pacing", plain), files = ["art", "list", "broken"].map(name => join(folder, name))
  const { words } = facts["a tile keeps its brightness when it is drawn small"]
  const blank = png({ ...painted.atlas, data: Buffer.alloc(painted.atlas.data.length) })
  writeFileSync(files[0], block(plain, ...small))
  writeFileSync(files[1], Buffer.from(words.buffer, words.byteOffset, words.byteLength))
  writeFileSync(files[2], block(plain, [blank, Buffer.of(0)], small[1]))
  execFileSync(exe, files, { env: { ...process.env, MTL_DEBUG_LAYER: "1" }, stdio: "inherit" })
}
if (wrong) console.log(`The pictures that differ are in ${kept}`)
process.exitCode = wrong ? 1 : 0
