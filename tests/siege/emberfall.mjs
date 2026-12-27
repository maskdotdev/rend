// The original battle of 1,000 on the shared pixel players. The native search tool supplies the
// expected battles, which the new game must repeat with its agent and with a person's clicks. Live runs
// replay whole battles on the Mac, Chromium and WebKit, then take over from the agent with real input.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { readProject } from "../../tools/export/project.mjs"
import { checkField } from "./art.mjs"
import { native, wasm, web } from "../../tools/pixels/build.mjs"
import { evidence, hooks, playMac, playWeb, together } from "../../tools/pixels/evidence.mjs"
import { machine } from "../../tools/pixels/machine.mjs"

const MiB = 1 << 20
const TAKEOVER = 60 // the agent has cast twice, its rally is due at 90
const REST = 3 // seconds the finished battle stays on screen before its idle memory is read
const SPELLS = { rally: "Digit1", fire: "Digit2", frost: "Digit3" }
const RALLY_BUTTON = [508, 792], RESUME_BUTTON = [768, 793]

const exec = promisify(execFile)
const rend = async (...args) => JSON.parse((await exec("./rend", args.map(String))).stdout)
const facts = ({ tick, phase, gate, kills, losses, casts }) => ({ tick, phase, gate, kills, losses, casts })
const known = ({ verdict, casts, ...rest }) =>
  facts({ ...rest, phase: ["fighting", "held", "breached"].indexOf(verdict), casts: casts.length })

/** A person at the controls of a headless battle. Every input is recorded. */
function player(world, { seed, profile, version }) {
  const { bindings, controls } = world.project, tape = new world.codec.Tape(seed, profile, version)
  let x = 0, y = 0
  world.reset(seed, profile, version)
  const now = () => facts(world.observe())
  const input = (keys, live = true) => {
    assert.equal(world.tick(keys, x, y, undefined, live), 1)
    assert.ok(tape.append(keys, x, y))
  }
  const wait = inputs => { for (; inputs > 0; inputs--) input(0) }
  return {
    tape, now, wait,
    follow(parent, length) {
      for (let i = 0, keys; i < length; i++) {
        [keys, x, y] = parent.at(i)
        input(keys, false)
      }
    },
    press(code) { input(bindings[code]); wait(1) },
    click(...point) { [x, y] = point; input(controls.primary | controls.point); wait(1) },
    /** Every input of a running battle advances it by one tick. */
    until(tick) { wait(tick - now().tick); assert.equal(now().tick, tick) },
  }
}

/** The agent's battle again, with every cast after the first made by hand on the same tick. */
function orders(world, start, agent) {
  const { tape, now, press, click, until } = player(world, start)
  press("KeyA")
  press("KeyA")
  assert.equal(now().casts, 1)
  for (const { tick, action, x, y } of agent.casts.slice(1)) {
    until(tick - 2)
    press(SPELLS[action])
    const { casts } = now()
    click(x, y)
    assert.equal(now().casts, casts + 1, `${action} was refused at tick ${tick}`)
  }
  until(agent.tick)
  assert.deepEqual(now(), known(agent), "The same orders by hand ended another battle")
  return tape.encode(world.s)
}

/** Takes over from the agent, then uses every control. Also returns the inputs worth looking at. */
function takeover(world, parent, agent, opening) {
  const { tape, now, wait, follow, press, click, until } = player(world, parent), stops = new Set()
  const stop = () => stops.add(tape.length)
  const due = (action, after) => agent.casts.find(cast => cast.action === action && cast.tick > after)
  const rally = due("rally", TAKEOVER), fire = due("fire", TAKEOVER)

  follow(parent, TAKEOVER)
  const earlier = agent.casts.filter(({ tick }) => tick < now().tick).length
  assert.equal(now().casts, earlier)
  press("Digit1")
  click(rally.x, rally.y)
  assert.equal(now().casts, earlier + 1)
  until(fire.tick + 15)
  assert.equal(now().casts, earlier + 1, "A cast must take over from the agent")
  stop()

  press("Digit2")
  click(fire.x, fire.y)
  assert.equal(now().casts, earlier + 2)
  wait(10)
  press("Space")
  const paused = now()
  wait(20)
  click(fire.x, fire.y)
  assert.deepEqual(now(), paused, "Time and orders must stop during a pause")
  stop()
  press("Period")
  assert.equal(now().tick, paused.tick + 1)

  press("KeyZ")
  const rewound = now()
  assert.deepEqual([rewound.tick, rewound.casts], [paused.tick - 299, earlier], "A rewind undoes 300 ticks and their casts")
  assert.ok(rewound.tick < TAKEOVER)
  wait(10)
  assert.deepEqual(now(), rewound, "A rewind must pause")
  stop()
  click(...RESUME_BUTTON)
  press("KeyA")
  press("KeyA")
  until(rally.tick + 15)
  assert.equal(now().casts, earlier, "The agent must stay off")
  click(...RALLY_BUTTON)
  click(rally.x, rally.y)
  assert.equal(now().casts, earlier + 1)
  press("Digit3")
  click(fire.x, fire.y)
  assert.equal(now().casts, earlier + 1, "Frost is still cooling down")
  stop()

  press("KeyR")
  const fresh = now()
  assert.deepEqual(fresh, { tick: 0, phase: 0, gate: 1000, kills: 0, losses: 0, casts: 0 })
  wait(10)
  assert.deepEqual(now(), fresh, "A restart waits for the player")
  stop()
  press("KeyA")
  until(opening.tick)
  assert.deepEqual(now(), known(opening), "The restarted agent fought another battle")
  stop()
  return { bytes: tape.encode(world.s), stops }
}

