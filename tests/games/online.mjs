// node tests/games/online.mjs [--browser] [--cost]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, extname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { root } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/online-")), home = join(dir, "examples/walk")
const cost = process.argv.includes("--cost"), browser = process.argv.includes("--browser") || cost
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }))
const build = version => cli("export", "walk", "--targets", "online,web", "--version", String(version), "--json").exports
const check = (...args) => cli("export", "check", "walk", ...args, "--json")
const opening = html => [...html.split("<script")[0].matchAll(/<link rel="preload" href="([^"]+)" as="fetch">/g)].map(([, path]) => path)
const hash = data => createHash("sha256").update(data).digest("hex")

try {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib",
    "tools/shade", "platform/course", "tools/preview", "tools/art/prepare.mjs", "platform/web", "platform/updates"]) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine"] }\n')
  cpSync("tests/games/walk", home, { recursive: true })
  const config = join(home, "export.json"), project = JSON.parse(readFileSync(config))
  const rules = join(home, "src/walk.blood"), atlas = join(home, "atlas.png")
  cpSync("examples/foxfire/assets/jump.mp3", join(home, "jump.mp3"))
  cpSync("examples/foxfire/assets/atlas.png", atlas)
  writeFileSync(join(home, "sound.mjs"), "export const cues = { 1: { sound: 'jump' } }")
  writeFileSync(join(home, "adapter.mjs"), "export function connect() { window.connected = true }")
  project.presentation = { atlas: "atlas.png" }
  project.messages = { queue: 1, words: 1, adapter: "adapter.mjs" }
  project.sounds = { table: "sound.mjs", recordings: { jump: "jump.mp3" } }
  project.downloadLimit = 4000000
  if (browser) {
    project.music = { tracks: [{ file: "jump.mp3" }] }
    writeFileSync(rules, readFileSync(rules, "utf8").replace("    fn agent", "    fn music(w: Self) -> u32 { 1 }\n    fn agent"))
    cpSync("examples/driftline/assets/atlas.png", join(home, "extra.png"))
    project.pictures.files.push("extra.png")
  }
  for (const name of ["emberfall", "sunskip"]) {
    const manifest = join("examples", name, "export.json")
    cpSync(manifest, join(dir, manifest))
    assert.throws(() => cli("export", name, "--target", "online", "--json"), /typed world/)
  }
  cpSync("tests/games/relay", join(dir, "examples/relay"), { recursive: true })
  const [bare] = cli("export", "relay", "--target", "online", "--json").exports
  assert.deepEqual(bare.site.map(file => extname(file.name)), [".html", ".bin"])
  cli("export", "check", "relay", "--json")
  writeFileSync(config, JSON.stringify(project))
  const first = build(1), [site] = first
  const { artifact, site: files } = site
  assert.deepEqual(readdirSync(artifact).sort(), ["files", "index.html"])
  assert.equal(files.length, 4 + project.pictures.files.length + Number(browser))
  for (const { name, bytes, sha256 } of files) {
    const data = readFileSync(join(artifact, name))
    assert.equal(data.length, bytes)
    assert.equal(hash(data), sha256)
    if (name !== "index.html") assert.equal(name, "files/" + sha256.slice(0, 24) + extname(name))
  }
  const html = readFileSync(join(artifact, "index.html"), "utf8")
  assert.equal(opening(html).length, 2) // the code and the art. The recorded sounds come after the first picture
  assert.deepEqual(Object.values(site.opening).slice(1), opening(html).map(path => files.find(({ name }) => name === path).bytes))
  assert.doesNotMatch(html, /id="(picture|music)\d+"/)
  // It waits for the first key. A game that does not has a longer first visit, and the export says so.
  assert.deepEqual(site.firstPictures, { count: 0, bytes: 0 })
  const load = file => import(pathToFileURL(join(dir, "tools", file))), { exportPage } = await load("pixels/build.mjs"), { readGame } = await load("export/project.mjs")
  const early = { ...readGame("walk"), edits: new Map([["examples/walk/src/walk.blood", readFileSync(rules, "utf8").replace("rooms: u32 = 0", "rooms: u32 = 1")]]) }
  assert.deepEqual(exportPage(early, "online", 1, join(dir, "early")).firstPictures, { count: 2, bytes: ["one.png", "two.webp"].reduce((sum, name) => sum + readFileSync(join(home, name)).length, 0) })
  const all = check()
  assert.deepEqual(all.results.map(r => r.target), ["online", "web"])
  rmSync(join(dir, ".rend/pixels/walk"), { recursive: true })
  assert.deepEqual(build(1), first)
  const part = join(artifact, opening(html)[1]), original = readFileSync(part)
  rmSync(part)
  assert.throws(check, /is missing/)
  writeFileSync(part, Buffer.alloc(original.length))
  assert.throws(check, /wrong hash/)
  assert.throws(() => build(1), /wrong hash|overwrite/)
  writeFileSync(part, original)
  const extra = join(artifact, "files", hash(original).slice(0, 24) + ".png")
  cpSync(part, extra)
  assert.throws(check, /disagree/)
  rmSync(extra)
  // The limit is for what opens the game. The offline page holds everything and would not fit.
  const offline = dirname(first[1].artifact), aside = join(dir, "aside")
  renameSync(offline, aside)
  writeFileSync(config, JSON.stringify({ ...project, downloadLimit: site.initialBytes }))
  assert.throws(check, /must stay under/)
  writeFileSync(config, JSON.stringify({ ...project, downloadLimit: site.initialBytes + 1 }))
  assert.equal(check().play.hash, all.play.hash)
  writeFileSync(config, JSON.stringify(project))
  renameSync(aside, offline)
  const receipt = readFileSync(site.receipt), wrong = JSON.parse(receipt)
  wrong.site[0].bytes++
  writeFileSync(site.receipt, JSON.stringify(wrong))
  assert.throws(check, /differs from the receipt/)
  writeFileSync(site.receipt, receipt)

  // What a visit after an update has to fetch again.
  const changed = (a, b) => b.site.map(file => file.name).filter(name => name === "index.html" || !a.site.some(old => old.name === name))
  const nameOf = (release, i) => opening(readFileSync(join(release.artifact, "index.html"), "utf8"))[i]
  const originalRules = readFileSync(rules, "utf8")
  writeFileSync(rules, originalRules.replace("w.rooms += 1", "w.rooms += 2").replace("0x102030ff", "0x302010ff"))
  const second = build(2)
  assert.deepEqual(changed(site, second[0]), ["index.html", nameOf(second[0], 0)])
  assert.notEqual(check("--version", "2").play.hash, all.play.hash)
  cpSync(join(home, "one.png"), atlas)
  const [third] = build(3)
  assert.deepEqual(changed(second[0], third), ["index.html", nameOf(third, 1)])
  writeFileSync(rules, originalRules)
  console.log("Rebuilt the same site, matched the offline replay, isolated edits and refused broken downloads")
  if (browser) {
    const engines = await loadPlaywright()
    if (cost) await play(engines.chromium, first, second)
    else for (const engine of [engines.chromium, engines.webkit]) await play(engine, first, second)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }

