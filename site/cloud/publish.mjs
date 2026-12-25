// Run after the browser checks in .github/workflows/site.yml. Every upload is
// content-addressed. The last request is the only one that can change the site.
import { strict as assert } from "node:assert"
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

process.chdir(fileURLToPath(new URL("../..", import.meta.url)))
const origin = "https://rend.unyth.com"
const endpoint = origin + "/_publish"
const home = ".rend/site/release"
const env = process.env
assert.equal(env.GITHUB_REPOSITORY, "maskdotdev/rend")
assert.equal(env.GITHUB_REF, "refs/heads/main")
const release = async () => {
  const r = await fetch(origin + "/release.json", { cache: "no-store", redirect: "error" })
  assert(r.ok, "Check the Rend Worker deployment")
  return r.json()
}
const previous = await release()
const files = JSON.parse(readFileSync(home + "/assets.json"))
const headers = readFileSync(home + "/public/_headers", "utf8")
delete files._headers
delete files._redirects
const auth = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL)
auth.searchParams.set("audience", endpoint)
const response = await fetch(auth, {
  headers: { Authorization: "Bearer " + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
  redirect: "error",
})
assert(response.ok, "GitHub did not issue a deployment identity")
const { value } = await response.json()
assert(value, "Missing OIDC token")
async function send(method, suffix, body) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await fetch(endpoint + suffix, {
      method,
      body,
      headers: { Authorization: "Bearer " + value },
      redirect: "error",
      signal: AbortSignal.timeout(90000),
    }).catch((e) => {
      if (attempt === 4) throw e
    })
    if (r?.ok) {
      await r.body?.cancel()
      return
    }
    if (r && (attempt === 4 || (r.status < 500 && r.status !== 429)))
      throw Error("Cloudflare refused " + method + " (" + r.status + ") " + (await r.text()).slice(0, 150))
    await delay(1000 * attempt)
  }
}
const queue = Object.keys(files).filter((name) => files[name].sha256 !== previous.files[name]?.sha256)
console.log("Uploading", queue.length, "of", Object.keys(files).length, "files to Cloudflare")
await Promise.all(
  Array.from({ length: 5 }, async () => {
    while (queue.length) {
      const name = queue.shift()
      const body = readFileSync(home + "/public/" + name)
      assert.equal(createHash("sha256").update(body).digest("hex"), files[name].sha256)
      await send("PUT", "/" + files[name].sha256, body)
    }
  }),
)
await send("POST", "", JSON.stringify({ files, headers }))
for (let i = 0; i < 24; i++) {
  const current = await release()
  if (current.commit === env.GITHUB_SHA && current.run === env.GITHUB_RUN_ID) {
    assert.deepEqual(current.files, files)
    console.log("Cloudflare activated", current.commit)
    process.exitCode = 0
    break
  }
  if (i === 23) throw Error("Live manifest did not advance")
  await delay(1500)
}
