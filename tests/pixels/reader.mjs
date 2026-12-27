// node tests/pixels/reader.mjs. Use the browser's accessibility tree, including its reading order and focus.
// A click on an AX node models assistive activation. Only a person on a phone can test actual gestures and speech.
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, relative } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { replay } from "../../tools/pixels/agent.mjs"
import { wasm, web } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { gameProject } from "../../tools/pixels/project.mjs"
import { forget, tidy, unique } from "./moth.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), require = createRequire(import.meta.url)
process.chdir(root)
const { chromium } = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
mkdirSync(".rend/qa", { recursive: true })
const home = mkdtempSync(join(root, ".rend/qa/menu-")), name = unique("menu")
forget(home, join(root, ".rend/pixels", name))
cpSync("tests/pixels/menu", home, { recursive: true })
for (const part of ["package.blood", "src/menu.blood"]) {
  const file = join(home, part)
  writeFileSync(file, readFileSync(file, "utf8").replace("menu", name))
}
const config = join(home, "export.json"), settings = JSON.parse(readFileSync(config))
const project = { name, home: relative(root, home), renderer: settings.renderer, ...gameProject(settings, config, home) }
const browser = await chromium.launch()

async function open(file, seed = 5, preview = false) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, hasTouch: true })
  await page.addInitScript(() => {
    let frame, now = 0
    window.requestAnimationFrame = callback => { frame = callback; return 1 }
    window.advance = (count = 1) => {
      while (count--) frame(now += 1000 / 60)
      if (!document.getElementById("failure").hidden) throw Error(document.getElementById("failure").textContent)
      return Array.from(rendTest.snapshot())
    }
  })
  const session = await page.context().newCDPSession(page)
  await session.send("Accessibility.enable")
  if (preview) {
    await page.route("http://menu.test/**", route => route.request().url().includes("pixel-preview.mjs")
      ? route.fulfill({ contentType: "text/javascript", body: "export function connect(host) { window.host = host }" })
      : route.fulfill({ path: file, contentType: "text/html" }))
  }
  await page.goto(preview ? "http://menu.test/?seed=5&test&paused=1" : pathToFileURL(file).href + "?test&seed=" + seed)
  await page.waitForFunction(() => window.rendTest || !document.getElementById("failure").hidden, null, { polling: 30 })
  const tree = async () => {
    const { nodes } = await session.send("Accessibility.getFullAXTree")
    const byId = new Map(nodes.map(node => [node.nodeId, node])), order = []
    function visit({ role, name, properties, ignored, childIds, backendDOMNodeId }, region) {
      if (!ignored) {
        const state = Object.fromEntries(properties.map(({ name, value }) => [name, value.value]))
        region = state.live ?? region
        order.push({ role: role.value, name: name.value, id: backendDOMNodeId, region, ...state })
      }
      for (const id of childIds ?? []) visit(byId.get(id), region)
    }
    visit(nodes[0])
    return order
  }
  const find = async name => (await tree()).find(node => node.name === name)
  const get = async id => (await session.send("DOM.resolveNode", { backendNodeId: id })).object.objectId
  const click = objectId => session.send("Runtime.callFunctionOn", { objectId, functionDeclaration: "function() { this.click() }" })
  const advance = count => page.evaluate(count => advance(count), count)
  const key = code => page.keyboard.press(code)
  return { page, tree, find, get, click, advance, key, session }
}

async function play(file, action) {
  const { page, find, tree, get, click, advance, key, session } = await open(file)
  await advance()
  const go = await find("Go"), handle = go && await get(go.id)
  if (action === "plain") assert.equal(go, undefined)
  if (action === "Space") {
    const nodes = await tree()
    assert.deepEqual(nodes.filter(n => ["heading", "button", "tab", "option"].includes(n.role) || n.name === "第1夜" && n.role === "StaticText")
      .map(n => [n.role, n.name]), [["heading", "Café"], ["StaticText", "第1夜"], ["button", "Go"], ["button", "Sound"],
        ["tab", "Near"], ["tab", "Far"], ["option", "Lake"], ["option", "Hill"], ["button", "Snow"]])
    assert.equal((await find("Sound")).pressed, "true")
    assert.equal((await find("Snow")).disabled, true)
    assert.equal((await find("Lake")).selected, true)
    assert.equal((await find("Near")).selected, true)
    assert.equal((await find("Far")).selected, false)
    const { model } = await session.send("DOM.getBoxModel", { backendNodeId: go.id })
    assert.deepEqual(model.border, [60, 120, 300, 120, 300, 180, 60, 180])
    const cover = await page.addStyleTag({ content: "#app::after { content: ''; position: fixed; inset: 0; z-index: 3 }" })
    await click(handle)
    assert.equal((await advance())[1], 0, "an overlay blocks the tap")
    await cover.evaluate(node => node.remove())
  }
  if (action === "tap" || action === "plain") await page.touchscreen.tap(180, 150)
  else if (action === "mouse") await page.mouse.click(180, 150)
  else if (action === "reader") await click(handle)
  else {
    await key("Tab")
    assert.ok((await tree()).some(n => n.role === "Canvas" && n.focused))
    await key("Tab")
    assert.ok((await find("Go")).focused)
    await key(action)
  }
  const first = await advance()
  assert.deepEqual(first, [5, 1, 3, 60, 50, 1, 0], action)
  const download = page.waitForEvent("download")
  await key("KeyV")
  const tape = readFileSync(await (await download).path())
  if (action === "Space") {
    const again = await find("Again")
    assert.equal(again.id, go.id)
    assert.ok(again.focused)
    assert.equal((await find("Sound")).pressed, "false")
    assert.equal((await find("Allons-y")).region, "polite")
    await advance()
    await click(handle)
    assert.equal((await advance())[5], 1, "a disabled control now covers the old one")
    await key("Tab")
    await key("Tab")
    await key("ArrowRight")
    assert.ok((await find("Far")).focused)
    await key("Tab")
    await key("ArrowDown")
    assert.ok((await find("Hill")).focused)
    assert.equal((await advance())[2], 0, "arrow keys belong to the list")
    await key("Escape")
    await key("ArrowRight")
    assert.equal((await advance())[2], 16, "the canvas gets its arrow binding")
    await click(await get((await find("Sound")).id))
    assert.equal((await advance())[2], 8, "the game routed this touch itself")
    assert.ok((await find("Return")).focused)
    assert.equal((await find("Careful")).region, "assertive")
    assert.equal(await find("Again"), undefined)
    await click(handle)
    assert.equal((await advance())[5], 1, "a detached control has no action")
  }
  await page.close()
  return tape
}

