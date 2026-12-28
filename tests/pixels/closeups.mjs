// node --test tests/pixels/closeups.mjs
// Close-ups of the game that docs/worlds.md teaches, through ./rend. Checks their pixels against whole pictures, what a fast
// display shows while the clock stands still, two builds beside each other and videos. tests/pixels/sheets.mjs has the layout.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { decodePng } from "../../tools/lib/png.mjs"
import { headless } from "../../tools/pixels/build.mjs"
import { darkroom, develop, quadCamera } from "../../tools/pixels/camera.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { grid } from "../../tools/pixels/sheet.mjs"
import { film } from "../../tools/pixels/video.mjs"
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

test("a close-up is that part of the whole picture, really drawn larger", async () => {
  const [frame, later] = [await listAt(30), await listAt(60)], camera = await quadCamera(game)
  for (const view of [{ x: 0, y: 0, w: 320, h: 180, zoom: 1 }, { x: 301, y: 7, w: 19, h: 173, zoom: 1 }, { x: 120, y: 90, w: 80, h: 75, zoom: 3 }, { x: 40, y: 61, w: 201, h: 30, zoom: 2 }, { x: 70, y: 83, w: 40, h: 5, zoom: 4 }, { x: 319, y: 179, w: 1, h: 1, zoom: 8 }]) {
    const { x, y, w, h, zoom } = view, wholes = [frame, later].map(list => Buffer.from(camera(words(list), 320 * zoom, 180 * zoom)))
    // Both are asked for at once, and the painter has one memory for all of its pictures.
    const near = await darkroom(game, view, draw => Promise.all([draw(frame), draw(later)]))
    for (const [i, whole] of wholes.entries()) assert.ok(near[i].equals(part(whole, 320 * zoom, { x: x * zoom, y: y * zoom, w: w * zoom, h: h * zoom })), `${JSON.stringify(view)} ${i}`)
    if (w === 320) assert.ok(!near[0].equals(near[1]), "the moth has moved")
  }
  // The same goes for whole pictures and for others who draw this game meanwhile, in another size.
  const large = { x: 0, y: 0, w: 320, h: 180, zoom: 3 }
  const [{ pictures }, others] = await Promise.all([develop(game, [frame, later, frame]), darkroom(game, large, draw => Promise.all([draw(later), draw(frame)]))])
  for (const [i, list] of [frame, later, frame].entries()) assert.ok(pictures[i].equals(Buffer.from(camera(words(list), 320, 180))), `whole picture ${i}`)
  for (const [i, list] of [later, frame].entries()) assert.ok(others[i].equals(Buffer.from(camera(words(list), 960, 540))), `large picture ${i}`)
  for (const [width, part] of [[320, { first: 170, rows: 11 }], [320, { first: -1, rows: 9 }], [320, { first: 1.5, rows: 9 }], [320, { first: 0, rows: 9.5 }], [300, { first: 0, rows: 9 }]]) assert.throws(() => camera(words(frame), width, 180, part), /Invalid rows/)
  for (const [view, message] of [[{ x: 300, y: 0, w: 21, h: 9, zoom: 1 }, /outside the stage, which has 320 x 180/], [{ x: 0, y: 172, w: 9, h: 9, zoom: 1 }, /outside/],
    [{ x: 0, y: 0, w: 9, h: 9, zoom: 13 }, /--zoom goes up to 12 on a stage of 320 x 180/]]) {
    await assert.rejects(darkroom(game, view, draw => draw(frame)), message)
  }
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
  const { width, height, data } = decodePng(readFileSync(file("between.png"))), { cell, tall } = grid(8, 240, 60)
  const seen = new Set()
  for (const [i, blend] of [64, 128, 192, 256].entries()) {
    const picture = await darkroom(game, view, async draw => Buffer.from(await draw(await listAt(30, blend))))
    assert.ok(part(data, width, { x: 8 + i * (cell + 8), y: height - 2 * tall, w: 240, h: 60 }).equals(picture), `another picture at ${blend}`)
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
    const { width, height, data } = decodePng(readFileSync(file("both.png"))), { cell, tall, above } = grid(3, 320, 40, 2)
    const inks = Array.from({ length: 6 }, (_, i) => {
      const picture = part(data, width, { x: 8 + i % 3 * (cell + 8), y: height - 2 * tall + above + Math.floor(i / 3) * tall, w: 320, h: 40 })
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
    await refused(new RegExp(`Build ${other} ends this recording differently`), ...crop, "--against", other)
    await refused(/No build of/, ...crop, "--against", "zzzz")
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
  const second = await listAt(38), near = await darkroom(game, { x: 101, y: 130, w: 99, h: 41, zoom: 1 }, async draw => Buffer.from(await draw(second)))
  const shown = part(raw.subarray(width * height * 4), width, { x: 8, y: 8, w: 99, h: 41 })
  let sum = 0
  for (let i = 0; i < near.length; i++) sum += Math.abs(near[i] - shown[i])
  assert.ok(sum / near.length < 6, `the second picture is ${sum / near.length} away from tick 38`)
  await assert.rejects(sheet("gaps.mp4", "--at", "1,3"), /without gaps/)
  await assert.rejects(sheet("count.mp4", "--count", 3), /one stretch/)
  assert.deepEqual(readdirSync(dir).filter(name => /gaps|count/.test(name)), [])
})

test("a missing or failing ffmpeg says so", async () => {
  const picture = { width: 2, height: 2, data: Buffer.alloc(12) }, path = process.env.PATH
  const bin = mkdtempSync(join(process.cwd(), ".rend/qa/bin-"))
  forget(bin)
  try {
    process.env.PATH = bin
    await assert.rejects(film("60/1", add => add(picture)), /Install ffmpeg/)
    writeFileSync(join(bin, "ffmpeg"), "#!/bin/sh\necho 'Unknown encoder libx264' >&2\nexit 1\n")
    chmodSync(join(bin, "ffmpeg"), 0o755)
    await assert.rejects(film("60/1", async add => { for (let i = 0; i < 99; i++) await add({ width: 512, height: 512, data: Buffer.alloc(512 * 512 * 3) }) }), /Check ffmpeg with libx264. Unknown encoder/)
    // One that is killed gives no exit code. One that goes on writing must not get its folder back.
    writeFileSync(join(bin, "ffmpeg"), "#!/bin/sh\n/bin/cat > /dev/null\nkill -9 $$\n")
    await assert.rejects(film("60/1", add => add(picture)), /Check ffmpeg with libx264. It ended with SIGKILL/)
    writeFileSync(join(bin, "ffmpeg"), `#!/bin/sh\nfor file; do :; done\necho "$file" > "${join(bin, "where")}"\ntrap '' TERM\nwhile :; do echo x >> "$file"; done\n`)
    await assert.rejects(film("60/1", async add => {
      await add(picture)
      while (!existsSync(join(bin, "where"))) await new Promise(resolve => setTimeout(resolve, 10))
      throw Error("no picture")
    }), /no picture/)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.ok(!existsSync(dirname(readFileSync(join(bin, "where"), "utf8").trim())), "the folder of a video that failed is still there")
    await assert.rejects(film("60/1", async () => {}), /needs a picture/)
  } finally { process.env.PATH = path }
})
