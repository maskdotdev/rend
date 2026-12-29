// node --test tests/wasm/check.mjs
// Rend plays WebAssembly itself, so a command needs no browser and no Node. V8 has to do the same with every instruction
// and with invented modules. SEED=N MODULES=N tries others.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { projects } from "../../tools/export/resolver.mjs"
import * as w from "./module.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "rend-wasm-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const { I, L, F, D, V, NONE, u } = w
const start = (file, args, cwd, input) => new Promise((done, fail) => {
  const child = execFile(file, args, { cwd, maxBuffer: 1 << 28, timeout: 120000 }, (error, stdout, stderr) => error ? fail(Error(stderr || error.message)) : done(stdout))
  child.stdin.on("error", () => {})
  child.stdin.end(input)
})
projects("catalog")
const own = (await start(join(root, "rend"), ["projects-path"], root)).trim()

/** What Rend makes of many modules, one line for each. */
async function blood(list, tool = own) {
  const parts = []
  for (const { bytes, calls } of list) {
    const words = Buffer.alloc(4), count = Buffer.alloc(4)
    words.writeUInt32LE(bytes.length); count.writeUInt32LE(calls.length)
    parts.push(words, bytes, count)
    for (const { name, given } of calls) {
      const values = Buffer.alloc(8 * given.length)
      given.forEach((value, i) => values.writeBigUInt64LE(value, 8 * i))
      parts.push(Buffer.from([name.length]), Buffer.from(name), Buffer.from([given.length]), values)
    }
  }
  return (await start(tool, [root, root, "wasm-calls"], root, Buffer.concat(parts))).split("\n")
}

const reasons = [[/unreachable/, "it reached a place that it calls unreachable"], [/memory access out of bounds/, "it read or wrote outside its memory"],
  [/divide by zero|remainder by zero/, "it divided by zero"], [/divide result unrepresentable/, "a division has no answer that fits"],
  [/float unrepresentable/, "it turned a number into a whole one that cannot hold it"], [/table index is out of bounds|signature mismatch/, "it called an empty place of its table"]]
const reason = error => (reasons.find(([is]) => is.test(error.message)) ?? [, String(error)])[1]
const unsigned = value => typeof value === "bigint" ? BigInt.asUintN(64, value) : value >>> 0
/** The same line from V8. */
function v8({ bytes, calls, types }) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes)), out = []
  for (const { name, given, types: takes } of calls) {
    try {
      const result = exports[name](...given.map((value, i) => (takes ?? types)[i] === I ? Number(BigInt.asIntN(32, value)) : value))
      out.push(result === undefined ? "-" : String(unsigned(result)))
    } catch (error) { out.push("!" + reason(error)) }
  }
  out.push("#" + createHash("sha256").update(new Uint8Array(exports.memory?.buffer ?? 0)).digest("hex").slice(0, 24))
  for (let i = 0; exports[`g${i}`]; i++) {
    const { value } = exports[`g${i}`]
    out.push("=" + (typeof value === "bigint" || Number.isInteger(value) && i < 2 ? unsigned(value)
      : i === 3 ? new Uint32Array(new Float32Array([value]).buffer)[0] : new BigUint64Array(new Float64Array([value]).buffer)[0]))
  }
  return out.join("\t")
}

/** The first difference in many modules, or nothing. */
async function differs(list, tool) {
  const size = Math.ceil(list.length / 4)
  const lines = (await Promise.all([0, 1, 2, 3].map(i => list.slice(i * size, (i + 1) * size)).filter(part => part.length).map(part => blood(part, tool)))).flat()
  assert.equal(lines.length, list.length)
  for (const [i, one] of list.entries()) {
    const right = v8(one)
    if (lines[i] === right) continue
    const a = lines[i].split("\t"), b = right.split("\t"), at = b.findIndex((text, k) => text !== a[k]), call = one.calls[at]
    return `${one.name}: ${call ? `${call.name}(${call.given.map(n => "0x" + n.toString(16)).join(", ")})` : "the end"} gives ${a[at] ?? a[0]} and has to give ${b[at]}`
  }
}

