import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import worker, { permitted, publish, responseHeaders, validFiles } from "./worker.mjs"

const claims = {
  repository: "maskdotdev/rend",
  repository_id: "1510917411",
  repository_owner_id: "169849706",
  ref: "refs/heads/main",
  workflow_ref: "maskdotdev/rend/.github/workflows/site.yml@refs/heads/main",
  event_name: "push",
  sha: "2".repeat(40),
  workflow_sha: "2".repeat(40),
  run_id: "50",
  run_attempt: "1",
}
const headers = readFileSync(new URL("./headers.txt", import.meta.url), "utf8")
const files = Object.fromEntries(
  ["index.html", "site.mjs", "Rend-Studio.zip", "riftfall.html", "Grand-Siege.html", "engine.wasm"].map(
    (n, i) => [n, { bytes: 11, sha256: String(i).repeat(64) }],
  ),
)
const url = "https://rend.unyth.com/_publish"
function post(body = { files, headers }) {
  const value = JSON.stringify(body)
  return new Request(url, {
    method: "POST",
    headers: { "Content-Length": Buffer.byteLength(value) },
    body: value,
  })
}
test("identity must be a release of this repo on main", async () => {
  assert(permitted(claims))
  for (const [key, value] of Object.entries({
    repository_id: "7",
    repository_owner_id: "8",
    ref: "refs/heads/pr",
    event_name: "pull_request_target",
    workflow_ref: "other.yml",
    workflow_sha: "3".repeat(40),
  }))
    assert.equal(permitted({ ...claims, [key]: value }), false, key)
  const blocked = await worker.fetch(post(), {}, {})
  assert.equal(blocked.status, 403)
})
test("paths, file types and security headers follow the release", () => {
  assert(validFiles(files))
  for (const name of ["../x", "a/../b", "/c", ".env", "_headers", "/", "x?y", "x%20y"])
    assert(!validFiles({ ...files, [name]: files["site.mjs"] }))
  assert(!validFiles({ ...files, "index.html": { bytes: 0, sha256: "0".repeat(64) } }))
  const get = (name) => responseHeaders({ files, headers, commit: claims.sha }, name)
  assert.match(get("index.html").get("Content-Security-Policy"), /wasm-unsafe-eval/)
  assert.equal(get("site.mjs").get("Content-Disposition"), null)
  assert.match(get("Grand-Siege.html").get("Content-Disposition"), /attachment/)
  assert.equal(get("engine.wasm").get("Content-Type"), "application/wasm")
})
test("missing objects and older or concurrent uploads cannot replace a working release", async () => {
  let current = null,
    complete = false,
    changed = false
  const bucket = {
    async get() {
      return current ? { etag: "e", json: async () => current } : null
    },
    async head() {
      return complete ? { size: 11 } : null
    },
    async put(key, body, options) {
      if (key === "live.json") {
        if (changed) return null
        assert.deepEqual(options.onlyIf, current ? { etagMatches: "e" } : { etagDoesNotMatch: "*" })
        current = JSON.parse(body)
      }
      return { key }
    },
  }
  assert.equal((await publish(post(), bucket, claims)).status, 409)
  assert.equal(current, null)
  complete = true
  assert.equal((await publish(post(), bucket, claims)).status, 200)
  assert.equal(current.commit, claims.sha)
  assert.equal((await publish(post(), bucket, { ...claims, run_id: "51" })).status, 200)
  assert.equal((await publish(post(), bucket, claims)).status, 409)
  changed = true
  assert.equal((await publish(post(), bucket, { ...claims, run_id: "52" })).status, 409)
  assert.equal(current.run, "51")
})