// Follows evidence.h. From input REND_TAKEOVER, each press of the recording in REND_SESSION goes through AppKit.
const events = `
static void qa_click(uint32_t x, uint32_t y) {
    const NSRect area = picture.frame;
    const NSPoint at = [stage convertPoint:NSMakePoint(NSMinX(area) + (x + .5) * NSWidth(area) / WIDTH,
        NSMaxY(area) - (y + .5) * NSHeight(area) / HEIGHT) toView:nil];
    for (int up = 0; up < 2; up++) {
        NSEvent *event = [NSEvent mouseEventWithType:up ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDown
            location:at modifierFlags:0 timestamp:CACurrentMediaTime() windowNumber:window.windowNumber
            context:nil eventNumber:up clickCount:1 pressure:!up];
        if (up) [stage mouseUp:event];
        else [stage mouseDown:event];
    }
}

static void qa_press(uint32_t mask) {
    uint16_t code = 0;
    while (code < HARDWARE_KEYS && key_masks[code] != mask) code++;
    if (code == HARDWARE_KEYS) qa_fail("no key makes this input");
    for (int up = 0; up < 2; up++) {
        NSEvent *event = [NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown
            location:NSZeroPoint modifierFlags:0 timestamp:CACurrentMediaTime() windowNumber:window.windowNumber
            context:nil characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:code];
        if (up) [stage keyUp:event];
        else [stage keyDown:event];
    }
}

static void qa_events(void) {
    static PixelTape session;
    static uint32_t from;
    uint32_t keys, x, y;
    if (!calls) {
        const char *at = getenv("REND_TAKEOVER"), *file = getenv("REND_SESSION");
        NSData *data = file ? [NSData dataWithContentsOfFile:@(file)] : nil;
        from = at ? (uint32_t)atoi(at) : 0;
        if (!from || from >= replay.length || !tape_open(&session, data.bytes, data.length)) qa_fail("needs a session");
        stop_at = session.length;
    }
    if (!tape_next(&session, &keys, &x, &y)) qa_fail("the session ended early");
    if (calls < from) return;
    if (calls == from) {
        if (!watching) qa_fail("the replay ended early");
        qa_click(0, 0);
        if (watching) qa_fail("a click did not take over");
    }
    if (keys & REND_PRIMARY) qa_click(x, y);
    keys &= ~(REND_PRIMARY | REND_POINT);
    for (; keys; keys &= keys - 1) qa_press(keys & -keys);
}
`

function takeoverHooks(dir) {
  const header = ".rend/qa/emberfall_qa.h", draft = join(dir, "emberfall_qa.h")
  mkdirSync(".rend/qa", { recursive: true })
  writeFileSync(draft, "#define QA_EVENTS\n" + readFileSync(hooks) + events)
  renameSync(draft, header) // one path, so an unchanged header reuses its build
  return header
}

