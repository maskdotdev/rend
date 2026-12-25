// Check the published bytes over HTTP, independent of the local build receipts.
import { strict as assert } from "node:assert"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { verifyFiles } from "./verify.mjs"
const origin = new URL(process.env.REND_SITE_URL || "http://127.0.0.1:8789")
assert(["127.0.0.1", "rend.unyth.com"].includes(origin.hostname))
if (origin.hostname === "rend.unyth.com") assert.equal(origin.protocol, "https:")
const assets = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../.rend/site/release/assets.json", import.meta.url))),
)
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const paths = Object.keys(assets).filter((name) => !name.startsWith("_"))
let checked = 0
let received = 0
async function verify(name) {
  const res = await fetch(new URL("/" + name, origin), {
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  })
  const expected = assets[name || "index.html"]
  if (res.status !== 200) {
    await res.body?.cancel()
    throw Error("HTTP " + res.status)
  }
  const bytes = Buffer.from(await res.arrayBuffer())
  assert.equal(
    hash(bytes),
    expected.sha256,
    "Different file contents. Expected " + expected.bytes + " bytes, received " + bytes.length,
  )
  if (name.endsWith(".mjs")) assert.match(res.headers.get("content-type") || "", /javascript/)
  if (/\.(?:frag|vert|blood)$/.test(name)) assert.match(res.headers.get("content-type") || "", /text\/plain/)
  if (name.endsWith(".mp3")) assert.match(res.headers.get("content-type") || "", /audio\/mpeg/)
  if (name.endsWith(".wasm")) assert.match(res.headers.get("content-type") || "", /^application\/wasm/)
  if (["Grand-Siege.html", "Quiver.zip", "Quiver.html", "Rend-Studio.zip"].includes(name))
    assert.match(res.headers.get("content-disposition") || "", /attachment/)
  if (!name || name === "field.html") {
    assert.match(res.headers.get("content-security-policy") || "", /frame-ancestors 'self'/)
    assert.equal(res.headers.get("x-content-type-options"), "nosniff")
  }
  checked++
  received += bytes.length
}
const retries = origin.hostname === "rend.unyth.com" ? [500, 1500, 3000, 6000] : []
await verifyFiles(["", ...paths], verify, retries)
console.log(origin.origin, checked, "matched assets and root,", received, "bytes")
for (const n of [
  "compile",
  "compile-game",
  "mac",
  "trial",
  "offline",
  "field.rpk",
  "server.mjs",
  "field-source.png",
]) {
  const response = await fetch(new URL("/" + n, origin))
  assert.equal(response.status, 404, n)
  await response.body?.cancel()
}
console.log("Private endpoints, source art and loose Siege assets were not served.")
