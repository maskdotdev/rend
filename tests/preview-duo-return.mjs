// What the preview service gives a two-player hunt so that it can return after an edit.
// The queue, the reloads and the targets are real. Builds, windows and the hunt are fakes.
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { registerHooks } from "node:module"
import test from "node:test"
import { Target } from "../tools/preview/targets.mjs"

const tools = new URL("../tools/preview/", import.meta.url).href
const fakes = globalThis.returnFakes = {}
const fake = (...names) => "data:text/javascript," + encodeURIComponent(
  names.map(name => `export const ${name} = (...args) => returnFakes.${name}(...args)`).join("\n"))
const replaced = {
  "node:fs": fake("watch"),
  "./build.mjs": fake("createBuilder", "buildDesktop"),
  "./objects.mjs": fake("createPruner"),
  "./replay.mjs": fake("replay"),
  "./targets.mjs": fake("openBrowser", "openDesktop", "windowsCommand"),
  "../../examples/fractara/preview.mjs": fake("prepare"),
}
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === tools + "preview.mjs" && Object.hasOwn(replaced, specifier)) {
      return { url: replaced[specifier], format: "module", shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { preview } = await import(tools + "preview.mjs")

const manifest = digit => ({ revision: digit.repeat(16), game: digit.repeat(16) })
const ORIGINAL = manifest("a"), EDITED = manifest("b"), LATER = manifest("c")

/** Shows whatever it last loaded. `refuse` may reject a load. */
function host(name) {
  const self = { loads: [], notices: [], refuse: () => false }
  self.target = new Target(name, message => {
    if (message.type === "notice") self.notices.push(message.error)
    if (message.type !== "load") return
    self.loads.push(message.revision)
    const reply = self.refuse(message.revision)
      ? { type: "rejected", id: message.id, error: "restart required" }
      : { type: "frame", id: message.id, revision: message.revision, paused: true, state: Array(32).fill(0),
        hash: 1, draws: 1, activated: 0, command: 0 }
    queueMicrotask(() => self.target.receive(reply))
  }, () => {})
  return self
}

async function running(t) {
  t.mock.method(console, "error", () => {})
  const s = { native: host("native"), web: host("web"), next: ORIGINAL, pruned: [], needed: [], world: async () => ({ ok: true }) }
  Object.assign(fakes, {
    watch: () => Object.assign(new EventEmitter(), { close() {} }),
    createBuilder: () => async () => { if (s.next instanceof Error) throw s.next; return s.next },
    buildDesktop: async () => "desktop",
    createPruner: () => manifests => { s.pruned.push(manifests.map(({ revision }) => revision)) },
    replay: async () => {},
    openDesktop: async () => s.native.target,
    openBrowser: () => s.web.target,
    prepare: async ({ load }) => {
      s.load = load
      return { attach() {}, close: async () => {}, neededBuilds: () => s.needed, world: (...args) => s.world(...args) }
    },
  })
  s.app = preview({ root: "/root", dir: "/objects", targets: ["native", "web"], paused: true, url: "http://x",
    game: "fractara", duo: true })
  t.after(() => s.app.close())
  s.reload = next => {
    s.next = next
    return s.app.request({ op: "reload" })
  }
  await s.app.start()
  s.app.join(new EventEmitter())
  await s.app.request({ op: "worlds" }) // The queue has finished the join.
  return s
}

test("a world command gets the whole active build", async t => {
  const s = await running(t)
  await s.reload(EDITED)
  const seen = []
  s.world = async (...args) => { seen.push(args) }
  await s.app.request({ op: "return" })
  assert.deepEqual(seen, [["return", EDITED]])
})

test("cleaning up spares the build that a return needs", async t => {
  const s = await running(t)
  s.needed = [ORIGINAL]
  await s.reload(EDITED)
  await s.reload(LATER)
  assert.deepEqual(s.pruned.at(-1), [LATER.revision, LATER.revision, ORIGINAL.revision])
  s.needed = []
  await s.reload(LATER)
  assert.deepEqual(s.pruned.at(-1), [LATER.revision, LATER.revision])
})

test("a client left in doubt by a return is loaded again and keeps its files", async t => {
  const s = await running(t)
  await s.reload(EDITED)
  s.web.refuse = revision => revision === ORIGINAL.revision
  s.world = () => s.load(s.web.target, ORIGINAL)
  await assert.rejects(s.app.request({ op: "return" }), /restart required/)
  const { length } = s.pruned
  s.web.refuse = () => true
  await s.reload(EDITED)
  assert.equal(s.pruned.length, length, "files were removed while a client was in doubt")

  s.web.refuse = () => false
  s.web.loads.length = s.native.loads.length = 0
  assert.equal((await s.reload(EDITED)).error, null)
  assert.deepEqual([s.web.loads, s.native.loads], [[EDITED.revision], []])
  assert.equal(s.pruned.length, length + 1)
})

test("a broken edit stays on the page after a return", async t => {
  const s = await running(t)
  await s.reload(Error("syntax error"))
  s.web.notices.length = 0
  s.world = async () => {
    for (const { target } of [s.native, s.web]) await s.load(target, ORIGINAL)
    return { ok: true }
  }
  await s.app.request({ op: "return" })
  assert.deepEqual([s.web.notices, s.native.notices], [["syntax error"], []])
})
