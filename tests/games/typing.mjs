// node tests/games/typing.mjs [--browser] [--webkit]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { root } from "../../tools/pixels/build.mjs"
import { portable } from "../../tools/export/portable.mjs"
import { share } from "../../tools/pixels/share.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/typing-"))
const load = file => import(pathToFileURL(join(dir, file)))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }))
const words = (...data) => new Uint32Array(data)
const line = (s, index) => Buffer.from(s.buffer, s.byteOffset + index * 4 + 4, s[index]).toString()

async function check() {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib", "tools/shade",
    "platform/course", "platform/quads", "tools/preview", "tools/art/pack.mjs", "tools/art/prepare.mjs", "platform/web", "platform/updates",
    "examples/foxfire/assets/atlas.png"]) cpSync(file, join(dir, file), { recursive: true })
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "platform/quads"] }\n')
  cpSync("tests/games/guestbook", join(dir, "examples/guestbook"), { recursive: true })
  const config = join(dir, "examples/guestbook/export.json"), raw = JSON.parse(readFileSync(config))
  const { readGame } = await load("tools/export/project.mjs")
  const { machine } = await load("tools/pixels/machine.mjs")
  const { replay } = await load("tools/pixels/agent.mjs")
  const { typedMessage } = await load("tools/pixels/typing.mjs")
  const { web, native } = await load("tools/pixels/build.mjs")
  const make = (options = {}) => {
    writeFileSync(config, JSON.stringify({ ...raw, ...options }))
    return readGame("guestbook")
  }
  for (const change of [{ fields: 0 }, { fields: 65 }, { bytes: 0 }, { bytes: 4097 }, { field: 1 }]) {
    assert.throws(() => make({ typing: { ...raw.typing, ...change } }), /typing/)
  }
  assert.throws(() => make({ words: 12, reader: undefined }), /typed world/)
  const screen = make({ screen: { min: [480, 300], max: [1024, 1024] }, messages: { words: 8, queue: 2 } })
  const game = make()
  await assert.rejects(native(game), /text fields.*--target web/)
  await assert.rejects(portable(game), /text fields.*--target web/)
  const world = await machine(game)
  const { openTape, worldHash } = world.codec
  assert.equal(game.history, 44)
  assert.equal(screen.history, 80)
  const sample = { field: 7, text: "Zoé火😀" }
  const valid = typedMessage(game, sample)
  assert.deepEqual(valid, words(3, 6, 7, 0, 11, 0xa9c36f5a, 0xf0ab81e7, 0x80989f))
  for (const edit of [{ field: 0 }, { text: "x".repeat(20) }, { text: "\ud800" }, { state: "end" }, { text: "a\nb" }]) {
    assert.throws(() => typedMessage(game, { ...sample, ...edit }), /typed/)
  }
  assert.throws(() => typedMessage({}, sample), /typing/)
  const mixed = await machine(screen)
  mixed.reset(1)
  const before = mixed.s.slice(), resize = words(1, 6, 600, 400, 0, 0, 0, 0)
  assert.throws(() => mixed.reset(1, 0, 1, valid), /refused/)
  mixed.reset(1)
  for (const bad of [words(3, 0), words(3, 3, 0, 0, 0), words(3, 3, 7, 4, 0), words(3, 4, 7, 3, 1, 65), words(3, 3, 7, 0, 1),
    words(3, 4, 7, 0, 0, 0), words(3, 4, 7, 0, 1, 0x2020), words(3, 4, 7, 0, 1, 0xff),
    words(3, 4, 7, 0, 1, 10), words(3, 4, 7, 0, 2, 0x80c0), words(3, 4, 7, 0, 3, 0x80a0ed), words(3, 4, 7, 0, 3, 0x989ff0),
    words(3, 8, 7, 0, 20, 0, 0, 0, 0, 0), words(...valid, ...valid)]) {
    assert.throws(() => mixed.tick(1, 0, 0, words(16, 0, ...resize, ...bad)), /refused/)
    assert.deepEqual(mixed.s, before)
  }
  mixed.tick(1, 0, 0, words(16, 0, ...resize, ...valid))
  assert.equal(line(mixed.s, 6), sample.text)
  assert.deepEqual(typedMessage(game, { field: 7, state: "focused" }), words(3, 3, 7, 3, 0))
  assert.throws(() => typedMessage(game, { field: 7, state: "focused", text: "a" }), /leave out the text/)
  mixed.tick(1, 0, 0, typedMessage(screen, { field: 8, state: "focused" }))
  assert.deepEqual([mixed.s[24], mixed.s[25], line(mixed.s, 6)], [1, 8, sample.text], "the focus changes no line")
  const interactive = await machine(game, false, true)
  interactive.reset(1)
  interactive.tick(0, 0, 0, valid)
  assert.equal(interactive.s[0], 0)
  interactive.tick(1, 0, 0, valid)
  assert.equal(line(interactive.s, 6), sample.text)
  const steps = [sample, { ...sample, state: "left" }, { field: 8, text: "Hi", state: "finished" }]
  writeFileSync(join(dir, "input"), JSON.stringify(steps.map(typed => ({ keys: "none", typed }))))
  const result = cli("playtest", "guestbook", "--inputs", "input", "--save", "run")
  assert.deepEqual(result.metrics, { edits: 1, sent: 1, left: 1 })
  assert.equal(cli("replay", "guestbook", "run").hash, result.hash)
  const bytes = readFileSync(join(dir, "run")), tape = openTape(bytes)
  assert.equal(replay(world, tape).hash, result.hash)
  assert.deepEqual(tape.at(0)[3], valid)
  assert.deepEqual([line(world.s, 6), line(world.s, 12), line(world.s, 18)], [sample.text, "", "Hi"])
  const bad = Uint32Array.from(new Uint32Array(Uint8Array.from(bytes).buffer))
  bad[bad.length - 2] = 0x8080
  bad[5] = 0
  bad[5] = worldHash(bad)
  assert.throws(() => replay(world, openTape(new Uint8Array(bad.buffer))), /refused/)
  console.log("Text, Enter, leaving, mixed messages, invalid UTF-8, waiting and headless replay passed")
  if (process.argv.includes("--browser")) {
    const require = createRequire(import.meta.url)
    const players = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
    for (const name of process.argv.includes("--webkit") ? ["chromium", "webkit"] : ["chromium"]) {
      const browser = await players[name].launch()
      try { await play(browser, name, game, screen, web, world, replay) } finally { await browser.close() }
    }
  }
}

