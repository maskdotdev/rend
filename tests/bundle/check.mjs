// node --test tests/bundle/check.mjs
// Programs do the same as they are and in the one short file that ./rend bundle writes. SEED=N PROGRAMS=N tries others.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { runInNewContext } from "node:vm"
import { programs } from "./random.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), here = join(root, "tests/bundle/program/main.mjs")
const dir = mkdtempSync(join(tmpdir(), "rend-bundle-"))
after(() => rmSync(dir, { recursive: true, force: true }))

const start = (file, args, cwd = root) => new Promise(done => execFile(file, args, { cwd, maxBuffer: 1 << 28, timeout: 60000 }, (error, stdout, stderr) =>
  done({ failed: Boolean(error), stdout, stderr })))
const rend = join(root, "rend"), bundle = (tool, from, to, ...more) => start(tool[0], [...tool.slice(1), from, "--out", to, ...more])
const own = [rend, "bundle"]
// Runs a module, then says what it exports.
const run = file => start(process.execPath, ["--input-type=module", "-e", `const all = await import(${JSON.stringify(pathToFileURL(file))})
for (const name of Object.keys(all).sort()) console.log(name, typeof all[name], typeof all[name] === "function" ? "" : JSON.stringify(all[name]))`])

/** Many programs as one module that says what each did and how it ended. */
const together = list => `let log = [], fuel = 0
const did = v => { if (++fuel > 500) throw "out"; log.push(typeof v === "object" ? JSON.stringify(v) : Object.is(v, -0) ? "-0" : String(v)); return v }
const run = (i, f) => { log = []; fuel = 0; let end; try { end = did(f()) } catch (e) { end = e instanceof Error ? e.constructor.name : did(e) } console.log(i, log.join(" "), String(end)) }
${list.map((text, i) => `run(${i}, function () {\n${text}\n})`).join("\n")}\n`
const allowed = text => { try { new Function("did", `"use strict";${text}`); return true } catch { return false } }

/** What a bundler gets wrong, or nothing. */
async function wrong(tool, seed, count, name) {
  const list = programs(seed, count).filter(allowed), from = join(dir, `${name}.mjs`), to = join(dir, `${name}.out.mjs`), fixture = join(dir, `${name}.program.mjs`)
  writeFileSync(from, together(list))
  const made = await Promise.all([bundle(tool, here, fixture), bundle(tool, from, to)])
  for (const one of made) if (one.failed) return `is refused: ${one.stderr.split("\n")[0]}`
  const [plain, short, first, second] = await Promise.all([run(here), run(fixture), run(from), run(to)])
  assert.ok(!plain.failed && !first.failed, plain.stderr + first.stderr)
  assert.ok(plain.stdout.split("\n").length > 60 && list.length > count / 2)
  if (short.failed || second.failed) return `ends early: ${(short.stderr + second.stderr).split("\n").find(line => /Error/.test(line))}`
  const a = plain.stdout.split("\n"), b = short.stdout.split("\n"), line = a.findIndex((text, i) => text !== b[i])
  if (line !== -1 || a.length !== b.length) return `says ${b[line]}\ninstead of ${a[line]}`
  const c = first.stdout.split("\n"), d = second.stdout.split("\n"), bad = list.filter((_, i) => c[i] !== d[i]).toSorted((x, y) => x.length - y.length)
  if (bad.length) return `gets ${bad.length} of ${list.length} random programs wrong, such as\n${bad[0]}\nwhich has to say ${c[list.indexOf(bad[0])]}\nand says ${d[list.indexOf(bad[0])]}`
}

const seed = Number(process.env.SEED ?? 1), count = Number(process.env.PROGRAMS ?? 3000)
test("a program with every part of the language and random ones do the same in one file", async () => {
  assert.ok(!(await start(rend, ["bundle", "--help"])).failed)
  const found = await Promise.all([0, 1, 2, 3].map(i => wrong(own, seed + i, count, `own${i}`)))
  for (const one of found) assert.equal(one, undefined, one)
})

test("a bundle can be bundled again, and the same files always give the same bundle", async () => {
  const [once, again, twice] = ["once.mjs", "again.mjs", "twice.mjs"].map(name => join(dir, name))
  await Promise.all([bundle(own, here, once), bundle(own, here, again)])
  assert.ok(readFileSync(once).equals(readFileSync(again)))
  assert.equal((await bundle(own, once, twice)).stderr, "")
  const [a, b] = await Promise.all([run(here), run(twice)])
  assert.equal(b.stdout, a.stdout)
  assert.ok(readFileSync(twice).length <= readFileSync(once).length * 1.01)
})

test("what nothing uses is left out, and what it does on the way stays", async () => {
  const to = join(dir, "less.mjs")
  await bundle(own, here, to)
  const text = readFileSync(to, "utf8")
  assert.doesNotMatch(text, /"unused"|never |at all|^import|__PURE__/m)
  assert.match(text, /an unused value with an effect/)
  assert.match(text, /first runs before everything/)
})

