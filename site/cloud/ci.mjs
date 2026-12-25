// Only the distributable battle is available to CI. Its separate source art
// stays on the artist's machine. Build all other site inputs from this push.
import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { strict as assert } from "node:assert"

const res = await fetch("https://rend.unyth.com/Grand-Siege.html", { redirect: "error" })
assert(res.ok, "Could not fetch the public Grand Siege player")
const data = Buffer.from(await res.arrayBuffer())
assert.equal(
  createHash("sha256").update(data).digest("hex"),
  "6d7b0e6407b1bb4a1737b386d80e4e6f6ed8a21ce15015935a553bf25d9d2fd4",
  "Check the Grand Siege distribution",
)
mkdirSync(".rend/site", { recursive: true })
writeFileSync(".rend/site/Grand-Siege.html", data)