try { await check() } finally { rmSync(dir, { recursive: true, force: true }) }

async function play(browser, name, game, screen, web, world, replay) {
  const advance = async (page, ticks = 2) => new Uint32Array(await page.evaluate(n => {
    advance(n)
    if (!failure.hidden) throw Error(failure.textContent)
    return Array.from(rendTest.snapshot())
  }, ticks))
  async function open(url) {
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 720, height: 450 } })
    await page.addInitScript(() => {
      let frame, now = 0
      window.requestAnimationFrame = fn => { frame = fn; return 1 }
      window.advance = ticks => { for (let i = 0; i < ticks; i++) frame(now += 16.67) }
    })
    await page.goto(url + "?test&seed=7")
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
    if (await page.locator("#failure").isVisible()) {
      const reason = await page.locator("#failure").textContent()
      await page.close()
      throw Error(reason)
    }
    await advance(page, 1)
    return page
  }
  // A field in the middle, in heavy letters and with a frame that the game draws.
  const path = "examples/guestbook/src/guestbook.blood", plain = readFileSync(join(dir, path), "utf8")
  const shaped = await open(pathToFileURL(await web({ ...game, edits: new Map([[path, plain.replace("bytes: 12 }", "bytes: 12, middle: true, bold: true, framed: true }")]]) })).href)
  await shaped.touchscreen.tap(120, 116)
  assert.deepEqual(await shaped.getByRole("textbox", { name: "Player name" }).evaluate(input => { const css = getComputedStyle(input); return [css.textAlign, css.fontWeight, css.outlineStyle, input.inputMode] }), ["center", "700", "none", "text"])
  await shaped.touchscreen.tap(120, 244)
  assert.deepEqual(await shaped.getByRole("textbox", { name: "Chat" }).evaluate(input => { const css = getComputedStyle(input); return [css.fontWeight, css.outlineStyle, input.inputMode] }), ["400", "solid", "search"])
  await shaped.close()
  if (name === "chromium") {
    const source = plain
    for (const [from, to, why] of [
      ['"search"', '"password"', /A password never belongs in a field. Sign in on the page before the game/],
      ['"search"', '"bad"', /Choose text/], ["id: 8", "id: 7", /positive id/], ['"Chat"', '""', /label/],
      ["bytes: 12", "bytes: 20", /typing.bytes/], ["line(146)", "line(277)", /on stage/],
    ]) {
      const edits = new Map([[path, source.replace(from, to)]])
      await assert.rejects(open(pathToFileURL(await web({ ...game, edits })).href), why)
    }
  }
  const file = pathToFileURL(await web(game)).href
  const page = await open(file)
  const field = page.getByRole("textbox", { name: "Player name" }), chat = page.getByRole("textbox", { name: "Chat" })
  const focused = node => node.evaluate(input => document.activeElement === input)
  assert.equal(await field.inputValue(), "Ada")
  assert.equal(await field.evaluate(input => getComputedStyle(input).opacity), "0")
  await page.keyboard.down("a")
  assert.equal((await advance(page))[1], 1)
  await page.touchscreen.tap(120, 116)
  assert(await focused(field))
  assert.deepEqual(await field.evaluate(input => {
    const css = getComputedStyle(input)
    return [css.opacity, css.fontSize, css.backgroundColor]
  }), ["1", "36px", "rgb(36, 56, 73)"])
  const met = await advance(page)
  assert.equal(met[1], 0, "Focus releases held game keys")
  assert.deepEqual([met[24], met[25], met[2], line(met, 6)], [1, 7, 0, "Ada"], "the game hears of the focus before the first letter")
  await page.keyboard.up("a")
  await page.keyboard.press("ControlOrMeta+a")
  // A second edit can start before the tick that accepts the first one.
  await page.keyboard.type("old")
  await page.keyboard.press("Enter")
  await page.touchscreen.tap(120, 116)
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type("ava")
  assert.equal(line(await advance(page, 1), 6), "old")
  assert.equal(await field.inputValue(), "ava")
  await page.keyboard.type(" fast")
  let state = await advance(page)
  assert.equal(state[1], 0)
  assert.equal(line(state, 6), "ava fast")
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("ControlOrMeta+c")
  await page.keyboard.press("Tab")
  assert(await focused(chat))
  assert.equal(await chat.evaluate(node => node.enterKeyHint), "search")
  await page.keyboard.press("ControlOrMeta+v")
  await page.waitForFunction(() => document.activeElement.value === "ava fast", undefined, { polling: 25, timeout: 3000 })
  await advance(page, 1) // the name's blur reaches the world before the paste
  await page.keyboard.type("er")
  state = await advance(page)
  assert.equal(line(state, 12), "ava faster")
  assert.equal(state[4], 1)
  await page.keyboard.press("Enter")
  state = await advance(page)
  assert.equal(line(state, 18), "ava faster")
  assert.equal(state[3], 1)
  assert.equal(await chat.inputValue(), "")
  assert(!await focused(chat))
  // Enter can clear the line even if the world never saw a partial word and focus is already back.
  await page.touchscreen.tap(120, 244)
  await page.keyboard.type("quick")
  await page.keyboard.press("Enter")
  const known = state[24]
  await page.touchscreen.tap(120, 244)
  state = await advance(page, 4)
  assert.equal(await chat.inputValue(), "")
  assert.deepEqual([state[12], state[25]], [0, 8], "coming back does not bring the old line back")
  assert(state[24] >= known + 2, "and the game hears of both times")
  await page.keyboard.press("Escape")
  await advance(page)
  await page.touchscreen.tap(120, 116)
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.insertText("12345678😀!")
  assert.equal(await field.inputValue(), "12345678😀")
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.insertText("123456789😀")
  assert.equal(await field.inputValue(), "123456789")
  await page.keyboard.press("Escape")
  state = await advance(page)
  assert.equal(line(state, 6), "123456789")
  assert.equal(state[4], 3)
  assert(!await page.evaluate(() => rendTest.waiting()))
  await page.keyboard.press("Space")
  await advance(page)
  assert.equal(await field.inputValue(), "Guest")
  await page.touchscreen.tap(120, 116)
  if (name === "chromium") {
    const device = await page.context().newCDPSession(page)
    await page.keyboard.press("ControlOrMeta+a")
    const before = await advance(page)
    await device.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 })
    assert.equal(await field.inputValue(), "にほ")
    state = await advance(page)
    assert.equal(state[2], before[2])
    assert.equal(line(state, 6), "Guest")
    await device.send("Input.insertText", { text: "日本" })
    assert.equal(line(await advance(page), 6), "日本")
    const tree = await device.send("Accessibility.getFullAXTree")
    assert(tree.nodes.some(n => n.role.value === "textbox" && n.name.value === "Player name" && n.value.value === "日本"))
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, "height", { value: 110, configurable: true })
      visualViewport.dispatchEvent(new Event("resize"))
    })
    const box = await field.boundingBox()
    assert(box.y + box.height <= 110 && box.y >= 0)
  }
  await page.keyboard.press("Tab")
  assert(await focused(chat))
  // In WebKit on the Mac, Option-Tab includes buttons as well as text fields.
  await page.keyboard.press(name === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab")
  assert(await focused(page.getByRole("button", { name: "Use guest name" })))
  await advance(page)
  await page.touchscreen.tap(120, 116)
  assert(await focused(field))
  state = await advance(page, 46 - (await advance(page))[0])
  assert(await focused(field))
  assert.equal(await field.inputValue(), "World")
  state = await advance(page, 62 - state[0])
  assert(!await focused(field), "Another scene must close even a field with the same id")
  await page.touchscreen.tap(120, 116)
  assert(await focused(field))
  state = await advance(page, 32)
  assert.equal(await field.count(), 0)
  assert(!await page.evaluate(() => document.activeElement instanceof HTMLInputElement))
  const download = page.waitForEvent("download")
  await page.keyboard.press("v")
  const bytes = readFileSync(await (await download).path()), tape = world.codec.openTape(bytes)
  replay(world, tape)
  assert.deepEqual(world.s, state)
  const watch = await open(pathToFileURL(await web(game, { tape: bytes })).href)
  assert.equal(await watch.locator("#fields input").count(), 0)
  assert.deepEqual(await advance(watch, tape.length), state)
  const sized = await open(pathToFileURL(await web(screen)).href)
  await sized.touchscreen.tap(60, 74)
  const person = sized.getByRole("textbox", { name: "Player name" })
  assert(await focused(person))
  await sized.keyboard.press("ControlOrMeta+a")
  await sized.keyboard.type("waiting")
  await sized.setViewportSize({ width: 600, height: 320 })
  await sized.waitForTimeout(250)
  await advance(sized)
  await sized.waitForTimeout(60)
  assert.equal((await advance(sized))[0], 0)
  assert(await focused(person))
  assert.equal(await person.inputValue(), "waiting")
  assert(Math.abs((await person.boundingBox()).x - 40) < 1)
  await sized.keyboard.press("Escape")
  await sized.keyboard.press("a")
  assert.equal(line(await advance(sized), 6), "waiting")
  await person.evaluate(node => {
    for (let i = 0; i < 65; i++) {
      node.focus()
      node.blur()
    }
  })
  assert.match(await sized.locator("#failure").textContent(), /Resume play before typing more/)
  await sized.close()
  await watch.close()
  await page.close()
  const server = await share(["guestbook"], { build: async () => ({
    project: world.project, rules: "a".repeat(24), html: readFileSync(await web(game, { playtest: true }), "utf8"),
  }), to: () => dir, key: "test" })
  try {
    await server.ready
    assert.match(await (await fetch(server.url)).text(), /Recording stops before you type/)
    const shared = await open(server.url + "/guestbook/")
    const posts = []
    shared.on("request", req => { if (req.method() === "POST") posts.push(req.postDataJSON()) })
    await shared.keyboard.press("a")
    const prefix = await advance(shared)
    await shared.touchscreen.tap(120, 116)
    await shared.keyboard.insertText("PRIVATE")
    const response = shared.waitForResponse(res => res.url().endsWith("/run"), { timeout: 5000 })
    assert.match(line(await advance(shared), 6), /PRIVATE/)
    await shared.evaluate(() => dispatchEvent(new Event("pagehide")))
    assert.equal((await response).status(), 200)
    await shared.waitForTimeout(150)
    assert.equal(posts.length, 1)
    const kept = world.codec.openTape(Buffer.from(posts[0].tape, "base64"))
    assert.equal(kept.length, prefix[0])
    for (let i = 0; i < kept.length; i++) assert.equal(kept.at(i)[3], undefined)
    replay(world, kept)
    assert.deepEqual(world.s, prefix)
    assert(await shared.locator("#mark").isHidden())
  } finally { await server.close() }
  console.log(name, "fields, keys, paste, UTF-8 cut, focus, download, replay and private playtest passed")
}
