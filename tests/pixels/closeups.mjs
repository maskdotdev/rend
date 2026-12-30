// node --test tests/pixels/closeups.mjs
// Close-ups of the game that docs/worlds.md teaches, through ./rend. Checks their pixels against whole pictures, what a fast
// display shows while the clock stands still, two builds beside each other and videos. The expected pixels come from the
// WebAssembly painter, which shares only the quads themselves with the command.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, delimiter, dirname, join } from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { decodePng } from "../../tools/lib/png.mjs"
import { headless } from "../../tools/pixels/build.mjs"
import { quadCamera } from "../../tools/pixels/camera.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { forget, moth, tidy } from "./moth.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
after(tidy)
const change = (...edits) => text => edits.reduce((text, [before, after]) => {
  assert.equal(text.split(before).length, 2, `the game no longer has '${before}'`)
  return text.replace(before, after)
}, text)
// The clock for players stands still for eight ticks, as in a hit-stop. The rules go on.
const game = moth(change(["clock: w.tick,", "clock: if w.tick > 48 { w.tick - 8 } else if w.tick > 40 { 40 } else { w.tick },"]))
const rules = join(game.home, "src/moth.blood"), original = readFileSync(rules, "utf8")
const dir = mkdtempSync(join(".rend/qa", "close-ups-")), file = name => join(dir, name)
forget(dir)
const exec = promisify(execFile)
const rend = async (...args) => JSON.parse((await exec("./rend", args.map(String))).stdout)
const sheet = (name, ...how) => rend("replay", "./" + game.home, file("run"), "--sheet", file(name), ...how)
const refused = async (message, ...how) => {
  const error = await sheet("none.png", ...how).then(() => null, error => error)
  assert.match(error?.stderr ?? `${how} was accepted`, message)
  assert.ok(!existsSync(file("none.png")))
}
// Twenty ticks to the left and eighty to the right. The moth moves in every tick and never reaches an edge.
{
  const world = await machine(game), tape = new world.codec.Tape(1, 0)
  world.reset(1)
  for (let tick = 0; tick < 100; tick++) {
    const keys = tick < 20 ? 1 : 2
    world.tick(keys)
    tape.append(keys, 0, 0)
  }
  assert.equal(world.outcome(), "running")
  writeFileSync(file("run"), tape.encode(world.s))
  world.tick(2)
  writeFileSync(file("diverged"), tape.encode(world.s))
}

/** A list of what the game draws at this tick, or on the way to it. */
async function listAt(tick, blend = 256) {
  const world = await machine(game, true, true), tape = world.codec.openTape(readFileSync(file("run")))
  world.reset(tape.seed, tape.profile, tape.version)
  for (let i = 0; i < tick; i++) world.tick(...tape.at(i), undefined, false)
  return Buffer.from(world.draw(blend))
}
const words = frame => new Uint32Array(frame.buffer, frame.byteOffset, frame.length / 4)
/** This part of a picture, as rows of pixels with `channels` bytes. */
const part = (data, width, { x, y, w, h }) => Buffer.concat(Array.from({ length: h }, (_, row) => Buffer.from(data.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4))))

const show = ({ x, y, w, h, zoom }) => ["--crop", [x, y, w, h].join(), "--zoom", zoom]
/** The same piece of what the WebAssembly painter makes of the whole stage at this size. */
async function expected(list, { x, y, w, h, zoom }) {
  const whole = (await quadCamera(game))(words(list), 320 * zoom, 180 * zoom)
  return part(whole, 320 * zoom, { x: x * zoom, y: y * zoom, w: w * zoom, h: h * zoom })
}
/** Reads close-ups of this size from a sheet. Each has 56 pixels for its two lines below it, a cell is at least 96 wide with 8
 *  around it, and with two builds there are 20 more above for a name. The heading takes what is left. */
