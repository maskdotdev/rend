import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, renameSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve, join, dirname } from "node:path"
import { strict as assert } from "node:assert"
import { createHash } from "node:crypto"
import { publicFiles } from "./sources.mjs"
import { variant } from "../public/edits.mjs"
import { cartridges, compileArcade, recordings } from "../cartridges.mjs"
import { cached } from "./cache.mjs"
import { published } from "./publish-files.mjs"
process.chdir(fileURLToPath(new URL("../..", import.meta.url)))
const base = "http://127.0.0.1:" + (process.env.PORT || 4317)
const home = resolve(".rend/site/release")
const verified = join(home, "verified")
const { sourceKey, webHash, builds, checked } = JSON.parse(readFileSync(join(verified, "catalog.json")))
assert.equal(Object.keys(builds).length, 24)
const scratch = mkdtempSync(join(home, "assemble-"))
const files = {}
const digest = (content) => createHash("sha256").update(content).digest("hex")
const local = async (name, data) => {
  if (process.env.REND_SITE_VERIFIED) return cached(name === "diagnose" ? "case.json" : name)
  const response = await fetch(
    base + "/" + name,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: base, "X-Rend-Site": "1" },
          body: JSON.stringify(data),
        }
      : {},
  )
  if (!response.ok) throw Error("Cannot prepare " + name + " (" + response.status + ")")
  return Buffer.from(await response.arrayBuffer())
}
function send(name, content, hash) {
  assert(!Object.hasOwn(files, name))
  assert(/^[a-zA-Z0-9_/.-]+$/.test(name) && !name.split("/").includes(".."))
  const bytes = Buffer.from(content)
  const sha = digest(bytes)
  if (hash) assert.equal(sha, hash, name)
  if (/\.(html|js|mjs|json|css|blood|txt|svg)$/.test(name)) {
    const text = bytes.toString("utf8")
    assert(
      !/\/Users\/|PRIVATE KEY-----|(?:access|refresh|oauth)_token|^CLOUDFLARE_API_TOKEN=|\.rend\/site\//m.test(
        text,
      ),
      "A private detail was found in " + name,
    )
  }
  if (bytes.length > 25 * 1024 * 1024) throw Error("Asset too large: " + name)
  const output = resolve(scratch, name)
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, bytes)
  files[name] = { sha256: sha, bytes: bytes.length }
}
const kit = readFileSync(join(home, "Rend-Studio.zip"))
for (const name of publicFiles) {
  const file = readFileSync("site/public/" + name)
  const path = ["day.webp", "night.webp"].includes(name) ? "art/" + name : name
  send(name === "common.mjs" ? "runtime.mjs" : path, published(name, file, kit.length))
}
send("common.mjs", readFileSync("site/cloud/showcase.mjs"))
send("compare-worker.mjs", readFileSync("site/cloud/compare-worker.mjs"))
for (const name of [
  "logo.svg",
  "pixel-preview.mjs",
  "renderer.mjs",
  "game.mjs",
  "buttons.mjs",
  "sound.mjs",
  ...[...recordings().keys()].map((name) => name + ".mp3"),
  "clash.blood",
  "scene.blood",
  "art/atlas.png",
  "art/stage.vert",
  "art/stage.frag",
  "clash.wasm",
  "standalone.js",
  ...Object.keys(cartridges).map((name) => name + "-sound.mjs"),
  ...Object.keys(cartridges).flatMap((name) =>
    [".wasm", ".json", ".frag", ".webp", ".png", ".blood", "-scene.blood"].map((s) => "art/" + name + s),
  ),

  "siege-player.mjs",
  "tape.mjs",
  "loss.rfr",
  "anton.woff2",
  "manrope.woff2",
  "ibm-plex-mono.woff2",
  "machine.mjs",
  "editor.mjs",
  "riftfall.wasm",
  "riftfall.html",
  "riftfall-player.mjs",
  "riftfall-pixels.html",
  "riftfall-pixels-player.mjs",
  "riftfall.rpk",
  "riftfall.json",
  "quiver.wasm",
  "quiver.json",
  "Grand-Siege.html",
  "source.json",
  "fork.json",
  "baseline.json",
  "tools.json",
  "platforms.json",
  "Quiver.html",
  "Quiver.zip",
])
  send(name, await local(name), name === "Quiver.html" ? webHash : null)
// A kit with user edits starts without compiling the guided public builds.
// Only this publishing pass needs all four combinations of each game's code.
await Promise.all(
  Object.keys(cartridges).map(async (name) => {
    const base = join(scratch, "art", name)
    const stock = {
      rules: readFileSync(base + ".blood", "utf8"),
      scene: readFileSync(base + "-scene.blood", "utf8"),
    }
    const { layout } = JSON.parse(readFileSync(base + ".json")).project
    for (let i = 1; i < 4; i++) {
      const path = "art/" + name + "-" + i + ".wasm"
      if (process.env.REND_SITE_VERIFIED) {
        send(path, cached(path))
        continue
      }
      const { module, world } = await compileArcade(name, variant(name, stock, i))
      // The page reads every one of them with the description of the first.
      assert.equal(JSON.parse(world).layout, layout, "A preset changed the World of " + name)
      send(path, module)
    }
  }),
)
assert(builds[files["source.json"].sha256], "The source has changed. Run variants.mjs again.")
const stock = JSON.parse(readFileSync(join(scratch, "platforms.json")))
assert.equal(stock.builds.find((b) => b.target === "macos").sha256, files["Quiver.zip"].sha256)
const diagnosis = JSON.parse(await local("diagnose", {}))
assert(diagnosis.retry.assertion_passed && diagnosis.retry.repeats === 100)
send("case.json", JSON.stringify(diagnosis))
send("builds.json", JSON.stringify({ webHash, builds, checked }))
for (const [id, item] of Object.entries(builds)) {
  const folder = resolve(verified, sourceKey, id)
  const path = "builds/" + id + "/"
  send(path + "game.wasm", readFileSync(join(folder, "game.wasm")), item.preview)
  send(path + "web.bin", readFileSync(join(folder, "quiver/v2/web/index.html")), item.offline.sha256)
  send(path + "mac.zip", readFileSync(join(folder, "quiver/v2/macos-arm64/Quiver.zip")), item.mac.sha256)
  send(path + "trial.json", readFileSync(join(folder, "trial.json")), item.trial)
}
send("Rend-Studio.zip", kit)
if (process.env.REND_COMMIT) {
  assert(/^[0-9a-f]{40}$/.test(process.env.REND_COMMIT))
  send("release.json", JSON.stringify({ commit: process.env.REND_COMMIT }))
}
send("robots.txt", "User-agent: *\nAllow: /\nSitemap: https://rend.unyth.com/sitemap.xml\n")
send(
  "sitemap.xml",
  '<?xml version="1.0" encoding="utf-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://rend.unyth.com/</loc></url></urlset>\n',
)
send("_headers", readFileSync("site/cloud/headers.txt"))
send("_redirects", "/ /index.html 200\n/night.webp /art/night.webp 301\n/day.webp /art/day.webp 301\n")
assert(!Object.hasOwn(files, "field.rpk") && !Object.hasOwn(files, "server.mjs"))
const dest = join(home, "public")
if (existsSync(dest)) renameSync(dest, mkdtempSync(join(home, "previous-")) + "/public")
renameSync(scratch, dest)
writeFileSync(join(home, "assets.json"), JSON.stringify(files, null, 2))
console.log(
  Object.keys(files).length + " files in the release allowlist,",
  Object.values(files).reduce((n, f) => n + f.bytes, 0),
  "bytes",
)
