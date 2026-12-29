// Uses every part of JavaScript that the bundler reads. check.mjs runs it as it is and bundled, and both have to say
// the same. Lines with odd spaces or useless parentheses are here on purpose.
import "./first.mjs"
import plain, { counter, raise, renamed as other, "a text" as texted } from "./values.mjs"
import * as all from "./values.mjs"
import * as whole from "./again.mjs"
import { deep, plain as again, space } from "./again.mjs"
import { even } from "./circle.mjs"
import Shape, { Square } from "./shapes.mjs"
import run from "./nameless.mjs"
export { counter as seen, say as default, all, plain as "two words" }
export * from "./shapes.mjs"
export * from "./again.mjs"
export * as group from "./circle.mjs"
export const LAST = 9, [FROM, { to: TO = 4 }] = [1, {}]
export function said() { return lines.length }

const lines = []
function say(name, ...values) {
  lines.push(name)
  console.log(name, ...values.map(show))
}
function show(value) {
  if (typeof value === "function") return "function"
  if (typeof value === "bigint") return value + "n"
  if (Object.is(value, -0)) return "-0"
  if (value === undefined) return "undefined"
  if (value instanceof RegExp) return String(value)
  if (value instanceof Map || value instanceof Set) return JSON.stringify([...value])
  return typeof value === "number" ? String(value) : JSON.stringify(value)
}
const thrown = f => { try { f(); return "nothing" } catch (e) { return e.constructor.name } }

// ---- Numbers and texts ----
say("numbers", 0, 1000, 1200, 1_000_000, 0xff, 0XFFFF, 0b101, 0o17, .5, 0.5, 5., 1.50, 0.001, 0.00015, 0.0001, 1e3, 1E-7, 2.5e10, 123456789012, 9007199254740991, 0xffffffff, 0x1fffffffffffff)
say("bigs", 10n, 0xffn, 1_000n, -5n, 2n ** 64n)
say("folded", 1 + 2, 7 - 9, 3 * 4, 1 << 4, 1 << 31, -0, 0 * -1, -5, - -5, 5 - -5, 5 - - -5, +-+5, 1 / 3, 10 % 4, -7 % 3, 2 ** 3 ** 2, (-2) ** 2, (2 ** 3) ** 2, ~5, 5 & 3 | 8 ^ 1)
say("members of numbers", 5..toFixed(1), 5.0.toFixed(2), (5).toFixed(3), 1.5.toFixed(0), 1e3.toFixed(), 0xff.toString(16), (-5).toFixed(1))
say("texts", "a", 'b', 'it"s', "it's", 'a\nb', "\u{1F600}\x41".length > 0 ? 1 : 0, "a" + "b", 'c' + "d" + 1 + 2, 1 + 2 + "e", "tab\tend", '\
joined')
const five = 5, word = "word", flag = true, off = false, empty = null, gone = undefined
say("constants", five, word, flag, off, empty, gone, `${five} ${word} ${flag} ${off} ${empty} ${gone}`, five + five, word + word, !flag, !five, !!word)
say("templates", ``, `a`, `a${1}b`, `${"$"}{x}`, `$${"{x}"}`, `\`${five}\``, `"${word}"`, `line
two ${five}`, `a${`b${`c${five}`}`}`, `${{ a: 1 }.a}`, `${[1, 2].map(x => `<${x}>`).join("")}`)
const tag = (parts, ...values) => [parts.raw, parts.length, values]
say("tagged", tag`a${five}b\n${word}`, tag`${1}${2}`, tag``, String.raw`\n${five}\u`, ({ tag }).tag`x${1}`)