function onSheet(name, count, width, height, builds = 1) {
  const { width: wide, height: high, data } = decodePng(readFileSync(file(name))), cell = Math.max(width, 96), above = builds > 1 ? 20 : 0
  const columns = Math.min(count, Math.floor(1560 / (cell + 8))), tall = above + height + 56, top = high - Math.ceil(count / columns) * builds * tall
  assert.ok(wide <= 1568 && high <= 3136 && top >= 36, `${name} has ${wide} x ${high} pixels`)
  return (i, build = 0) => part(data, wide, { x: 8 + i % columns * (cell + 8), y: top + (Math.floor(i / columns) * builds + build) * tall + above, w: width, h: height })
}

test("a close-up is that part of the whole picture, really drawn larger", async () => {
  const lists = [await listAt(30), await listAt(60)], camera = await quadCamera(game)
  await Promise.all([{ x: 0, y: 0, w: 320, h: 180, zoom: 1 }, { x: 301, y: 7, w: 19, h: 173, zoom: 1 }, { x: 120, y: 90, w: 80, h: 75, zoom: 3 }, { x: 40, y: 61, w: 201, h: 30, zoom: 2 },
    { x: 70, y: 83, w: 40, h: 5, zoom: 4 }, { x: 319, y: 179, w: 1, h: 1, zoom: 8 }, { x: 0, y: 0, w: 320, h: 180, zoom: 3 }].map(async (view, n) => {
    await sheet(`near-${n}.png`, "--at", "30,60", ...show(view))
    const near = onSheet(`near-${n}.png`, 2, view.w * view.zoom, view.h * view.zoom)
    for (const [i, list] of lists.entries()) assert.ok(near(i).equals(await expected(list, view)), `${JSON.stringify(view)} ${i}`)
    if (view.w === 320) assert.ok(!near(0).equals(near(1)), "the moth has moved")
  }))
  for (const [width, part] of [[320, { first: 170, rows: 11 }], [320, { first: -1, rows: 9 }], [320, { first: 1.5, rows: 9 }], [320, { first: 0, rows: 9.5 }], [300, { first: 0, rows: 9 }]]) assert.throws(() => camera(words(lists[0]), width, 180, part), /Invalid rows/)
  for (const [message, crop, zoom] of [[/outside the stage, which has 320 x 180/, "300,0,21,9", 1], [/outside/, "0,172,9,9", 1], [/--zoom must be .* 1 to 8/, "0,0,9,9", 13]]) await refused(message, "--at", 1, "--crop", crop, "--zoom", zoom)
})

test("a sheet holds these pixels, in between too, and a stopped clock shows whole ticks", async () => {
  const view = { x: 100, y: 140, w: 120, h: 30, zoom: 2 }, crop = ["--crop", "100,140,120,30", "--zoom", 2]
  const [plain, once, between, still] = await Promise.all([sheet("plain.png", "--at", "30-34/2", ...crop), sheet("once.png", "--at", "30-34/2", "--between", 1, ...crop),
    sheet("between.png", "--at", "30-31", "--between", 4, ...crop), sheet("still.png", "--at", "40-49", "--between", 2, ...crop)])
  assert.deepEqual(plain.moments.map(({ tick }) => tick), [30, 32, 34])
  assert.ok(readFileSync(file("plain.png")).equals(readFileSync(file("once.png"))) && once.verified, "one picture for each tick is no other sheet")
  assert.deepEqual(between.moments.map(({ tick }) => tick), [29.25, 29.5, 29.75, 30, 30.25, 30.5, 30.75, 31])
  // From 41 to 48 the clock stands at 40.
  assert.deepEqual(still.moments.map(({ tick, whole }) => whole ? -tick : tick), [39.5, 40, -41, -42, -43, -44, -45, -46, -47, -48, 48.5, 49])
  const shown = onSheet("between.png", 8, 240, 60), seen = new Set()
  for (const [i, blend] of [64, 128, 192, 256].entries()) {
    const picture = await expected(await listAt(30, blend), view)
    assert.ok(shown(i).equals(picture), `another picture at ${blend}`)
    seen.add(picture.toString("latin1"))
  }
  assert.equal(seen.size, 3, "two pixels in a tick make three places in four pictures")
})

