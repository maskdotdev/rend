// node --test tests/tools.mjs
// Runs the launcher with fake compilers on PATH. Nothing is downloaded or built.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const launcher = fileURLToPath(new URL("../rend", import.meta.url))
const ubuntu = version => `Ubuntu clang version ${version} (1ubuntu1)`

// `programs` maps a name to what its --version prints. The system's own compilers stay off PATH.
function host(t, programs, system = "Linux") {
  // The launcher prints real paths, and the temporary folder of a Mac is behind a link.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rend tools ")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, "bin")
  mkdirSync(bin)
  copyFileSync(launcher, join(root, "rend"))
  const add = (name, body) => {
    writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n")
    chmodSync(join(bin, name), 0o755)
  }
  add("uname", `echo ${system}`)
  // The fake Blood reports each request, so a test can tell whether the launcher let it through.
  add("blood", `if [ "$1" = --version ]; then echo 'blood 0.0.26'; else echo "blood $*"; fi`)
  for (const [name, version] of Object.entries(programs)) add(name, `echo '${version}'`)
  for (const name of ["dirname", "mkdir", "flock", "lockf", "readlink", "sed"]) {
    const path = ["/usr/bin/", "/bin/"].map(dir => dir + name).find(path => spawnSync("test", ["-x", path]).status === 0)
    if (path) symlinkSync(path, join(bin, name))
  }
  const run = (args, env = {}) => {
    const { status, stdout, stderr } = spawnSync("/bin/sh", [join(root, "rend"), ...args],
      { encoding: "utf8", env: { PATH: bin, BLOOD: "blood", ...env } })
    return { status, stdout: stdout.trim(), stderr: stderr.trim() }
  }
  return Object.assign(run, { root })
}

function refuses(result, ...parts) {
  assert.equal(result.status, 1, JSON.stringify(result))
  assert.equal(result.stdout, "")
  assert.equal(result.stderr.split("\n").length, 1, result.stderr)
  for (const part of parts) assert.match(result.stderr, part)
}

function prints(result, text) {
  assert.deepEqual(result, { status: 0, stdout: text, stderr: "" })
}

test("an old Clang stops a build with its version, the needed one and a fix", t => {
  const rend = host(t, { clang: ubuntu("14.0.0"), "wasm-ld": "LLD 14.0.0" })
  for (const verb of ["build", "test", "bench", "run"]) {
    refuses(rend(["blood", verb, "app.main"]), /Clang 16 or newer/, /clang is version 14\.0\.0/, /apt-get install clang-19 lld-19/, /BLOOD_CC/)
  }
  refuses(rend(["blood", "build", "app.main", "--target", "wasm32-unknown-unknown"]), /Clang 19 or newer/, /14\.0\.0/)
})

test("each kind of build has its own oldest Clang", t => {
  const oldest = { native: 16, check: 18, wasm: 19 }
  for (const [kind, version] of Object.entries(oldest)) {
    const run = version => host(t, { clang: ubuntu(version + ".1.8"), "wasm-ld": "LLD" })(["tools", kind])
    refuses(run(version - 1), RegExp(`Clang ${version} or newer`), RegExp(`version ${version - 1}\\.1\\.8`))
    assert.equal(run(version).status, 0)
  }
})

test("the starter is ready with and without Node", t => {
  const programs = { clang: ubuntu("20.1.2"), "wasm-ld": "LLD 20.1.2" }, ready = "Ready for ./rend new, dev and web export (Blood 0.0.26, clang, wasm-ld)"
  for (const more of [{}, { node: "" }]) prints(host(t, { ...programs, ...more })(["tools", "starter"]), ready)
})