// ---- Signs ----
const a = 3, b = 4, zero = 0, nan = NaN
say("order", a + b * 2, (a + b) * 2, a - (b - 1), a - b - 1, a / (b / 2), a * (b % 3), (a, b), a + +b, a - -b, a + + +b, (a & b) == 0, a & b == 0, !(a == b), !(a < b), -(a + b), typeof (a + b), typeof a + b)
let i = 1
say("updates", i++, ++i, i--, --i, i++ + ++i, i++ - --i, a + ++i, a - --i, -i, - -i, i)
say("logic", a && b, a || b, zero || b, zero ?? b, null ?? b, (null || undefined) ?? "none", null ?? (a && b), (a ?? b) || zero, a && (b || zero), (a && b) || zero, a || b && zero, !(a && zero), !a && zero, !(a || zero) || 1)
say("choose", a ? b ? 1 : 2 : 3, a ? 1 : b ? 2 : 3, (a ? 0 : 1) ? 2 : 3, a > 1 ? (i = 9, i) : 0, !a ? 1 : 2, a != 3 ? 1 : 2)
say("compare", a < b, a <= b, a > b, a >= b, a === 3, a !== 3, a == "3", a != "3", "a" in { a: 1 }, [] instanceof Array, !("b" in { a: 1 }), !([] instanceof Map), nan === nan, !(nan < 1), null == undefined, null === undefined, 1 === "1")
say("opposites", !(i === String(i)), !(i !== String(i)), !(i == String(i)), !(i != String(i)), !(i < nan), !(i >= nan), !(i && zero), !!i === true)
say("shifts", a << b, -a >> 1, -a >>> 28, a << b + 1, (a << b) + 1, 1 << 2 << 3, 256 >> 2 >> 1)
say("void", void 0, void a, typeof missing, typeof undefined, delete { a: 1 }.a)
let w = 10
w += 5; w -= 3; w *= 2; w /= 4; w **= 2; w %= 7; w <<= 3; w >>= 1; w |= 1; w &= 7; w ^= 2; w >>>= 0
let q = null, r = 0, s = 1
q ??= 7; r ||= 8; s &&= 9
say("assigns", w, q, r, s, (w = 3) + 1, w)
let x = 1, y = 2;
[x, y] = [y, x]
let held = {};
({ x, y: held.y, z: held["z"] = 5, ...held.rest } = { x: 7, y: 8, k: 1, l: 2 })
say("patterns", x, y, held);
[held.a, , [held.b = 3], ...held.c] = [1, 2, [], 4, 5]
say("more patterns", held)

// ---- Objects and arrays ----
const key = "made", name = "shorthand"
const object = {
  name, five, "quoted": 1, "with-dash": 2, 3: 3, 0x10: 4, 1e3: 5, .5: 6, [key]: 7, ["fixed"]: 8, [`t${five}`]: 9, get: 10, set: 11, async: 12, static: 13,
  method() { return this.name }, "text method"() { return 1 }, [key + "2"]() { return 2 }, 7() { return 3 }, async later() { return 4 }, *many() { yield 1; yield* [2, 3] },
  async *slowly() { yield 1 }, get now() { return this.five + 1 }, set now(v) { this.five = v }, get [key + "3"]() { return 5 }, if: 14, new: 15, "constructor": 16,
  arrow: () => name, async async() { }, get get() { return 1 }, "__proto__x": 1
}
object.now = 20
say("object", object, object.method(), object["text method"](), object.made2(), object[7](), [...object.many()], object.now, object["now"], object["with-dash"], object.if, object.arrow())
say("prototype", Object.getPrototypeOf({ __proto__: null }), Object.keys({ ["__proto__"]: 1 }), Object.getPrototypeOf({ "__proto__": null }))
say("arrays", [1, , 2].length, [, ,].length, [1, 2,].length, [,].length, [...[1, 2], ...new Set([3])], [[]], [{}])
say("spread", { ...object, name: 1 }.name, Math.max(...[1, 5, 2], 3), new Array(...[1, 2]).length)
const nothing = null, some = { deep: { list: [1, 2], call() { return this.list } }, f: () => 6 }
say("optional", nothing?.a, nothing?.a.b.c(), nothing?.[0], nothing?.(), some?.deep?.list[1], some.deep?.call(), some.g?.(), some.g?.().x, some.deep?.["list"]?.[0], some?.f(), five?.5:1)
say("ended chains", thrown(() => (nothing?.a).b), thrown(() => nothing?.a.b), (some?.deep).list, thrown(() => (nothing?.f)()), delete some?.deep?.nothing)
const lost = { me: 1, who() { return this === undefined ? "nobody" : "me" } }
say("callee", lost.who(), (0, lost.who)(), (lost.who)(), (flag && lost.who)(), (flag ? lost.who : 0)(), lost?.who(), (lost?.who)(), (1, lost).who())