test("another build stands below this one when both end the recording alike", async () => {
  const first = await sheet("first.png", "--at", "10,20"), crop = ["--at", "10-20/5", "--crop", "0,130,320,40"]
  await refused(/already on the sheet/, ...crop, "--against", first.build)
  try {
    writeFileSync(rules, change(["0xe8ecffff", "0x40ff40ff"])(original))
    const { build, against, moments, verified } = await sheet("both.png", ...crop, "--against", first.build)
    assert.deepEqual([against, verified, moments.length], [first.build, true, 3])
    assert.notEqual(build, first.build)
    const shown = onSheet("both.png", 3, 320, 40, 2)
    const inks = Array.from({ length: 6 }, (_, i) => {
      const picture = shown(i % 3, Math.floor(i / 3))
      return [[232, 236, 255], [64, 255, 64]].map(color => picture.includes(Buffer.from([...color, 255])))
    })
    assert.deepEqual(inks, [...Array(3).fill([false, true]), ...Array(3).fill([true, false])], "the new color stands above the old one")
    await sheet("whole.png", "--at", "10-20", "--against", first.build)
    await refused(/up to 24 pictures of the whole stage, and these are 26/, "--at", "10-22", "--against", first.build)
    // Rules that end another way cannot stand beside these.
    writeFileSync(rules, change(["w.x - 2, 0", "w.x - 3, 0"], ["w.x + 2, WIDTH", "w.x + 3, WIDTH"])(original))
    await refused(/diverged/, ...crop, "--against", first.build)
    const other = basename(dirname(await headless(game))).slice(0, 12)
    writeFileSync(rules, original)
    await refused(new RegExp(`Build ${other} ends this recording differently.*with the name of a build in \\.rend/recorders/${game.name}`), ...crop, "--against", other)
    await refused(/No build of/, ...crop, "--against", "zzzz")
  } finally { writeFileSync(rules, original) }
})

test("a picture of a run that goes wrong says where, like a replay without one", async () => {
  const said = (tape, ...how) => exec("./rend", ["replay", "./" + game.home, file(tape), ...how]).then(() => assert.fail(`${tape} replayed`), error => {
    assert.deepEqual([error.code, error.stdout], [1, ""], error.stderr)
    return error.stderr
  })
  const same = async (tape, message) => {
    const [plain, ...pictures] = await Promise.all([said(tape), said(tape, "--sheet", file("none.png")), said(tape, "--at", "50", "--frame", file("none-frame.png"))])
    assert.match(plain, message)
    // Only a replay without a picture takes the name of a build for those.
    const words = plain.replace(/\. Add --rules \w+ to use them/, "")
    assert.deepEqual(pictures, [words, words])
    assert.ok(!existsSync(file("none.png")) && !existsSync(file("none-frame.png")))
    return plain
  }
  const { hash, inputs } = await rend("replay", "./" + game.home, file("run"))
  await same("diverged", new RegExp(`Its ${inputs} inputs end in world hash ${hash}, and the recording names (?!${hash})\\d+`))
  try {
    writeFileSync(rules, change(["w.x - 2, 0", "w.x - 3, 0"])(original))
    const plain = await same("run", /Rules (\w+) still reproduce it\. Add --rules \1 to use them\. The worlds first differ at moment 1, where x is \d+ here and \d+ under those rules/)
    const build = plain.match(/Rules (\w+)/)[1]
    await refused(/That names a build for runs without pictures/, "--rules", build)
    // The module and the worker trap in the same input, far to the right where the first probe of a build never comes.
    writeFileSync(rules, change(["w.x + 2, WIDTH", "w.x + 2 + 0 * (1 / (w.x - 260)), WIDTH"])(original))
    await same("run", /Replay stopped at input 90 of 100/)
  } finally { writeFileSync(rules, original) }
})

