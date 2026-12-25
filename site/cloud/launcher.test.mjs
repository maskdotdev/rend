// Keep these tests independent of the compiler versions on the build machine.
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "Rend Studio check "))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  copyFileSync(new URL("./studio.sh", import.meta.url), join(root, "studio"))
  const tool = (name, code) => writeFileSync(join(root, name), "#!/bin/sh\n" + code + "\n", { mode: 0o755 })
  // Exercise discovery in a clean shell, even on a contributor's configured Mac.
  tool("uname", 'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux x86_64 ;; esac')
  for (const name of ["bun", "flock", "npm", "curl", "git", "tar", "sha256sum"]) tool(name, "exit 1")
  for (const name of ["clang-20", "wasm-ld-20", "clang", "wasm-ld"]) {
    const flag = name.startsWith("clang") ? "--target=wasm32-unknown-unknown" : "--version"
    tool(
      name,
      `echo '${name}' >> probes
      [ "$1" = "${flag}" ] || exit 2
      exit ${name.endsWith("-20") ? 1 : 0}`,
    )
  }
  const initial = readdirSync(root)
  return (overrides = {}) => {
    const result = spawnSync("/bin/sh", ["./studio", "--check"], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: root + ":" + process.env.PATH, ...overrides },
    })
    assert.deepEqual(
      readdirSync(root).filter((n) => n !== "probes"),
      initial,
    )
    return { ...result, probes: readFileSync(join(root, "probes"), "utf8").trim().split("\n") }
  }
}

test("an incompatible compiler and broken linker do not hide working tools", (t) => {
  const result = fixture(t)()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Ready for Rend Studio/)
  assert.deepEqual(result.probes, ["clang-20", "clang", "wasm-ld-20", "wasm-ld"])
})

test("an explicit choice is checked and never silently substituted", (t) => {
  const result = fixture(t)({ BLOOD_CLANG: "clang-20", BLOOD_WASM_LD: "wasm-ld-20" })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /BLOOD_CLANG/)
  assert.match(result.stderr, /BLOOD_WASM_LD/)
  assert.match(result.stderr, /sudo apt-get install clang-20/)
  assert.match(result.stderr, /sudo apt-get install lld-20/)
  assert.deepEqual(result.probes, ["clang-20", "wasm-ld-20"])
})

test("a slow transfer and a second connection failure retry the same range", (t) => {
  const root = mkdtempSync(join(tmpdir(), "Rend download "))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "tools"))
  copyFileSync(new URL("../../tools/bootstrap", import.meta.url), join(root, "tools/bootstrap"))
  // Replay one complete range, a timeout, and a failed connection to the
  // secondary endpoint. A short final response must still be rejected.
  writeFileSync(
    join(root, "curl"),
    `#!/bin/sh
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --range) range=$2; shift ;;
        --output) output=$2; shift ;;
      esac
      shift
    done
    echo "$range" >> requests
    case $(wc -l < requests | tr -d ' ') in
      1) dd if=/dev/zero of="$output" bs=1048576 count=8 2>/dev/null ;;
      2) exit 28 ;;
      3) exit 35 ;;
      *) printf x > "$output" ;;
    esac
  `,
    { mode: 0o755 },
  )
  const result = spawnSync("/bin/sh", ["tools/bootstrap"], {
    cwd: root,
    env: { PATH: root + ":" + process.env.PATH },
    encoding: "utf8",
  })
  assert.equal(result.status, 1)
  assert.deepEqual(readFileSync(join(root, "requests"), "utf8").trim().split("\n"), [
    "0-8388607",
    "8388608-16777215",
    "8388608-16777215",
    "8388608-16777215",
  ])
  assert.match(result.stderr, /incomplete download at byte 8388608/)
  assert.equal(existsSync(join(root, ".rend/toolchain")), false)
})
