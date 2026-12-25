// node tests/pixels/keys.mjs
// Sends the same keys and clicks to the built web page and to the Mac player's view, then compares what
// each tick received. Neither opens a window or a browser.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { library, root, web } from "../../tools/pixels/build.mjs"
import { header } from "../../tools/pixels/host.mjs"
import { pixelProject } from "../../tools/pixels/project.mjs"
import { tapeCodec, tapeHeader } from "../../tools/pixels/tape.mjs"

const home = ".rend/qa/keys", SIZE = 16
const PRIMARY = 1, POINT = 2, SPACE = 4, DIGIT = 8, F = 16
const macCodes = { KeyF: 3, KeyV: 9, Digit1: 18, Space: 49 }
process.chdir(root)
mkdirSync(join(home, "src"), { recursive: true })
writeFileSync(join(home, "package.blood"), `Package { name: "keys", caps: [], deps: [Dep { name: "rend" }] }\n`)
writeFileSync(join(home, "src/keys.blood"), `namespace keys

pub fn reset(seed: u32, profile: u32, mut s: [u32]) -> u32 { 1 }
pub fn tick(keys: u32, x: u32, y: u32, mut s: [u32]) -> u32 { 1 }
pub fn paint(s: [u32], prev: [u32], alpha: u32, mut pixels: [u32]) -> u32 { 1 }
pub fn spectator(s: [u32]) -> u32 { 0 }
`)

const game = bindings => ({ name: "keys", home, renderer: "pixels", ...pixelProject({ renderer: "pixels", id: "org.example.keys",
  title: "Keys", display: "Keys", description: "Press keys.", width: SIZE, height: SIZE, words: 1, keys: 31, demo: true,
  bindings: { Space: SPACE, Digit1: DIGIT, ...bindings }, controls: { primary: PRIMARY, point: POINT, confirm: SPACE } }, "export.json", home) })

// An event is a key code with + for down, - for up or * for a repeat, a pointer position after @ to move, ! to
// press or ^ to release, or a dot for one tick.
async function playWeb(project, page, demo, events) {
  const html = readFileSync(page, "utf8"), toggled = []
  const script = inflateSync(Buffer.from(html.match(/atob\("([^"]+)"\)/)[1], "base64")).toString()
  const target = fields => Object.assign(new EventTarget(), fields)
  let frame, blob, saves = 0, now = 0, buttons = 0
  const full = element => { document.fullscreenElement = element; toggled.push(element) }
  const failure = { hidden: true }, canvas = target({
    getContext: () => ({ putImageData() {} }), setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: SIZE, height: SIZE }),
  })
  const app = { requestFullscreen: async () => full(app) }
  const elements = { game: canvas, failure, app, bundle: { textContent: html.match(/id="bundle">([^<]*)</)[1], remove() {} } }
  const document = target({ fullscreenElement: null, exitFullscreen: async () => full(null),
    getElementById: id => elements[id], createElement: () => ({ click() { saves++ } }) })
  const window = target({})
  const globals = { document, window, location: { search: demo ? "?seed=1&demo" : "?seed=1", hash: "" }, ImageData: class {},
    requestAnimationFrame: next => { frame = next }, cancelAnimationFrame() {}, setTimeout() {},
    URL: { createObjectURL: data => { blob = data } } }
  new Function(...Object.keys(globals), script)(...Object.values(globals))
  while (!frame && failure.hidden) await new Promise(setImmediate)

  const send = (to, type, fields) => to.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields))
  frame(now)
  for (const event of events) {
    const [, code, action] = event.match(/^(\w+)([-+*])$/) ?? []
    if (event === ".") frame(now += 1000 / 60)
    else if (code) send(window, action === "-" ? "keyup" : "keydown", { code, repeat: action === "*" })
    else {
      const [clientX, clientY] = event.slice(1).split(",").map(n => Number(n) + 0.5), move = event[0] === "@"
      if (!move) buttons = event[0] === "!" ? 1 : 0
      send(canvas, move ? "pointermove" : buttons ? "pointerdown" : "pointerup",
        { clientX, clientY, button: move ? -1 : 0, buttons, pointerId: 1, pointerType: "mouse" })
    }
  }
  assert.ok(failure.hidden, failure.textContent)
  const tape = tapeCodec(project).openTape(Buffer.from(await blob.arrayBuffer()))
  return { ticks: Array.from({ length: tape.length }, (_, i) => [...tape.at(i)]), toggles: toggled.length, saves }
}

async function buildMac(project, name) {
  const dir = join(home, name), lib = await library(project), exe = join(dir, "keys")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "project.h"), header(project))
  writeFileSync(join(dir, "pixel_tape_format.h"), tapeHeader(project))
  execFileSync("xcrun", ["clang", "-std=gnu11", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=15.0",
    "-I", dir, "-I", lib, "tests/pixels/keys.m", join(lib, "game.a"),
    ...["Cocoa", "QuartzCore", "IOSurface"].flatMap(name => ["-framework", name]), "-lz", "-o", exe], { stdio: "inherit" })
  return exe
}
const playMac = (exe, demo, events) => JSON.parse(execFileSync(exe, [String(Number(demo)),
  ...events.map(event => event.replace(/^\w+/, code => macCodes[code]))], { encoding: "utf8", timeout: 10000 }))

assert.throws(() => game({ KeyV: F }), /KeyV is reserved for saving a replay/)
assert.throws(() => game({ KeyÅ: F }), /not a key every player can bind/)

// Every case ends by saving, so V has to work whatever F does.
const still = keys => [keys, 0, 0]
const cases = {
  unbound: [
    ["F toggles full screen", "KeyF+ . KeyF* . KeyF- . KeyF+ KeyF- .", [0, 0, 0, 0].map(still), 2],
  ],
  bound: [
    ["F is held, released and tapped like any key", "KeyF+ . KeyF* . KeyF- . KeyF+ KeyF- . .", [F, F, 0, F, 0].map(still), 0],
    ["a second tap waits for its own edge", "KeyF+ KeyF- . KeyF+ KeyF- . . .", [F, 0, F, 0].map(still), 0],
    ["a selection, F and a click share a tick", "@5,6 . Digit1+ KeyF+ !7,8 . Digit1- KeyF- ^7,8 . @8,8 . @9,8 . .",
      [[POINT, 5, 6], [DIGIT | F | PRIMARY | POINT, 7, 8], [0, 7, 8], [POINT, 8, 8], [POINT, 9, 8], [0, 9, 8]], 0],
    ["F leaves a demo running", "KeyF+ . KeyF- .", [0, 0].map(still), 0, true],
  ],
}
const silicon = process.platform === "darwin" && process.arch === "arm64"
for (const [name, list] of Object.entries(cases)) {
  const project = game(name === "bound" ? { KeyF: F } : {}), page = await web(project)
  const exe = silicon && await buildMac(project, name)
  for (const [title, text, ticks, toggles, demo = false] of list) {
    const events = [...text.split(" "), "KeyV+"], expected = { ticks, toggles, saves: 1 }
    assert.deepEqual(await playWeb(project, page, demo, events), expected, `web: ${title}`)
    if (exe) assert.deepEqual(playMac(exe, demo, events), expected, `Mac: ${title}`)
  }
}
console.log(`Pixel keys passed on the web${silicon ? " and Mac" : ""}`)
