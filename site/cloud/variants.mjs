// Build on the developer's machine, with the loopback server running.
// Each released combination has its own game, checked exports and launch evidence.
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { strict as assert } from "node:assert"

process.chdir(fileURLToPath(new URL("../..", import.meta.url)))
const base = "http://127.0.0.1:" + (process.env.PORT || 4317)
const vault = resolve(".rend/site/release/verified")
const digest = (content) => createHash("sha256").update(content).digest("hex")
const save = (path, data) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data instanceof Uint8Array ? data : JSON.stringify(data))
}
const fetchBuild = async (path, files) => {
  const res = await fetch(
    base + path,
    files
      ? {
          method: "POST",
          headers: { Origin: base, "Content-Type": "application/json", "X-Rend-Site": "1" },
          body: JSON.stringify(files),
        }
      : {},
  )
  if (!res.ok) throw Error(path + " failed. " + (await res.text()).slice(0, 320))
  return res
}
const stock = await (await fetchBuild("/source.json")).json()
const expected = await (await fetchBuild("/platforms.json")).json()
const webHash = expected.builds.find((b) => b.target === "web").sha256
const original = Buffer.from(await (await fetchBuild("/Quiver.html")).arrayBuffer())
assert.equal(digest(original), webHash)
const sourceKey = digest(
  Buffer.concat([
    original,
    Buffer.from(JSON.stringify(stock)),
    readFileSync("site/compile.mjs"),
    readFileSync("site/delivery.mjs"),
    readFileSync("site/server.mjs"),
  ]),
)
const cache = resolve(vault, sourceKey)
const main = "src/quiver.blood",
  view = "src/view.blood"
const builds = {}
function change(source, key, value) {
  const pattern = new RegExp("(const " + key + ": (?:u32|i32) = )([0-9a-fx]+)")
  if (!pattern.test(source)) throw Error("Quiver changed. Check " + key)
  return source.replace(pattern, (_, head) => head + value)
}
const blue = {
  NIGHT: "0x061837",
  DUSK: "0x1750a1",
  GLOW: "0x7fffe9",
  FAR: "0x204488",
  NEAR: "0x11264f",
  CLOAK: "0xe23d50",
}
for (const [radius, center] of [
  [13, 4],
  [22, 8],
  [22, 4],
])
  for (const sky of [false, true])
    for (const aim of [6, 2])
      for (const fix of [false, true]) {
        const files = { ...stock }
        for (const [k, v] of Object.entries({ RING: radius, CENTER: center, AIM: aim }))
          files[main] = change(files[main], k, v)
        if (sky) for (const [k, v] of Object.entries(blue)) files[view] = change(files[view], k, v)
        if (fix)
          files[main] = files[main].replace("if policy == LEAD {", "if policy == LEAD || policy == SNAP {")
        const id = digest(JSON.stringify(files))
        assert(!builds[id])
        const folder = resolve(cache, id)
        const entry = resolve(folder, "ready.json")
        if (existsSync(entry)) {
          builds[id] = JSON.parse(readFileSync(entry))
          continue
        }
        console.log(
          "Checking",
          Object.keys(builds).length + 1,
          "of 24",
          id.slice(0, 12),
          radius,
          center,
          sky,
          aim,
          fix,
        )
        const preview = Buffer.from(await (await fetchBuild("/compile", files)).arrayBuffer())
        assert.equal(preview.subarray(1, 4).toString(), "asm")
        save(resolve(folder, "game.wasm"), preview)
        const item = { preview: digest(preview) }
        for (const [endpoint, name, target] of [
          ["/offline", "index.html", "web"],
          ["/mac", "Quiver.zip", "macos-arm64"],
        ]) {
          const res = await fetchBuild(endpoint, files)
          const bytes = Buffer.from(await res.arrayBuffer())
          const receipt = JSON.parse(decodeURIComponent(res.headers.get("X-Rend-Receipt")))
          assert.equal(res.headers.get("X-Rend-Source"), id)
          assert.equal(digest(bytes), receipt.sha256)
          const dir = resolve(folder, "quiver/v2", target)
          save(resolve(dir, name), bytes)
          save(resolve(dir, "receipt.json"), { ...receipt, sourceHash: id })
          item[endpoint.slice(1)] = receipt
        }
        const verification = JSON.parse(
          execFileSync(
            "./rend",
            ["export", "check", "quiver", "--version", "2", "--out", folder, "--runs", "100", "--json"],
            { encoding: "utf8", timeout: 120000 },
          ),
        )
        assert.equal(verification.results.length, 2)
        assert.equal(verification.play.runs, 100)
        assert(verification.results.every((row) => [item.mac.sha256, item.offline.sha256].includes(row.sha256)))
        save(resolve(folder, "verification.json"), verification)
        const log = await (await fetchBuild("/trial", files)).json()
        assert.deepEqual(
          log.map((step) => step.sha256),
          [webHash, item.offline.sha256, webHash],
        )
        assert.equal(log[0].frameHash, log[2].frameHash)
        for (const row of log)
          assert.equal(digest(Buffer.from(row.image.split(",")[1], "base64")), row.frameHash)
        save(resolve(folder, "trial.json"), log)
        item.trial = digest(JSON.stringify(log))
        builds[id] = item
        save(entry, item)
      }
assert.equal(Object.keys(builds).length, 24)
save(resolve(vault, "catalog.json"), { sourceKey, webHash, builds, checked: new Date().toISOString() })
console.log("All 24 combinations verified on web and Mac. 72 launch receipts.", cache)
