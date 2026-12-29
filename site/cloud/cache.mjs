// A public file that normally comes from the compiler or the Mac packager
// can be reused if its inputs and content both match a checked local release.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { strict as assert } from "node:assert"

const runtime = [
  "engine",
  "examples",
  "packages",
  "platform",
  "tools",
  "workspace.blood",
  "package.lock",
  "rend",
  "docs/rend.svg",
  "tests/riftfall/cases/46-loss.rfr",
  "site/cartridges.mjs",
  "site/public/edits.mjs",
  "site/compat",
  "site/public/arcade.mjs",
  "site/public/old-links.mjs",
  "site/public/play.mjs",
  "site/hosted.mjs",
  "site/compile.mjs",
  "site/delivery.mjs",
  "site/editor.mjs",
  "site/fork.mjs",
  "site/server.mjs",
  "site/package-lock.json",
  "site/cloud/variants.mjs",
]
const quiver = [
  "engine",
  "examples/quiver",
  "platform",
  "tools",
  "package.lock",
  "rend",
  "site/compile.mjs",
  "site/delivery.mjs",
  "site/cloud/variants.mjs",
]
function stamp(commit, inputs) {
  const bytes = execFileSync("git", ["ls-tree", "-r", commit, "--", ...inputs])
  return createHash("sha256").update(bytes).digest("hex")
}
export function stamps(commit) {
  return { runtime: stamp(commit, runtime), quiver: stamp(commit, quiver) }
}
export function cached(name) {
  const root = process.env.REND_SITE_VERIFIED
  assert(root && !name.includes("..") && !name.startsWith("/"))
  const expected = JSON.parse(readFileSync(join(root, "assets.json")))[name]
  const content = readFileSync(join(root, "public", name))
  assert.equal(createHash("sha256").update(content).digest("hex"), expected.sha256, "Invalid cached " + name)
  return content
}
