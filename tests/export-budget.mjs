// Usage: node --test tests/export-budget.mjs
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { lightBudget, playerBudget } from "../tools/export/budget.mjs"

const home = mkdtempSync(join(tmpdir(), "rend-budget-"))
after(() => rmSync(home, { recursive: true, force: true }))

const caps = {
  namedLimitBytes: 1572864, headlessLimitBytes: 1363148,
  activeLimitBytes: 10485760, peakLimitBytes: 10485760, poolLimitBytes: 114688,
}
const wasm = { name: "game.wasm", bytes: 9952, sha256: "a".repeat(64) }
const atlas = { name: "atlas.r8", bytes: 132096, sha256: "b".repeat(64) }
const FIXED = 1213760 // everything except the module

function budget(config = caps, files = [wasm, atlas]) {
  writeFileSync(join(home, "memory.json"), typeof config === "string" ? config : JSON.stringify(config))
  return lightBudget({ home }, files)
}

test("a budget lists every buffer, the exact total and each ceiling", () => {
  const result = budget()
  assert.deepEqual(result, {
    namedBytes: 1223712, ...caps,
    buffers: { module: 9952, atlas: 132096, guest: 131072, interpreterPool: 114688, frames: 98624, display: 737280 },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
})

test("Sunskip ships a valid budget", () => {
  const sunskip = fileURLToPath(new URL("../examples/sunskip", import.meta.url))
  assert.equal(lightBudget({ home: sunskip }, [wasm, atlas]).namedBytes, FIXED + wasm.bytes)
})

test("file and setting order never changes the receipt", () => {
  const reversed = Object.fromEntries(Object.entries(caps).reverse())
  assert.equal(JSON.stringify(budget(reversed, [atlas, wasm])), JSON.stringify(budget()))
})

test("a game can tighten each ceiling and cannot raise one by a byte", () => {
  for (const [key, cap] of Object.entries(caps)) {
    // Active memory cannot exceed the peak, so tightening the peak lowers both.
    const tight = { ...caps, [key]: cap - 1 }
    if (key === "peakLimitBytes") tight.activeLimitBytes = cap - 1
    assert.equal(budget(tight)[key], cap - 1)
    assert.throws(() => budget({ ...caps, [key]: cap + 1 }),
      RegExp(`sets ${key} to .* at most ${cap.toLocaleString("en-US")} bytes`))
  }
})

test("the named total may reach its ceiling and not pass it", () => {
  const total = FIXED + wasm.bytes
  assert.equal(budget({ ...caps, namedLimitBytes: total }).namedBytes, total)
  assert.throws(() => budget({ ...caps, namedLimitBytes: total - 1 }),
    /needs 1,223,712 bytes, 1 over namedLimitBytes in .*memory\.json \(module 9,952, .*display 737,280\)/)
})

test("missing, unknown, repeated and malformed settings are refused", () => {
  for (const key of Object.keys(caps)) {
    const { [key]: _, ...rest } = caps
    assert.throws(() => budget(rest), RegExp(`is missing ${key}`))
    for (const value of [0, -1, 1.5, "1024", null, true, [1024], {}]) {
      assert.throws(() => budget({ ...caps, [key]: value }), RegExp(`needs ${key} as a positive whole number`))
    }
    const twice = JSON.stringify(caps).replace("{", `{"${key}":1,`)
    assert.throws(() => budget(twice), /repeats a setting/)
  }
  assert.throws(() => budget({ ...caps, heapBytes: 1 }), /unsupported setting 'heapBytes'/)
  assert.throws(() => budget(JSON.stringify(caps).replace("{", '{"__proto__":{},')), /unsupported setting '__proto__'/)
  for (const text of ["null", "[]", "1"]) assert.throws(() => budget(text), /needs an object with namedLimitBytes/)
  for (const text of ["", "{"]) assert.throws(() => budget(text), /memory\.json: .*JSON/)
})

test("ceilings that contradict each other are refused", () => {
  assert.throws(() => budget({ ...caps, peakLimitBytes: 9000000 }), /more active than peak/)
  assert.equal(budget({ ...caps, activeLimitBytes: 9000000, peakLimitBytes: 9000000 }).peakLimitBytes, 9000000)
  assert.throws(() => budget({ ...caps, poolLimitBytes: 65536 }), /above the 65,536 byte interpreter stack/)
  assert.equal(budget({ ...caps, poolLimitBytes: 65537 }).buffers.interpreterPool, 65537)
})

test("a missing budget names the file to add", () => {
  assert.throws(() => lightBudget({ home: join(home, "absent") }, [wasm, atlas]),
    /needs a memory budget at .*absent.memory\.json/)
})

test("the module and atlas sizes are exact at their boundaries", () => {
  for (const bytes of [1, 16384]) assert.equal(budget(caps, [{ ...wasm, bytes }, atlas]).namedBytes, FIXED + bytes)
  assert.throws(() => budget(caps, [{ ...wasm, bytes: 16385 }, atlas]), /game\.wasm is 16,385 bytes.*at most 16,384/)
  for (const bytes of [132095, 132097]) {
    assert.throws(() => budget(caps, [wasm, { ...atlas, bytes }]), /atlas\.r8 is .* exactly 132,096/)
  }
  for (const bytes of [0, -1, 0.5, "9952", undefined]) {
    assert.throws(() => budget(caps, [{ ...wasm, bytes }, atlas]), /game\.wasm needs a positive whole number/)
  }
})

test("only the two measured game files are accepted", () => {
  const extra = { ...atlas, name: "atlas.png" }
  for (const files of [[], [wasm], [atlas], [wasm, wasm], [wasm, extra], [wasm, atlas, extra], [wasm, atlas, atlas]]) {
    assert.throws(() => budget(caps, files), /exactly game\.wasm and atlas\.r8, found/)
  }
  for (const sha256 of [undefined, "", "a".repeat(63), "A".repeat(64)]) {
    assert.throws(() => budget(caps, [wasm, { ...atlas, sha256 }]), /atlas\.r8 needs a SHA-256/)
  }
})

test("a player over its limit is refused with its largest parts, whatever the game weighs", () => {
  // Quiver for Android at 3df8ba1, when SDL was a library of its own.
  const before = Object.entries({ SDL: 1659440, player: 143288, "game machine code": 102528, Java: 45212, alignment: 29921,
    "game rules": 14807, signatures: 7489, notices: 4667, metadata: 1901, "ZIP directory": 1558, icon: 1219 })
    .map(([name, bytes]) => ({ name, bytes }))
  assert.throws(() => playerBudget("android", before), { message: "The android player adds 1,893,476 bytes to the game and " +
    "must stay under 700,000. Largest: SDL 1,659,440, player 143,288, Java 45,212, alignment 29,921, signatures 7,489" })
  const after = [{ name: "art", bytes: 5e6 }, { name: "game rules", bytes: 4e6 }, { name: "game machine code", bytes: 3e6 },
    { name: "icon", bytes: 1e6 }]
  assert.equal(playerBudget("android", [...after, { name: "player", bytes: 699999 }]), 699999)
  assert.throws(() => playerBudget("android", [...after, { name: "player", bytes: 700000 }]), /adds 700,000 bytes .* under 700,000/)
  // An unknown part counts against the player, so a new file cannot slip past the limit.
  assert.throws(() => playerBudget("android", [{ name: "player", bytes: 699999 }, { name: "surprise", bytes: 1 }]), /surprise 1/)
})