async function play(engine, first, second) {
  const path = "/play/here/", folder = join(dir, engine.name()), requests = []
  const publish = ([site, web]) => {
    cpSync(join(site.artifact, "files"), join(folder, "files"), { recursive: true })
    cpSync(join(site.artifact, "index.html"), join(folder, "index.html"))
    if (cost) cpSync(web.artifact, join(folder, "offline.html"))
  }
  publish(first)
  const server = createServer((req, res) => {
    const name = new URL(req.url, "http://localhost").pathname.slice(path.length) || "index.html"
    const file = join(folder, name)
    requests.push(name)
    if (!req.url.startsWith(path) || !existsSync(file)) return res.writeHead(404).end()
    const page = name.endsWith(".html")
    res.writeHead(200, { "Content-Type": page ? "text/html" : "application/octet-stream",
      "Cache-Control": page ? "no-cache" : "public, max-age=31536000, immutable" }).end(readFileSync(file))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const url = "http://127.0.0.1:" + server.address().port + path
  const client = await engine.launch()
  try {
    const page = await client.newPage({ viewport: { width: 128, height: 64 } })
    const outside = []
    page.on("request", req => { if (/^https?:/.test(req.url()) && !req.url().startsWith(url)) outside.push(req.url()) })
    async function visit(name = "") {
      requests.length = 0
      await page.goto(url + name + "?test&seed=3")
      await page.waitForFunction(() => window.rendTest || !failure.hidden)
      assert.equal(await page.locator("#failure").textContent(), "")
      assert(await page.evaluate(() => connected))
      return page.evaluate(() => rendTest.pixels()[0])
    }
    if (cost) {
      const session = await page.context().newCDPSession(page)
      await session.send("Network.enable")
      await session.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: 1250000, uploadThroughput: 1250000 })
      await page.addInitScript(() => Object.defineProperty(window, "rendTest", {
        set(value) { window.first = performance.now(); Object.defineProperty(window, "rendTest", { value }) }, configurable: true,
      }))
      for (const version of [first, second]) {
        publish(version)
        for (const name of ["offline.html", ""]) {
          await visit(name)
          const bytes = requests.reduce((n, path) => n + readFileSync(join(folder, path)).length, 0)
          console.log(name || "site", version[0].version, bytes, Math.round(await page.evaluate(() => first)), "ms", requests.map(extname))
        }
      }
      return
    }
    const tap = () => page.evaluate(() => {
      for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code: "Space" }))
    })
    const startup = opening(readFileSync(join(folder, "index.html"), "utf8"))
    const sound = first[0].site.find(({ name }) => name.endsWith(".bin") && !startup.includes(name))
    const [samples, pixel] = await Promise.all([page.waitForResponse(url + sound.name), visit()])
    assert.equal(pixel, 16)
    assert(samples.ok())
    assert.deepEqual(requests.slice(0, 3).sort(), [...opening(await page.content()), "index.html"].sort())
    const heard = sound.name
    assert.equal(requests[3], heard)
    publish(second)
    // Audio and pictures arrive independently. Both must succeed before the next visit.
    const [track] = await Promise.all([page.waitForResponse(url + "files/*.mp3"), tap(),
      page.waitForFunction(() => rendTest.snapshot()[2] === 2)])
    assert(track.ok())
    assert(requests.some(name => name.endsWith(".mp3")))
    assert.equal(requests.filter(name => /\.(png|webp)$/.test(name)).length, 2)
    const saved = page.waitForEvent("download")
    await page.keyboard.press("KeyV")
    await (await saved).saveAs(join(dir, "tape"))
    assert.equal(cli("replay", "walk", "tape").metrics.arrivals, 2)
    assert.equal(await visit(), 48)
    const [code] = opening(await page.content())
    // This WebKit keeps nothing on a disk, and between two pages only what a page asked for in its head.
    assert.deepEqual(requests.filter(name => engine.name() !== "webkit" || name !== heard).sort(), [code, "index.html"])
    // The second game goes straight to room two. Break the new picture, then let its retry through.
    const picture = join(folder, "files", hash(readFileSync(join(home, "three.png"))).slice(0, 24) + ".png")
    rmSync(picture)
    const warning = page.waitForEvent("console", message => /picture/i.test(message.text()) && message.type() === "warning")
    await tap()
    await warning
    cpSync(join(home, "three.png"), picture)
    await page.waitForFunction(() => rendTest.snapshot()[2] === 2)
    assert.equal(await page.evaluate(() => rendTest.snapshot()[1]), 2)
    assert.deepEqual(outside, [])
    const savedCode = readFileSync(join(folder, code))
    writeFileSync(join(folder, code), "short")
    const bad = await client.newPage()
    await bad.goto(url + "?test")
    await bad.waitForSelector("#failure")
    assert.match(await bad.locator("#failure").textContent(), /did not arrive.*try again/)
    writeFileSync(join(folder, code), savedCode)
    await bad.reload()
    await bad.waitForFunction(() => window.rendTest || !failure.hidden)
    assert.equal(await bad.locator("#failure").textContent(), "")
    console.log(engine.name(), "played both versions under a subpath, replayed the download and saw the retry message")
  } finally {
    await client.close()
    server.close()
  }
}