test("a sheet refuses what does not fit or does nothing, and writes nothing", async () => {
  await Promise.all([[/room for \d+ close-ups of 320 x 180 pixels, and these are 101/, "--at", "0-100", "--crop", "0,0,320,180"], [/larger than a sheet/, "--at", 1, "--crop", "0,0,320,180", "--zoom", 8],
    [/outside the stage/, "--at", 1, "--crop", "310,0,11,10"], [/Add --crop/, "--zoom", 2], [/ends in .mp4/, "--slow", 2]].map(args => refused(...args)))
  await Promise.all([[/up to 24 pictures of the whole stage/, "--at", "1-7", "--between", 4], [/With --crop/, "--at", "0-30"], [/names no moments/, "--at", "9-2"], [/from 0 to 100/, "--at", "90-101"]].map(args => refused(...args)))
  for (const [message, ...args] of [[/--crop is for --sheet/, "--crop", "0,0,9,9"], [/--slow is for --sheet/, "--slow", 2]]) {
    await assert.rejects(rend("replay", "./" + game.home, file("run"), ...args), message)
  }
})

const has = program => { try { execFileSync(program, ["-version"], { stdio: "ignore" }); return true } catch { return false } }
test("a video holds every picture at its time", { skip: !has("ffmpeg") && "ffmpeg is not installed" }, async () => {
  const report = await sheet("run.mp4", "--at", "38-52", "--between", 2, "--slow", 4, "--crop", "101,130,99,41")
  assert.deepEqual([report.from, report.to, report.pictures, report.seconds], [38, 52, 30, 1])
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file("run.mp4"), "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { maxBuffer: 64 << 20 })
  const width = 116, height = raw.length / 4 / width / 30
  assert.equal(height, 98, "both sides are even and nothing is missing")
  const second = await listAt(38), near = await expected(second, { x: 101, y: 130, w: 99, h: 41, zoom: 1 })
  const shown = part(raw.subarray(width * height * 4), width, { x: 8, y: 8, w: 99, h: 41 })
  let sum = 0
  for (let i = 0; i < near.length; i++) sum += Math.abs(near[i] - shown[i])
  assert.ok(sum / near.length < 6, `the second picture is ${sum / near.length} away from tick 38`)
  await assert.rejects(sheet("gaps.mp4", "--at", "1,3"), /without gaps/)
  await assert.rejects(sheet("count.mp4", "--count", 3), /one stretch/)
  assert.deepEqual(readdirSync(dir).filter(name => /gaps|count/.test(name)), [])
})

test("a missing or failing ffmpeg says so and leaves nothing", async () => {
  const bin = mkdtempSync(join(process.cwd(), ".rend/qa/bin-")), path = process.env.PATH.split(delimiter), tool = join(bin, "ffmpeg"), where = join(bin, "where")
  forget(bin)
  const fails = async (message, script, tape = "run") => {
    if (script) {
      writeFileSync(tool, `#!/bin/sh\nfor file; do :; done\necho "$file" > "${where}"\n${script}\n`)
      chmodSync(tool, 0o755)
    }
    const env = { ...process.env, PATH: (script ? [bin, ...path] : path.filter(dir => !existsSync(join(dir, "ffmpeg")))).join(delimiter) }
    await assert.rejects(exec("./rend", ["replay", "./" + game.home, file(tape), "--sheet", file("none.mp4")], { env }), message)
    assert.ok(!existsSync(file("none.mp4")))
    if (script) assert.ok(!existsSync(dirname(readFileSync(where, "utf8").trim())), "the folder of a video that failed is still there")
  }
  await fails(/Install ffmpeg/)
  await fails(/Check ffmpeg with libx264. Unknown encoder/, "echo 'Unknown encoder libx264' >&2\nexit 1")
  // One that is killed gives no exit code. One that goes on writing must not get its folder back.
  await fails(/Check ffmpeg with libx264. It ended with signal 9/, "/bin/cat > /dev/null\nkill -9 $$")
  await fails(/diverged/, `trap '' TERM\nexec 3<&0\n/bin/cat <&3 > /dev/null &\nwhile :; do echo x >> "$file"; done`, "diverged")
})