test("pace uses the Blood tool without Node and reports a missing compiler as JSON", t => {
  // Give the fake native project tool a known cache key. No project build is needed.
  const rend = host(t, { sha256sum: "cached" })
  mkdirSync(join(rend.root, "tools/export/projects"), { recursive: true })
  const dir = join(rend.root, ".rend/projects/cached")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "projects"), '#!/bin/sh\nshift 2\n"$REND_BLOOD" "$@"\n', { mode: 0o755 })
  const args = ["pace", "moth", "--json"]
  prints(rend(args), "blood pace moth --json")
  const { status, stdout, stderr } = rend(args, { BLOOD: "missing-blood" })
  const { feature, ok, cause, next } = JSON.parse(stdout)
  assert.deepEqual([status, feature, ok, next], [1, "pace", false, "./rend help pace"])
  assert.equal(cause, "BLOOD is not an executable: missing-blood")
  assert.equal(stderr, "rend: " + cause)
})

test("commands that compile nothing never look for Clang", t => {
  const rend = host(t, {})
  prints(rend(["blood", "check"]), "blood check")
  prints(rend(["blood", "show", "app.main"]), "blood show app.main")
  prints(rend(["blood", "test", "--engine", "vm"]), "blood test --engine vm")
  prints(rend(["blood", "build", "--help"]), "blood build --help")
  assert.equal(rend(["blood-path"]).status, 0)
})

test("the check judges the compiler Blood would pick", t => {
  const old = ubuntu("14.0.0"), fine = ubuntu("20.1.2")
  prints(host(t, { clang: old, "clang-18": old, "clang-20": fine })(["tools", "native"]), "clang-20")
  // Blood takes a numbered compiler first, even an older one.
  refuses(host(t, { clang: fine, "clang-14": old })(["tools", "native"]), /clang-14 is version 14/)
  prints(host(t, { "clang-24": old, "clang-23": fine, "clang-cl": old })(["tools", "native"]), "clang-23")
  const rend = host(t, { clang: old, mine: fine })
  prints(rend(["tools", "native"], { BLOOD_CC: "mine" }), "mine")
  refuses(rend(["tools", "native"], { BLOOD_CLANG: "mine" }), /version 14/)
})

test("a checkout's Clang uses its matching linker and respects explicit choices", t => {
  const run = host(t, { clang: ubuntu("14.0.0"), modern: ubuntu("19.1.0"), "wasm-ld": "LLD" })
  const local = join(run.root, ".rend/llvm/bin")
  mkdirSync(local, { recursive: true })
  symlinkSync(join(run.root, "bin/wasm-ld"), join(local, "wasm-ld"))
  prints(run(["tools", "wasm-ld"]), "wasm-ld")
  symlinkSync(join(run.root, "bin/modern"), join(local, "clang"))
  prints(run(["tools", "wasm"]), local + "/clang\n" + local + "/wasm-ld")
  prints(run(["tools", "wasm"], { BLOOD_WASM_LD: "wasm-ld" }), local + "/clang\nwasm-ld")
  prints(run(["tools", "wasm"], { BLOOD_CC: "modern" }), "modern\nwasm-ld")
})

test("a compiler with its own version numbers is accepted", t => {
  for (const version of ["Apple clang version 15.0.0 (clang-1500.3.9.4)", "a wrapper that says nothing useful"]) {
    prints(host(t, { clang: version })(["tools", "native"]), "clang")
  }
  const mac = host(t, { clang: "Homebrew clang version 14.0.0" }, "Darwin")
  prints(mac(["tools", "native"]), "clang")
  refuses(mac(["tools", "native"], { BLOOD_CC: "clang" }), /brew install/)
})

test("missing programs are named", t => {
  const bare = host(t, {})
  refuses(bare(["tools", "native"]), /clang is missing/)
  refuses(bare(["tools", "native"], { BLOOD_CC: "/no/clang" }), /\/no\/clang is missing/)
  const rend = host(t, { clang: ubuntu("19.1.1") })
  // The Mac paths cannot be hidden from this test.
  if (process.platform !== "darwin") refuses(rend(["tools", "wasm"]), /wasm-ld is missing/, /lld-19/)
  refuses(rend(["tools", "wasm"], { BLOOD_WASM_LD: "/no/ld" }), /\/no\/ld is missing/)
  prints(host(t, { "wasm-ld": "LLD", "wasm-ld-19": "LLD", "wasm-ld-20": "LLD" })(["tools", "wasm-ld"]), "wasm-ld-20")
})