/** Repeats the session in a browser. Its inputs become real keys and clicks from the takeover on. */
const browser = (project, engine, page, folder, { bytes, stops }) => signal => playWeb(project, engine, signal, async tab => {
  const world = await machine(project, true, true), session = world.codec.openTape(bytes)
  const { primary, point } = project.controls
  world.reset(session.seed, session.profile, session.version)
  await tab.open(page)
  await tab.advance(TAKEOVER)
  for (let i = 0; i < TAKEOVER; i++) world.tick(...session.at(i), undefined, false)
  await tab.check(world, "the takeover")
  assert.equal((await tab.stats()).watching, true)
  await tab.page.mouse.click(0, 0)
  assert.equal((await tab.stats()).watching, false)
  for (let at = TAKEOVER; at < session.length;) {
    const [keys, x, y] = session.at(at)
    if (keys & primary) await tab.page.mouse.click(x, y)
    for (let rest = keys & ~(primary | point); rest; rest &= rest - 1) {
      await tab.page.keyboard.press(Object.keys(project.bindings).find(code => project.bindings[code] === (rest & -rest)))
    }
    let end = at + 1
    while (end < session.length && !stops.has(end) && !session.at(end)[0]) end++
    await tab.advance(end - at)
    while (at < end) world.tick(...session.at(at++))
    if (stops.has(at)) await tab.check(world, "input " + at)
  }
  return { clock: "simulated 60 Hz", samples: stops.size + 1, recording: await tab.save(folder, bytes) }
})

