// A source distribution of the Studio against a known public Rend release.
// Do not package a working tree, developer caches, signing keys or asset sources.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, mkdtempSync, statSync, rmSync } from "node:fs"
import { dirname, resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { strict as assert } from "node:assert"
import { inflateSync } from "node:zlib"
import { cached } from "./cache.mjs"
import { publicFiles, replaceOnce } from "./sources.mjs"

process.chdir(fileURLToPath(new URL("../..", import.meta.url)))
const release = resolve(".rend/site/release")
mkdirSync(release, { recursive: true })
const scratch = mkdtempSync(join(release, "kit-"))
const root = join(scratch, "Rend-Studio")
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
const local = "http://127.0.0.1:" + (process.env.PORT || 4317)
let page
if (process.env.REND_SITE_VERIFIED) page = cached("Grand-Siege.html").toString()
else {
  const game = await fetch(local + "/Grand-Siege.html")
  if (!game.ok) throw Error("Start the local Rend server to prepare the shareable game.")
  page = await game.text()
  const parts = (key) =>
    Buffer.from(page.match(new RegExp('id="' + key + '">([a-z0-9+/=]+)</script>', "i"))[1], "base64")
  assert.deepEqual(
    inflateSync(parts("battle")),
    Buffer.from(await (await fetch(local + "/siege.wasm")).arrayBuffer()),
  )
  assert.deepEqual(parts("field"), Buffer.from(await (await fetch(local + "/field.rpk")).arrayBuffer()))
}

try {
  mkdirSync(root)
  const tar = execFileSync(
    "git",
    [
      "archive",
      revision,
      "--",
      "README.md",
      "LICENSE",
      "LICENSE-ASSETS.md",
      "docs",
      "engine",
      "examples",
      // Studio plays the self-contained Grand Siege page. Rebuilding the field
      // from this backdrop also requires the separate Fractara art checkout.
      ":(exclude)examples/siege/assets/emberfall.png",
      "packages",
      "platform",
      "rend",
      "tools",
      "benchmarks",
      "tests",
      "workspace.blood",
      "package.lock",
    ],
    { maxBuffer: 80 * 1024 * 1024 },
  )
  execFileSync("tar", ["-xf", "-", "-C", root], { input: tar })
  const sourceFiles = [
    "workspace.blood",
    "tools/bootstrap",
    "examples/quiver/src/view.blood",
    "examples/clash/package.blood",
    "examples/clash/src/clash.blood",
    "examples/clash/src/clash_tests.blood",
    "examples/clash/src/scene.blood",
    "platform/web/renderer.mjs",
    "tests/ota-web-assets.mjs",
    ...[
      "cartridges.mjs",
      "compat/cabinet/package.blood",
      "compat/cabinet/src/cabinet.blood",
      "compat/driftline.blood",
      "compat/foxfire.blood",
      "compile.mjs",
      "delivery.mjs",
      "editor.mjs",
      "fork.mjs",
      "hosted.mjs",
      "server.mjs",
      "package.json",
      "package-lock.json",
      "README.md",
      "old-links.json",
      "compat.test.mjs",
      "arcade.test.mjs",
      "creator.test.mjs",
      "clash.test.mjs",
      "riftfall.test.mjs",
      "test.mjs",
      "developer.test.mjs",
      "export.test.mjs",
    ].map((n) => "site/" + n),
    ...publicFiles.map((n) => "site/public/" + n),
  ]
  for (const name of sourceFiles) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    copyFileSync(name, file)
  }
  writeFileSync(join(root, "site/Grand-Siege.html"), page)
  const docs = join(root, "site/README.md")
  writeFileSync(
    docs,
    replaceOnce(
      readFileSync(docs, "utf8"),
      /\[Grand Siege\].*?cannot find them\./,
      "The finished Grand Siege player is included in this kit. Rebuilding its artwork requires the full Rend repository and the separate Fractara art checkout.",
    ),
  )
  writeFileSync(
    join(root, "START HERE.md"),
    replaceOnce(readFileSync("site/cloud/studio-start.md", "utf8"), "{{revision}}", revision),
  )
  writeFileSync(join(root, "studio"), readFileSync("site/cloud/studio.sh"), { mode: 0o755 })
  const zip = join(scratch, "Rend-Studio.zip")
  execFileSync("zip", ["-q", "-r", zip, "Rend-Studio"], {
    cwd: scratch,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  })
  const bytes = statSync(zip).size
  assert(bytes < 25 * 1024 * 1024, `Rend-Studio.zip must be under 25 MiB. Got ${bytes} bytes.`)
  const files = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n")
  assert(!files.includes("Rend-Studio/examples/siege/assets/emberfall.png"))
  const bundled = execFileSync("unzip", ["-p", zip, "Rend-Studio/site/Grand-Siege.html"], {
    maxBuffer: 80 * 1024 * 1024,
  })
  assert(bundled.equals(Buffer.from(page)), "The kit must include the complete verified Grand Siege player")
  assert(
    !files.some((n) =>
      /\/(\.rend|\.git|\.env|node_modules|\.wrangler|\.DS_Store)(\/|$)|\.(pem|key|p12)$/.test(n),
    ),
  )
  copyFileSync(zip, join(release, "Rend-Studio.zip"))
  console.log(
    files.length + " entries",
    bytes,
    "bytes",
    createHash("sha256").update(readFileSync(zip)).digest("hex"),
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