// The parameters of the function that a test calls: a vector comes as two halves, and fractions as their bits.
const outer = type => type === V ? [L, L] : [type === F ? I : type === D ? L : type]
const arrive = (type, at) => type === V ? [0x20, at, 0xfd, 18, 0x20, at + 1, 0xfd, 30, 1] : [0x20, at, ...type === F ? [0xbe] : type === D ? [0xbf] : []]
/** Code for the result of an instruction, which is in no register yet: its bits, and the other half of a vector in a global. */
function leave(type, loose, local) {
  if (type === V) return [0x21, local, ...loose ? [...w.settleWide(loose, local), 0x21, local] : [], 0x20, local, 0xfd, 29, 1, 0x24, 0, 0x20, local, 0xfd, 29, 0]
  if (type === F || type === D) return [...loose ? [0x21, local, ...w.settle(type, local)] : [], type === F ? 0xbc : 0xbd]
  return []
}
function samples(takes, count, chance) {
  const all = []
  if (takes.length === 1 && takes[0] !== V) for (const value of w.numbers[takes[0]]) all.push([value])
  if (takes.length === 2 && takes.every(type => type !== V)) for (const a of w.numbers[takes[0]]) for (const b of w.numbers[takes[1]]) all.push([a, b])
  const half = () => {
    const kind = chance.below(4), { [F]: small, [D]: large, [L]: whole } = w.numbers
    return kind === 0 ? chance.one(small) << 32n | chance.one(small) : kind === 1 ? chance.one(large) : kind === 2 ? chance.one(whole) : BigInt(chance.next()) << 32n | BigInt(chance.next())
  }
  while (all.length < count) all.push(takes.flatMap(type => type === V ? [half(), half()] : [chance.odds(2) ? chance.one(w.numbers[type]) : BigInt.asUintN(type === I || type === F ? 32 : 64, half())]))
  return all
}
function single() {
  const chance = w.chance(Number(process.env.SEED ?? 1))
  return w.instructions.map(({ name, code, takes, gives, loose }) => {
    const types = takes.flatMap(outer), result = outer(gives)[0], values = samples(takes, 100, chance)
    let at = 0
    const given = takes.flatMap(type => { const from = at; at += outer(type).length; return arrive(type, from) })
    const functions = [{ name: "run", takes: types, gives: result, locals: [gives], code: [...given, ...code, ...leave(gives, loose, types.length)] },
      { name: "high", takes: [], gives: L, code: [0x23, 0] }]
    // Once more with constants, which stand elsewhere.
    const fixed = values.slice(0, 12).map((list, i) => {
      let k = 0
      const constants = takes.flatMap((type, j) => { const from = k; k += outer(type).length; return (i + j) % 3 === 2 ? arrive(type, from) : w.constant(type, list[from], type === V ? list[from + 1] : 0n) })
      return { name: `c${i}`, takes: types, gives: result, locals: [gives], code: [...constants, ...code, ...leave(gives, loose, types.length)] }
    })
    functions.push(...fixed)
    const twice = call => gives === V ? [call, { name: "high", given: [] }] : [call]
    const calls = [...values.flatMap(given => twice({ name: "run", given })), ...fixed.flatMap(({ name }, i) => twice({ name, given: values[i] }))]
    return { name, bytes: w.assemble({ functions, globals: [{ type: L, bits: 0n }] }), calls, types }
  })
}
function moving() {
  const list = [], bytes = Array.from({ length: 65536 }, (_, i) => (i * 167 + (i >> 8) * 31) & 255), memory = [1], data = [{ at: 0, bytes }], globals = [{ type: L, bits: 0n }]
  const add = (name, functions, calls, types = [I, L, L]) => {
    functions.push({ name: "high", takes: [], gives: L, code: [0x23, 0] })
    list.push({ name, bytes: w.assemble({ functions, memory, data, globals }), calls: calls.flatMap(call => [call, { name: "high", given: [] }]), types })
  }
  const places = size => [0n, 1n, 1000n, 65535n, 65536n - BigInt(size), 65537n - BigInt(size), 0x80000000n, 0xffffffffn, 0xffffffffn - BigInt(size)]
  for (const [n, type, size] of w.loads) for (const offset of [0, 9, 4294967295]) {
    add(`load ${n}+${offset}`, [{ name: "run", takes: [I], gives: outer(type)[0], locals: [type], code: [0x20, 0, ...w.reach(n, type, size, offset), ...leave(type, 0, 1)] }],
      places(size).map(at => ({ name: "run", given: [at] })))
  }
  for (const [n, type, size] of w.stores) for (const offset of [0, 5, 4294967295]) {
    const arrives = type === V ? [0x20, 1, 0xfd, 18, 0x20, 2, 0xfd, 30, 1] : arrive(type, 1)
    add(`store ${n}+${offset}`, [{ name: "run", takes: [I, ...outer(type)], code: [0x20, 0, ...arrives, ...w.reach(n, type, size, offset)] }],
      places(size).map((at, i) => ({ name: "run", given: [at, ...outer(type).map(one => BigInt.asUintN(one === I ? 32 : 64, 0x8182838485868788n * BigInt(i + 1)))] })), [I, ...outer(type)])
  }
  for (const [n, size] of [...w.laneLoads, ...w.laneStores]) for (let lane = 0; lane < 16 / size; lane++) {
    const vector = [0x20, 1, 0xfd, 18, 0x20, 2, 0xfd, 30, 1], load = n < 88
    add(`lane ${n} ${lane}`, [{ name: "run", takes: [I, L, L], gives: load ? L : undefined, locals: [V], code: [0x20, 0, ...vector, ...w.reach(n, V, size, 3), lane, ...load ? leave(V, 0, 3) : []] }],
      places(size).map(at => ({ name: "run", given: [at, 0x0102030405060708n, 0xf1f2f3f4f5f6f7f8n] })))
  }
  return list
}