// ---- Functions ----
function defaults(a, b = a + 1, { c = b + 1, d: { e = 5 } = {} } = {}, [f, g = 7] = [], ...rest) { return [a, b, c, e, f, g, rest] }
say("parameters", defaults(1), defaults(1, 2, { c: 3, d: { e: 4 } }, [5, 6], 7, 8), defaults.length, (function () { return arguments.length })(1, 2, 3))
const named = function inner(n) { return n ? n * inner(n - 1) : 1 }
const unnamed = function unused() { return 1 }
say("recursion", named(5), unnamed(), (function deepest(n) { return n ? deepest(n - 1) : "end" })(3))
const arrows = [x => x, (x) => { return x + 1 }, (x, y) => x + y, () => ({}), () => ({ a: 1 }).a, () => [], ({ a }) => a, ([a]) => a, (...all) => all, x => y => x + y, (x = 1) => x, async x => x, async () => 1, async (x, y) => x, () => { }, x => { x }, x => (x, 1), x => x ? 1 : 2, x => void x]
say("arrows", ...arrows.map((f, i) => i === 9 ? f(1)(2) : i === 6 ? f({ a: 6 }) : i === 7 ? f([7]) : i > 10 && i < 14 ? 0 : f(1, 2)))
say("called at once", (() => 1)(), (function () { return 2 })(), (() => { return 3 })(), new (class { v = 4 })().v, new class { v = 5 }().v, (x => x)(6), !function () { return 0 }())
function hoisted() { return later(); function later() { return typeof v; var v = 1 } }
say("hoisted", hoisted(), before(), typeof assigned); var assigned = 1
function before() { return "before" }
function returns(n) {
  if (n === 0) return
  if (n === 1) { return 1 } else if (n === 2) { return 2 }
  else { if (n === 3) return 3; n++ }
  if (!n) return "never"; else n--
  if (n === 5) { say("five"); return "five" }
  while (n > 10) { if (n === 12) return "twelve"; n-- }
  return n > 8 ? (n === 9 ? "nine" : "ten") : `other ${n}`
  say("not here")
}
say("returns", ...[0, 1, 2, 3, 4, 5, 9, 10, 15].map(returns))
let log = []
const did = n => (log.push(n), n)
function ends(n) { if (n) { did(1); return } did(2) }
function ends2(n) { if (!n) return; did(3) }
function ends3(n) { did(4); if (n) { did(5) } else did(6); return }
function ends4(n) { if (n) return did(7); did(8); throw did(9) }
for (const n of [0, 1]) { ends(n); ends2(n); ends3(n); try { ends4(n) } catch (e) { did(e) } }
if (did(0)) did(10); else if (did(11)) { did(12); did(13) } else { did(14) }
if (did(1)) if (did(0)) did(15); else did(16)
if (did(1)) { if (did(0)) did(17) } else did(18)
if (did(0)); else did(19)
if (did(20)) { }
if (true) did(21); else did(22)
if (false) { did(23) } else { did(24) }
if (!did(0)) did(25)
if (!did(0)) { did(26) } else { did(27) }
if (did(1) || did(2)) { log.push("or") }
if (!(did(1) && did(0))) { log.push("not and") }
did(28), did(29)
false && did(30); true && did(31); true || did(32); false || did(33); null ?? did(34); 0 ?? did(35)
say("flow", log)

// ---- Loops ----
const seen = []
for (let i = 0; i < 3; i++) seen.push(i)
for (let i = 0, j = 5; i < j; i++, j--) { if (i === 1) continue; seen.push(i * j) }
for (var k = 0; k < 2; k++);
for (; ;) { if (k++ > 4) break }
for (const x of [1, 2]) { seen.push(() => x) }
for (const [x, { y }] of [[1, { y: 2 }]]) seen.push(x + y)
for (const key in { a: 1, b: 2 }) seen.push(key)
for (held.z of [7]) seen.push(held.z)
for (k in { last: 1 }) { }
for (const f = ("a" in { a: 1 }) ? 1 : 2; ;) { seen.push(f); break }
for (let f = ("b" in { a: 1 }); !f; f = true) seen.push(f)
for (const f = () => { return "a" in { a: 1 } }; ;) { seen.push(f()); break }
let n = 0
while (n < 3) n++
do n++; while (n < 6)
do { n++; if (n === 8) continue; n++ } while (n < 12)
outer: for (const a of [1, 2, 3]) { for (const b of [1, 2, 3]) { if (b === 2) continue outer; if (a === 3) break outer; seen.push([a, b]) } }
block: { if (n) break block; seen.push("never") }
const closures = []
for (let i = 0; i < 3; i++) closures.push(() => i)
for (const round of [1, 2]) { let fresh; closures.push(fresh); fresh = round; let known = undefined; closures.push(known); known = round }
say("loops", ...seen.map(x => typeof x === "function" ? x() : x), k, n, closures.map(f => f?.()))
function pick(v) {
  switch (v) {
    case 0: return "zero"
    case 1:
    case 2: { const v = "small"; return v }
    case "a": v += "!"
    default: v += "?"; break
    case five: v = "five"; break
    case 6: { v = "six" } break
    case 7: let shared = 7; v = shared; break
  }
  return v
}
say("switch", ...[0, 1, 2, "a", 5, 6, 7, 8].map(pick))
switch (five) { }
switch (did(1)) { default: }
function guarded(n) {
  const steps = []
  try { steps.push("try"); if (n === 1) throw new Error("one"); if (n === 2) return steps } catch ({ message }) { steps.push(message) } finally { steps.push("finally") }
  try { if (n === 3) throw 3 } catch { steps.push("caught") }
  try { if (n === 4) throw 4 } catch (unused) { steps.push("four") }
  try { try { throw 5 } finally { steps.push("inner") } } catch (e) { steps.push(e) }
  return steps
}
say("try", ...[0, 1, 2, 3, 4].map(guarded))