function checkSizes(project, app, page) {
  const exe = join(app, "Contents/MacOS", project.title)
  const sizes = {
    installed: readdirSync(app, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .reduce((sum, { parentPath, name }) => sum + statSync(join(parentPath, name)).size, 0),
    executable: statSync(exe).size,
    page: statSync(page).size,
  }
  assert.ok(sizes.installed < 1.75 * MiB, `The Mac app is ${sizes.installed} bytes, over 1.75 MiB`)
  assert.ok(sizes.executable < 512 * 1024, `The Mac executable is ${sizes.executable} bytes, over 512 KiB`)
  assert.ok(sizes.page < 1.75 * MiB, `The offline page is ${sizes.page} bytes, over 1.75 MiB`)
  return sizes
}

/** Replays one recording in every player and measures the Mac process that the public hooks open. */
async function watch(project, bytes, inputs, parent, environment, rest) {
  const settings = { ...environment, REND_MEASURE: String(rest) }, before = { ...process.env }
  let result
  Object.assign(process.env, settings)
  try { result = await evidence(project, bytes, "both", parent) }
  finally {
    for (const name of Object.keys(settings)) {
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    }
  }
  const { macos, chromium, webkit } = result
  assert.deepEqual([macos, chromium, webkit].map(({ recording }) => recording), Array(3).fill("identical"))
  assert.ok(macos.surfaces >= 6, `Only ${macos.surfaces} Mac surfaces were compared`)
  assert.deepEqual([chromium.samples, webkit.samples], [8, 8])
  const measured = JSON.parse(readFileSync(join(result.folder, "macos/measured.json"), "utf8"))
  assert.equal(measured.inputs, inputs)
  assert.ok(measured.frames > 1 && measured.surfaces >= 1 && measured.surfaceBytes > 0)
  assert.ok(measured.restingBytes > 0 && measured.peakBytes < 48 * MiB, `The Mac player peaked at ${measured.peakBytes} bytes, over 48 MiB`)
  if (rest) assert.ok(measured.restingBytes < 24 * MiB, `The finished battle rests at ${measured.restingBytes} bytes, over 24 MiB`)
  return { ...result, macos: { ...macos, ...measured } }
}

/** `agent` and `idle` are full playtests from the native search tool. Everything is kept in `folder`. */
export async function checkEmberfall({ full = false, live = false, folder, agent, idle }) {
  const project = readProject("emberfall"), dir = resolve(folder, "emberfall")
  const file = name => join(dir, `${name}.${project.tape.extension}`)
  mkdirSync(dir)
  assert.deepEqual([project.title, project.width, project.height, project.policies], ["Emberfall", 1536, 864, ["defend", "idle"]])
  // Fixed here too, so the two games cannot drift together.
  assert.deepEqual([agent.seed, agent.gate, agent.kills, agent.losses], [1234, 936, 1486, 434])
  assert.deepEqual([idle.seed, idle.tick, idle.kills, idle.losses], [1234, 3107, 850, 632])
  assert.ok(project.controls.primary, "The battle needs a primary button")
  const bits = ["Space", "KeyA", "KeyZ", "KeyR", "Period", ...Object.values(SPELLS)].map(code => project.bindings[code])
  assert.ok(bits.every(bit => bit && !(bit & (bit - 1))) && new Set(bits).size === bits.length, "Each control needs a bit of its own")

  await wasm(project, true) // once, before the commands share it
  const playtest = (policy, { seed }, name = policy, ...limit) => () =>
    rend("playtest", "emberfall", "--policy", policy, "--seed", seed, ...limit, "--save", file(name))
  const at = ticks => () => rend("siege", "playtest", "--agent", "--seed", agent.seed, "--ticks", ticks)
  const [defend, fall, short, opening, half] = await together([
    playtest("defend", agent), playtest("idle", idle), playtest("defend", agent, "short", "--ticks", 300), at(300), at(1800)])
  assert.deepEqual([defend.outcome, fall.outcome, short.outcome, short.inputs], ["win", "loss", "running", 300])
  assert.deepEqual(facts(defend.metrics), known(agent), "The agent fought another battle")
  assert.deepEqual(facts(fall.metrics), known(idle), "The undefended gate fell in another battle")

  const world = await machine(project), parent = world.codec.openTape(readFileSync(file("defend")))
  const marks = new Map([opening, half].map(mark => [mark.tick, known(mark)]))
  world.reset(parent.seed, parent.profile, parent.version)
  for (let i = 0; i < parent.length && marks.size; i++) {
    world.tick(...parent.at(i))
    const seen = facts(world.observe())
    if (!marks.has(seen.tick)) continue
    assert.deepEqual(seen, marks.get(seen.tick))
    marks.delete(seen.tick)
  }
  assert.equal(marks.size, 0)

  writeFileSync(file("orders"), orders(world, parent, agent), { flag: "wx" })
  const session = takeover(await machine(project, false, true), parent, agent, opening)
  writeFileSync(file("takeover"), session.bytes, { flag: "wx" })
  const runs = { defend, idle: fall, short }
  for (const name of ["defend", "idle", "short", "orders", "takeover"]) {
    const run = await rend("replay", "emberfall", file(name))
    assert.equal(run.verified, true)
    if (runs[name]) assert.deepEqual([run.hash, run.metrics, run.inputs], [runs[name].hash, runs[name].metrics, runs[name].inputs])
    else runs[name] = run
  }
  assert.equal(runs.orders.outcome, "win")
  const summary = { fighters: 1000, folder: dir, runs }
  console.log(`Emberfall repeated the original battles, by agent and by hand. The gate held with ${defend.metrics.gate} HP.`)
  if (!live) return summary

  const app = await native(project)
  summary.bytes = checkSizes(project, app, await web(project))
  const block = readFileSync(join(app, "Contents/Resources/game.rpk"))
  const { packArt } = await import("../../examples/siege/art.mjs")
  await packArt(dir, { inspect(sheet, packed) {
    summary.art = checkField(sheet, packed, false)
    assert.ok(block.subarray(4).equals(packed.subarray(4)), "The app must carry the original battlefield")
    assert.equal(block.readUInt32LE(), summary.art.resident_bytes)
    assert.ok(block.length < 1.5 * MiB && summary.art.resident_bytes <= 2 * MiB)
  } })
  // Finder and 'open' apply these to the shipped app. A direct launch has to add them.
  const environment = JSON.parse(execFileSync("plutil", ["-extract", "LSEnvironment", "json", "-o", "-",
    join(app, "Contents/Info.plist")], { encoding: "utf8" }))
  assert.deepEqual(environment, { MallocSpaceEfficient: "1", MallocMaxMagazines: "1" })

  // One at a time, because a second window would cover the first.
  summary.players = {}
  for (const name of full ? ["defend", "idle"] : ["short"]) {
    console.log(`Playing ${runs[name].inputs} inputs of ${name} on the Mac, Chromium and WebKit. Keep the window visible.`)
    summary.players[name] = await watch(project, readFileSync(file(name)), runs[name].inputs, dir, environment, full ? REST : 0)
  }
  const source = full ? "defend" : "short", page = await web(project, { tape: readFileSync(file(source)) })
  const qa = await native(project, { qa: true, qaHeader: takeoverHooks(dir) })
  const [macos, chromium, webkit] = await together([
    signal => playMac(project, qa, join(dir, "takeover-macos"), { file: file(source), expected: session.bytes, signal,
      env: { ...environment, REND_TAKEOVER: String(TAKEOVER), REND_SESSION: file("takeover") } }),
    ...["chromium", "webkit"].map(engine => browser(project, engine, page, join(dir, "takeover-" + engine), session)),
  ], 60 + Math.ceil(runs.takeover.inputs / 40))
  assert.deepEqual([macos, chromium, webkit].map(({ recording }) => recording), Array(3).fill("identical"))
  summary.takeover = { macos, chromium, webkit }
  console.log("The Mac, Chromium and WebKit matched every battle, picture and recording, including a takeover with real input.")
  return summary
}