const seed = Number(process.env.SEED ?? 1), count = Number(process.env.MODULES ?? 3000)
const invented = (from, count) => Array.from({ length: count }, (_, i) => ({ name: `module ${from + i}`, ...w.invent(from + i) }))
test("every instruction gives what V8 gives", async () => {
  const list = single()
  assert.ok(list.length > 380)
  assert.equal(await differs(list), undefined)
})
test("every load and store reaches the same bytes and stops at the same place", async () => assert.equal(await differs(moving()), undefined))
test("invented modules give the same values, stop for the same reasons and leave the same memory", async () => {
  const list = invented(seed * 1000000, count)
  assert.equal(await differs(list), undefined)
})
/** Invented modules with a few bytes changed, moved or gone, and what V8 thinks of them. */
function damaged(from, count) {
  return Array.from({ length: count }, (_, i) => {
    const chance = w.chance(from + i), bytes = [...w.invent(1 + (from + i) % 500).bytes]
    for (let n = 1 + chance.below(2); n > 0; n--) {
      const at = 8 + chance.below(bytes.length - 8)
      switch (chance.below(5)) {
        case 0: bytes.splice(at, 1); break
        case 1: bytes.splice(at, 0, chance.below(256)); break
        case 2: bytes[at] ^= 1 << chance.below(8); break
        case 3: bytes[at] = chance.below(256); break
        default: if (chance.odds(20)) bytes.length = at; else bytes[at] = (bytes[at] + (chance.odds(2) ? 1 : 255)) & 255
      }
    }
    return { name: `damaged ${from + i}`, bytes: Uint8Array.from(bytes), calls: [] }
  })
}
/** Mistakes that chance seldom makes: each has one instruction that no module may have there. */
const forbidden = [
  ["a constant of more than 64 bits", [0x42, ...Array(9).fill(0x80), 1, 0x1a]], ["a constant of more than 32 bits", [0x41, ...Array(4).fill(0x80), 0x10, 0x1a]],
  ["a value left behind", [0x02, NONE, 0x41, 1, 0x0b]], ["a value too few", [0x6a, 0x1a]], ["another type", [0x42, 1, 0x45, 0x1a]],
  ["an address that is too well aligned", [0x41, 0, 0x28, 3, 0, 0x1a]], ["an unknown local", [0x20, 0, 0x1a]], ["an unknown lane", [0xfd, 12, ...Array(16).fill(0), 0xfd, 27, 4, 0x1a]],
  ["a jump out of the function", [0x0c, 1]], ["an else that forgets the value", [0x41, 1, 0x04, I, 0x41, 1, 0x05, 0x0b, 0x1a]]
].map(([name, code]) => ({ name, bytes: w.assemble({ functions: [{ name: "run", takes: [], code }], memory: [1] }), calls: [] }))
/** The first damaged module that is played although V8 refuses it, or nothing. */
async function careless(list, tool, note = () => {}) {
  const size = Math.ceil(list.length / 4)
  const lines = (await Promise.all([0, 1, 2, 3].map(i => blood(list.slice(i * size, (i + 1) * size), tool)))).flat()
  assert.equal(lines.length, list.length)
  for (const [i, { name, bytes }] of list.entries()) {
    const valid = WebAssembly.validate(bytes), mine = !lines[i].startsWith("!")
    if (mine && !valid) return `${name} is played, but it is not a module`
    note(mine, valid && lines[i])
  }
}
test("what V8 refuses is refused, and nothing damaged stops the command itself", async () => {
  const refusals = new Map()
  let accepted = 0
  for (const { name, bytes } of forbidden) assert.ok(!WebAssembly.validate(bytes), name)
  assert.equal(await careless([...forbidden, ...damaged(seed * 1000000, count)], undefined, (mine, line) => {
    if (mine) accepted++
    else if (line) refusals.set(line, (refusals.get(line) ?? 0) + 1)
  }), undefined)
  if (process.env.SAY) console.log(accepted, [...refusals].sort((a, b) => b[1] - a[1]).slice(0, 40))
  assert.ok(accepted > count / 20)
})

