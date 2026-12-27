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
import { gameProject } from "../../tools/pixels/project.mjs"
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

// Holding Space is a fight. In row 100 the game answers for its own buttons, each at the column of its number.
const brawl = ".rend/qa/brawl"
mkdirSync(join(brawl, "src"), { recursive: true })
writeFileSync(join(brawl, "package.blood"), `Package { name: "brawl", caps: [], deps: [Dep { name: "rend" }] }\n`)
writeFileSync(join(brawl, "src/brawl.blood"), `namespace brawl

pub fn reset(seed: u32, profile: u32, mut s: [u32]) -> u32 {
    s[0] = 0
    1
}
pub fn tick(keys: u32, x: u32, y: u32, mut s: [u32]) -> u32 {
    s[0] = keys & ${SPACE}
    1
}
pub fn paint(s: [u32], prev: [u32], alpha: u32, mut pixels: [u32]) -> u32 { 1 }
pub fn describe(s: [u32]) -> rend.pixels.Scene { rend.pixels.Scene { action: s[0] != 0 } }
pub fn pointer(screen: u32, x: u32, y: u32) -> u32 { if y == 100 { x } else { 0 } }
pub fn spectator(s: [u32]) -> u32 { 0 }
`)

const game = (bindings, width = SIZE, height = SIZE, name = "keys", home = ".rend/qa/keys") => ({ name, home, renderer: "pixels", ...gameProject({ renderer: "pixels", id: "org.example.keys",
  title: "Keys", display: "Keys", description: "Press keys.", width, height, words: 1, keys: 31, demo: true,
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
    getBoundingClientRect: () => ({ left: 0, top: 0, width: project.width, height: project.height }),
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

// The standard buttons need a larger window. On the Mac each case ends with the window's closes, minimizes and
// drags, the button under the pointer and whether the buttons show. A ~ switches to another application. A
// browser has no such buttons, so there the same press belongs to the game.
const FULL = 1, MOVE = 2, MINIMIZE = 4, CLOSE = 5
const buttons = [
  ["close acts on release and stays out of the game", "@28,26 !28,26 . ^28,26 . .",
    [[POINT, 28, 26], [0, 28, 26], [0, 28, 26]], 0, [1, 0, 0, CLOSE, 1]],
  ["minimize", "@60,26 . !60,26 ^60,26 .", [[POINT, 60, 26], [POINT, 60, 26]], 0, [0, 1, 0, 0, 0]],
  ["full screen and back", "@92,26 . !92,26 ^92,26 @92,26 !92,26 ^92,26 .", [[POINT, 92, 26], [POINT, 92, 26]], 2, [0, 0, 0, 0, 0]],
  ["full screen has nothing to minimize to, and the buttons stay", "KeyF+ KeyF- @60,26 !60,26 ^60,26 .", [[POINT, 60, 26]], 1,
    [0, 0, 0, MINIMIZE, 1]],
  ["full screen from the keyboard forgets where the pointer was", "@92,26 . KeyF+ KeyF- .", [[POINT, 92, 26], [0, 92, 26]], 1,
    [0, 0, 0, 0, 0]],
  ["resting on full screen", "@92,26 .", [[POINT, 92, 26]], 0, [0, 0, 0, FULL, 1]],
  ["the end of the pill moves the window", "@11,26 !11,26 ^11,26 .", [[POINT, 11, 26]], 0, [0, 0, 1, MOVE, 1]],
  ["a press beside the buttons plays the game", "@200,20 . !200,20 . ^200,20 .",
    [[POINT, 200, 20], [PRIMARY | POINT, 200, 20], [0, 200, 20]], 0, [0, 0, 0, 0, 1]],
  ["the buttons hide from a press that strays from the game", "@90,90 . !90,90 @28,26 .",
    [[POINT, 90, 90], [PRIMARY | POINT, 28, 26]], 0, [0, 0, 0, CLOSE, 0]],
  ["letting go elsewhere cancels", "@28,26 . !28,26 @90,90 ^90,90 .", [[POINT, 28, 26], [POINT, 90, 90]], 0, [0, 0, 0, 0, 0]],
  ["a press that began in the game never closes it", "@90,90 . !90,90 . @28,26 ^28,26 .",
    [[POINT, 90, 90], [PRIMARY | POINT, 90, 90], [POINT, 28, 26]], 0, [0, 0, 0, CLOSE, 1]],
  ["a demo can be closed without taking over", "@28,26 . !28,26 ^28,26 .", [[0, 28, 26], [0, 28, 26]], 0, [1, 0, 0, CLOSE, 1], true],
  ["a demo can be moved without taking over", "@11,26 . !11,26 ^11,26 .", [[0, 11, 26], [0, 11, 26]], 0, [0, 0, 1, MOVE, 1], true],
  ["a demo the player just came back to can be closed", "@28,26 . ~ !28,26 ^28,26 .", [[0, 28, 26], [0, 28, 26]], 0,
    [1, 0, 0, CLOSE, 1], true],
]
// The same for a game with fights. After an & half a second has gone by.
const fights = [
  ["a fight has no buttons", "Space+ . @28,26 . !28,26 ^28,26 .",
    [[SPACE, 0, 0], [SPACE | POINT, 28, 26], [SPACE | PRIMARY | POINT, 28, 26]], 0, [0, 0, 0, 0, 0]],
  ["clicking on as it ends stays in the game", "Space+ . @28,26 . Space- . !28,26 ^28,26 .",
    [[SPACE, 0, 0], [SPACE | POINT, 28, 26], [0, 28, 26], [PRIMARY | POINT, 28, 26]], 0, [0, 0, 0, 0, 0]],
  ["and so does clicking for longer", "Space+ . @28,26 . Space- . & !28,26 ^28,26 .",
    [[SPACE, 0, 0], [SPACE | POINT, 28, 26], [0, 28, 26], [PRIMARY | POINT, 28, 26]], 0, [0, 0, 0, 0, 0]],
  ["a quick trip there and back is too soon", "Space+ . @28,26 . Space- . @90,90 @28,26 !28,26 ^28,26 .",
    [[SPACE, 0, 0], [SPACE | POINT, 28, 26], [0, 28, 26], [PRIMARY | POINT, 28, 26]], 0, [0, 0, 0, 0, 0]],
  ["the buttons come back for a pointer that left them", "Space+ . @28,26 . Space- . & @90,90 @28,26 !28,26 ^28,26 .",
    [[SPACE, 0, 0], [SPACE | POINT, 28, 26], [0, 28, 26], [POINT, 28, 26]], 0, [1, 0, 0, CLOSE, 1]],
  ["a slip off the edge between clicks stays in the game",
    "Space+ . @28,12 . Space- . & !28,12 ^28,12 . @28,8 @28,12 !28,12 ^28,12 . .",
    [[SPACE, 0, 0], [SPACE | POINT, 28, 12], [0, 28, 12], [PRIMARY | POINT, 28, 12], [POINT, 28, 12], [PRIMARY, 28, 12]], 0, [0, 0, 0, 0, 0]],
  ["switching applications is no trip away from the buttons", "Space+ . @28,26 . ~ . & . !28,26 ^28,26 .",
    [[SPACE, 0, 0], [SPACE | POINT, 28, 26], [0, 28, 26], [0, 28, 26], [PRIMARY | POINT, 28, 26]], 0, [0, 0, 0, 0, 0]],
  ["the game's own close button", "@5,100 . !5,100 ^5,100 .", [[POINT, 5, 100], [POINT, 5, 100]], 0, [1, 0, 0, CLOSE, 0]],
  ["the game's own minimize button", "@4,100 . !4,100 ^4,100 .", [[POINT, 4, 100], [POINT, 4, 100]], 0, [0, 1, 0, 0, 0]],
  ["the settings belong to the page, so here the game gets the press", "@3,100 . !3,100 ^3,100 .",
    [[POINT, 3, 100], [PRIMARY | POINT, 3, 100]], 0, [0, 0, 0, 0, 0]],
  ["so does an answer nobody knows", "@6,100 . !6,100 ^6,100 .", [[POINT, 6, 100], [PRIMARY | POINT, 6, 100]], 0, [0, 0, 0, 0, 0]],
]
const silicon = process.platform === "darwin" && process.arch === "arm64"
for (const [name, list] of Object.entries(cases)) {
  const project = game(name === "bound" ? { KeyF: F } : {}), page = await web(project)
  const exe = silicon && await buildMac(project, name)
  for (const [title, text, ticks, toggles, demo = false] of list) {
    const events = [...text.split(" "), "KeyV+"], expected = { ticks, toggles, saves: 1 }
    assert.deepEqual(await playWeb(project, page, demo, events), expected, `web: ${title}`)
    if (exe) assert.deepEqual(playMac(exe, demo, events), { ...expected, window: [0, 0, 0, 0, 0] }, `Mac: ${title}`)
  }
}
const wide = game({}, 320, 180)
assert.deepEqual(await playWeb(wide, await web(wide), false, "@28,26 . !28,26 . ^28,26 . KeyV+".split(" ")),
  { ticks: [[POINT, 28, 26], [PRIMARY | POINT, 28, 26], [0, 28, 26]], toggles: 0, saves: 1 }, "web: the corner belongs to the game")
if (silicon) {
  for (const [name, project, list] of [["window", wide, buttons], ["fight", game({}, 320, 180, "brawl", brawl), fights]]) {
    const exe = await buildMac(project, name)
    for (const [title, text, ticks, toggles, window, demo = false] of list) {
      const { saves, ...played } = playMac(exe, demo, text.split(" "))
      assert.deepEqual(played, { ticks, toggles, window }, `Mac: ${title}`)
    }
  }
}
console.log(`Pixel keys passed on the web${silicon ? " and Mac" : ""}`)