test("a plain script runs without a module and leaves no name behind", async () => {
  const from = join(dir, "script.mjs"), to = join(dir, "script.js"), said = []
  writeFileSync(from, "export const seen = [1, 2].map(x => x * 2)\nconst strict = function () { return this === undefined }\nsay(seen.join(), strict(), typeof seen)\n")
  assert.equal((await bundle(own, from, to, "--script")).stderr, "")
  const page = { say: (...values) => said.push(values) }, before = Object.keys(page).join()
  runInNewContext(readFileSync(to, "utf8"), page)
  assert.deepEqual(said, [["2,4", true, "object"]])
  assert.equal(Object.keys(page).join(), before)
})

test("a refusal says why and leaves the earlier file alone", async () => {
  const from = join(dir, "bad.mjs"), to = join(dir, "kept.mjs")
  writeFileSync(from, "let a = 1\nlet a = 2\n")
  writeFileSync(to, "kept")
  const said = await bundle(own, from, to)
  assert.ok(said.failed)
  assert.match(said.stderr, /bad\.mjs:2:5: 'a' is declared twice/)
  assert.equal(readFileSync(to, "utf8"), "kept")
})

test("every module of the players becomes a file that can be read", async () => {
  // The build of a page fills in the marks of pixels.mjs before anything reads it. No page holds darkroom.mjs, which the
  // picture tools serve as it is beside the presenter that it picks.
  const names = readdirSync(join(root, "platform/web"))
    .filter(name => name.endsWith(".mjs") && !["pixels.mjs", "darkroom.mjs"].includes(name))
  assert.ok(names.length > 20)
  const said = await Promise.all(names.map(async name => {
    const to = join(dir, `player-${name}`), made = await bundle(own, join(root, "platform/web", name), to)
    // Some import what only the build of a page writes.
    if (made.failed) return /and there is no|does not have|is not installed/.test(made.stderr) ? "build" : `${name}: ${made.stderr}`
    const read = await start(process.execPath, ["--check", to])
    return read.failed ? `${name}: ${read.stderr}` : "fine"
  }))
  assert.deepEqual(said.filter(one => one !== "build" && one !== "fine"), [])
  assert.ok(said.filter(one => one === "fine").length > 20)
})

// Each of these breaks one rule, and the first test has to notice.
const faults = [
  ["fold", `"===" => "!=="`, `"===" => "!="`],
  ["fold", `if yes == (sign == "&&") { b } else { a }`, `if yes == (sign == "&&") { a } else { b }`],
  ["fold", `"-" => put_number(mut t, n, x - y)`, `"-" => put_number(mut t, n, y - x)`],
  ["fold", `.Undefined | .Null => become(mut t, n, b)`, `.Undefined | .Null | .Bool { .. } => become(mut t, n, b)`],
  ["fold", `.Name => node(t, n).sym != 0 || harmless(word(t, n)),`, `.Name | .Call => true,`],
  ["fold", `deep > 0 && value != 0 && textual(t, value, deep - 1)`, `value != 0`],
  ["write", `.Binary => 2 + binds(word(t, n)),`, `.Binary => 20,`],
  ["write", `.Choose => 2,`, `.Choose => 20,`],
  ["write", `.If => kind(t, kid(t, at, 2)) == .None || dangles(t, kid(t, at, 2)),`, `.If => false,`],
  ["write", `if list.len() > 0 && kind(t, list[list.len() - 1]) == .Hole { put(mut o, ",") }`, ``],
  ["tidy", `check = negated(mut t, check)\n        a = b`, `a = b`],
  ["tidy", `joined(mut t, kid(t, check, 0), "||", value)`, `joined(mut t, kid(t, check, 0), "&&", value)`],
  ["short", `place / firsts.len()`, `place / (firsts.len() + 1)`],
  ["names", `t.modules[m].order.push(text)`, ``]
]
test("the first check notices a broken bundler", async () => {
  // The launcher builds this checkout wherever it is called from.
  const blood = process.env.BLOOD ?? join(root, ".rend/toolchain/blood")
  const said = [], waiting = faults.map((fault, i) => [i, ...fault])
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let next; next = waiting.shift();) {
      const [i, file, from, to] = next, work = join(dir, `fault${i}`), source = join(work, "bundle/src", `${file}.blood`), tool = join(work, "tool")
      mkdirSync(work)
      cpSync(join(root, "tools/bundle"), join(work, "bundle"), { recursive: true, filter: path => !path.endsWith("_tests.blood") })
      writeFileSync(join(work, "workspace.blood"), 'Workspace { members: ["bundle"] }\n')
      const text = readFileSync(source, "utf8")
      assert.equal(text.split(from).length, 2, `${file}.blood has to say this once: ${from}`)
      writeFileSync(source, text.replace(from, () => to))
      const built = await start(blood, ["build", "--db", ".blood", "bundle.main", "--release", "-o", tool], work)
      assert.ok(!built.failed, built.stderr + built.stdout)
      if (!await wrong([tool], seed, 1000, `fault${i}`)) said.push(`${file}.blood: ${from} → ${to}`)
    }
  }))
  assert.deepEqual(said, [])
})