// Mistakes that somebody could make in the machine: the file, what it says and what it would say instead.
const faults = [
  ["run", `if x == -2147483648 { break WASM_LARGE }`, ``],
  ["run", `x > -2147483649.0 &&`, `x >= -2147483648.0 &&`],
  ["run", `1 => if x < 0.0 { 0 } else { 0xffff_ffff },`, `1 => 0xffff_ffff,`],
  ["run", `std.f64.minimum(wasm_double(slots, base, o.b), wasm_double(slots, base, o.c))`, `std.f64.minimum(wasm_double(slots, base, o.b), wasm_double(slots, base, o.b))`],
  ["run", `if at + 8 > memory.len() { break WASM_OUTSIDE }
                std.bytes.store_u64_le_slice`, `if at + 8 >= memory.len() { break WASM_OUTSIDE }
                std.bytes.store_u64_le_slice`],
  ["run", `for i in 0..locals { slots[zero + i] = 0 }`, ``],
  ["run", `let old = if lane < 2 { v.low } else { v.high }`, `let old = if lane < 2 { v.high } else { v.low }`],
  ["run", `if before + more <= m.most {`, `if before + more < m.most {`],
  ["decode", `op - 1, second.slot, first.slot)`, `op - 1, first.slot, second.slot)`],
  ["decode", `for i in 0..w.stack.len() { if w.stack[i].slot == slot { wasm_settle_one(mut w, i) } }
`, `
`],
  ["decode", `w.ops.truncate(jump)
                wasm_settle(mut w)`, `w.ops.truncate(jump)`],
  ["decode", `if jumps.len() > 0 { w.fence = w.ops.len() }`, ``],
  ["decode", `if jumps.len() > 0 { wasm_move(mut w, one.kind, home, one.slot) } else { slot = one.slot }`, `slot = one.slot`],
  ["decode", `if !noted && wasm_fresh`, `if wasm_fresh`],
  ["decode", `if w.stack.len() != w.blocks[last].height { fail wasm_wrong("a block ends with too many values") }`, ``],
  ["read", `if shift == 70 && one != 0 && one != 127 { fail wasm_wrong("a number is too large") }`, ``],
  ["vector", `n == 98 || k >= 7`, `k >= 7`],
  ["vector", `+ 0x4000 >> 15`, `>> 15`],
  ["vector", `6 => if y < x { y } else { x }, 7 => if x < y { y } else { x },
            10 => std.f32`, `6 => if x < y { x } else { y }, 7 => if x < y { y } else { x },
            10 => std.f32`],
  ["vector", `8 => wasm_lanes(bits, { i => wasm_lane_signed(v, half, upper + i).to_u64() }),`, `8 => wasm_lanes(bits, { i => wasm_lane(v, half, upper + i) }),`]
]
test("the checks notice a broken machine", async () => {
  // The machine and as little of the command as it needs, so every copy builds quickly.
  const source = join(root, "tools/export/projects/src"), compiler = (await start(join(root, "rend"), ["blood-path"], root)).trim()
  const files = ["wasm_read", "wasm_decode", "wasm_run", "wasm_vector"].map(name => [name, readFileSync(join(source, `${name}.blood`), "utf8")])
  const helpers = readFileSync(join(source, "build_hash.blood"), "utf8").match(/^priv fn build_hex[^]*?^}$/m)[0]
  const build = async (name, change = text => text) => {
    const work = join(dir, name), tool = join(work, "tool")
    mkdirSync(join(work, "wasm/src"), { recursive: true })
    writeFileSync(join(work, "workspace.blood"), 'Workspace { members: ["wasm"] }\n')
    writeFileSync(join(work, "wasm/package.blood"), 'Package { name: "projects", caps: [.Stdio], entry: "projects.main" }\n')
    writeFileSync(join(work, "wasm/src/main.blood"), `namespace projects

pub struct Invalid { pub message: str }

${helpers}

pub fn main() -> u8 {
    provide { std.sys.Host } {
        try { std.sys.Stdio.write_out(wasm_batch(std.sys.Stdio.read_all_bytes(256 << 20)?)?)?; 0 } catch {
            Invalid { message } => { std.sys.Stdio.eprintln(message); 1 },
            std.sys.IoError { .. } => 2
        }
    }
}
`)
    for (const [file, text] of files) writeFileSync(join(work, `wasm/src/${file}.blood`), change(text, file))
    await start(compiler, ["build", "--db", ".blood", "projects.main", "--release", "-o", tool], work)
    return tool
  }
  const parts = [single(), moving(), invented(seed * 1000000, 3000)], broken = [...forbidden, ...damaged(seed * 1000000, 3000)]
  const notices = async tool => {
    // A machine that stops altogether also gives itself away.
    try {
      for (const part of parts) { const found = await differs(part, tool); if (found) return found }
      return await careless(broken, tool)
    } catch (error) { return error.message }
  }
  assert.equal(await notices(await build("whole")), undefined)
  const missed = [], waiting = [...faults.entries()]
  await Promise.all([1, 2, 3].map(async () => {
    for (let next; next = waiting.shift();) {
      const [i, [name, from, to]] = next
      const tool = await build(`fault${i}`, (text, file) => {
        if (file !== `wasm_${name}`) return text
        assert.equal(text.split(from).length, 2, `${file}.blood has to say this once: ${from}`)
        return text.replace(from, () => to)
      })
      const found = await notices(tool)
      if (process.env.SAY) console.log(`${name}: ${from.slice(0, 60)} | ${found?.slice(0, 160)}`)
      if (!found) missed.push(`wasm_${name}.blood: ${from} → ${to}`)
    }
  }))
  assert.deepEqual(missed, [])
})
