// Install once per checkout. A pre-push hook alone is too early to publish.
// Arm only the requested origin/main update, then wait for Git to commit
// the matching remote-tracking ref. A fetch, branch change or rejection
// cannot publish another ref.
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { resolve, join } from "node:path"
import assert from "node:assert/strict"

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim()
const root = realpathSync(git("rev-parse", "--show-toplevel"))
process.chdir(root)
const home = resolve(".rend/site")
mkdirSync(home, { recursive: true })
const file = join(home, "push-pending")
const [action, stage, url] = process.argv.slice(2)
const target = /^(?:https:\/\/github\.com\/|git@github\.com:)maskdotdev\/rend(?:\.git)?$/
const marker = "# Rend main site delivery"
function install() {
  assert(target.test(git("remote", "get-url", "--push", "origin")))
  const dir = resolve(git("rev-parse", "--git-path", "hooks"))
  assert(
    dir.startsWith(resolve(git("rev-parse", "--git-common-dir")) + "/"),
    "Leave existing custom hooks intact",
  )
  const paths = ["pre-push", "reference-transaction"]
  for (const item of paths)
    if (existsSync(join(dir, item)) && !readFileSync(join(dir, item), "utf8").includes(marker))
      throw Error("Preserve your existing " + item + " hook. See site/cloud/README.md")
  mkdirSync(dir, { recursive: true })
  const entry = join(dir, "rend-main-hook.mjs")
  if (existsSync(entry) && !readFileSync(entry, "utf8").includes(marker))
    throw Error("Existing rend-main-hook.mjs should be preserved")
  writeFileSync(entry, readFileSync(new URL(import.meta.url)))
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
  const bins = [
    process.execPath,
    ...["bun", "npm"].map((p) => execFileSync("which", [p], { encoding: "utf8" }).trim()),
  ].map((p) => p.slice(0, p.lastIndexOf("/")))
  for (const item of paths) {
    const text = [
      "#!/bin/sh",
      marker,
      item === "pre-push" ? ":" : "test -f .rend/site/push-pending || exit 0",
      item === "pre-push" ? 'test "$1" = origin || exit 0' : 'test "$1" = committed || exit 0',
      "export PATH=" + quote([...new Set(bins)].join(":")) + ':"$PATH"',
      "exec " + quote(process.execPath) + " " + quote(entry) + " " + item + ' "$@"',
      "",
    ].join("\n")
    writeFileSync(join(dir, item), text, { mode: 0o755 })
  }
  console.log("Enabled Cloudflare publishing for pushes from this checkout to Rend main.")
}
function deploy(sha) {
  assert(/^[a-f0-9]{40}$/.test(sha))
  assert(target.test(git("remote", "get-url", "--push", "origin")))
  assert.equal(git("rev-parse", "refs/remotes/origin/main"), sha)
  const dir = mkdtempSync(join(home, "shipping-"))
  try {
    const env = { ...process.env }
    for (const key of git("rev-parse", "--local-env-vars").split("\n")) delete env[key]
    const run = (cmd, args) => execFileSync(cmd, args, { env, stdio: "inherit", cwd: dir })
    run("git", ["clone", "--quiet", "--shared", "--no-checkout", "--local", root, "."])
    run("git", ["checkout", "--quiet", "--detach", sha])
    run(process.execPath, ["site/cloud/deploy.mjs", root, sha])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
if (action === "install") install()
else if (action === "retry") deploy(git("rev-parse", "refs/remotes/origin/main"))
else if (action === "pre-push" && stage === "origin" && target.test(url)) {
  for (const line of readFileSync(0, "utf8").trim().split("\n")) {
    const [, sha, ref, old] = line.split(" ")
    if (ref !== "refs/heads/main" || /^0+$/.test(sha)) continue
    const paths = [
      "site",
      "examples",
      "engine",
      "tools",
      "platform",
      "docs/rend.svg",
      "workspace.blood",
      "package.lock",
      "rend",
      "tests/riftfall/cases/46-loss.rfr",
    ]
    if (!/^0+$/.test(old) && !git("diff", "--name-only", old, sha, "--", ...paths)) continue
    writeFileSync(file, JSON.stringify({ sha, when: Date.now() }))
  }
} else if (action === "reference-transaction" && stage === "committed" && existsSync(file)) {
  const input = readFileSync(0, "utf8")
  const pending = JSON.parse(readFileSync(file))
  if (input.split("\n").some((line) => line.endsWith(" " + pending.sha + " refs/remotes/origin/main"))) {
    rmSync(file)
    if (Date.now() - pending.when < 600000) deploy(pending.sha)
  }
} else if (!action) throw Error("Use install or retry")