// A repeated press needs one release tick first. In that tick another control covers the button.
async function covered(file) {
  const { page, advance, key } = await open(file, 6)
  await advance()
  await key("Tab")
  await key("Tab")
  await key("Enter")
  assert.equal((await advance())[5], 1)
  await key("Enter")
  assert.equal((await advance(2))[5], 1, "a delayed tap reached a covered control")
  await page.close()
}

async function quiet(options) {
  const { page, advance, tree, find, click, get } = await open(await web(project, options), 5, options.preview)
  if (options.preview) {
    await page.waitForFunction(() => window.host, null, { polling: 30 })
    await page.evaluate(() => host.control({ op: "step", count: 1, input: [4, 0, 0] }))
  } else {
    await advance()
    if (options.tape) assert.ok((await tree()).some(n => n.name.startsWith("Replay.") && n.region === "polite"))
    await advance(2)
    if (options.tape) assert.ok((await tree()).some(n => n.name.startsWith("Paused") && n.region === "polite"))
  }
  assert.ok((await page.evaluate(() => rendTest.snapshot()[1])) > 0)
  assert.ok(!(await tree()).some(n => n.name === "Allons-y" || n.name === "Careful"))
  if (options.demo) {
    await click(await get((await find("Go")).id))
    assert.equal((await advance())[5], 1, "an explicit activation takes over just like a tap")
    assert.equal((await find("Allons-y")).region, "polite")
  }
  await page.close()
}

async function measure(file, seed) {
  const { page, advance, key, tree } = await open(file, seed)
  await key("Space")
  await advance(31)
  assert.equal((await tree()).filter(node => node.role === "button").length, 100)
  const [ms, changes] = await page.evaluate(() => {
    const start = performance.now()
    advance(300)
    const elapsed = (performance.now() - start) / 300
    const observer = new MutationObserver(() => {})
    observer.observe(document.getElementById("reader"), { attributes: true, childList: true, subtree: true, characterData: true })
    advance(1)
    return [elapsed, observer.takeRecords().length]
  })
  assert.equal(changes, seed === 10 ? 0 : 300)
  console.log("100 controls,", changes ? "all names, positions and states changed" : "unchanged", ms.toFixed(3), "ms/tick including game and draw")
  await page.close()
}

try {
  const file = await web(project)
  const tape = await play(file, "reader")
  for (const action of ["Space", "Enter", "tap", "mouse"]) assert.deepEqual(await play(file, action), tape)
  const plain = { ...project, reader: undefined }
  const module = new WebAssembly.Module(readFileSync(await wasm(plain)))
  assert.ok(!WebAssembly.Module.exports(module).some(entry => entry.name === "rend_read"))
  assert.deepEqual(await play(await web(plain), "plain"), tape)
  const world = await machine(project)
  assert.equal(replay(world, world.codec.openTape(tape)).inputs, 1)
  assert.deepEqual(Array.from(world.s), [5, 1, 3, 60, 50, 1, 0])
  await covered(file)
  for (const options of [{ tape }, { demo: true }, { preview: true }]) await quiet(options)
  for (const [seed, message] of [[12, /Increase reader.entries/], [13, /Increase reader.bytes/]]) {
    const { page } = await open(file, seed)
    assert.match(await page.locator("#failure").innerText(), message)
    await page.close()
  }
  for (const seed of [10, 11]) await measure(file, seed)
  console.log("Reader passed in Chromium and the recording replayed headlessly")
} finally {
  await browser.close()
  tidy()
}