// ---- Classes ----
class Base {
  #hidden = 1
  static #count = 0
  static made = 5
  static { this.block = this.made + 1; var inside = 1; Base.#count += inside }
  open = 2; "quoted field" = 3; [key] = 4
  bare
  static get = 1
  constructor(v) { this.v = v; Base.#count++ }
  get hidden() { return this.#hidden }
  set hidden(v) { this.#hidden = v }
  static count() { return Base.#count }
  #secret() { return "secret" + this.#hidden }
  tell() { return this.#secret() }
  has(o) { return #hidden in o }
  static async later() { return 1 }
  *[Symbol.iterator]() { yield this.open; yield this.v }
  get() { return "get" }
  async() { return "async" }
}
class Child extends Base {
  constructor(...all) { super(...all); this.target = new.target === Child }
  tell() { return "child " + super.tell() + super.hidden }
  arrow = () => this.v
}
const Late = class Own { static self() { return Own === Late } }
const one = new Base(1), two = new Child("two")
one.hidden = 9
say("classes", one, two, one.hidden, one.tell(), two.tell(), Base.count(), Base.made, Base.block, one.has(two), one.has({}), [...one], one.get(), one.async(), two.arrow(), Late.self(), two instanceof Base, Base.get)
say("made classes", new (class extends (flag ? Base : Object) { })(3).v, new Shape(2).area(), new Square(3).area(), new Square(4).toString(), Shape.name.length > 0)
const things = { Thing: class { constructor(v) { this.v = v } }, make() { return this.Thing } }
say("new", new things.Thing(1).v, new (things.make())(2).v, new (things.make()), new Map, new Map().size, (new Map).size, new Date(0).getTime(), new things["Thing"](3).v)

// ---- Patterns, comments, spaces and lines ----
let ten = 3
say("regex", /a\/b[/\]]+/gi, /[/]/.test("/"), "a/b/c".split(/\//), 10 / 2 / 5, ten++ / 2 / 1, [/=/], (1) / 2, "x".replace(/x/, "$&$&"), /\u{61}/u.test("a"))
say("html", a < !--i, i-- > 0, 1)
var c = 1, d = c
/ 2 / 1
const joined = d
+ 1
say("lines", d, joined)
const f2 = function () { return "called" }
;(f2)()
i = 1
++i
say("no semicolon", i, (() => { return
  5 })())
if (a) /* one */ { /* two */ } // three
/* A comment in front */ say("not dropped", 1) /* a comment
over two lines */ say("after a comment", 2)

// ---- Values that wait ----
async function wait(n) { const v = await n; await null; return v * await 2 }
async function* slow() { for (const x of [1, 2]) yield x }
function* gen() { const got = yield 1; yield got; yield; yield* [3]; return 4 }
const g = gen()
say("generators", g.next(), g.next("got"), g.next(), g.next(), g.next(), g.next())
const collected = []
for await (const x of slow()) collected.push(x)
for await (const x of object.slowly()) collected.push(x)
say("await", await wait(3), (await wait(1)) ** 2, await Promise.all([1, wait(2)]), collected, -(await wait(1)), (await object.later()).toFixed(1), await (async () => { await 0; return 7 })(), await arrows[11](8))
const lazy = await import("data:text/javascript,export default 5")
say("import()", lazy.default)

// ---- Other modules ----
raise()
raise()
say("modules", plain, counter, other, texted, again === plain, deep, space.counter, all.counter, all.default === plain, even(10), even(7), run(), all.missing)
say("whole modules", Object.keys(whole), whole.counter, whole["counter"], Object.keys(space).length)
say("meta", typeof import.meta.url)
debugger
const unused1 = 1, unused2 = () => { "unused" }, { p: used } = { p: "used", q: 2 }
class Unused { static x = 1 }
function unused3() { return unused2() }
const effect = say("an unused value with an effect", 1)
const unused4 = "never " + "shown", unused5 = `${unused4} at all ${unused1}`, unused6 = unused5 + unused4
const loud = { toString() { say("asked for its text"); return "" } }, asked1 = loud + "joined", asked2 = `${loud}`
const pure = /* @__PURE__ */ unused2(), made = new Map([[1, 2]])
say("used", used, "the end")
