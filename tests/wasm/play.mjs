// Plays the module of a package in V8, as the independent reference for module_play.blood. The two loops have to stay the
// same. Every policy plays every seed, followed by a run of random input. Seed 1 also draws. The lines read
// "policy seed tick hash".
import { pictureMessage, usedWords } from "../../tools/pixels/machine.mjs"

const TICKS = 1200, MARK = 240, HOLD = 8 // a mark hashes the whole state, and a random input lasts HOLD ticks
const need = (passed, message) => { if (!passed) throw Error(message) }
const fold = (hash, word) => Math.imul(hash ^ word, 16777619) >>> 0

export function playModule(project, bytes, art, seeds) {
  const module = new WebAssembly.Module(bytes)
  need(WebAssembly.Module.imports(module).length === 0, "game.wasm must not import anything")
  const { exports: game } = new WebAssembly.Instance(module)
  game.__wasm_call_ctors()
  const { history, width, height, keys: valid, policies, typed } = project, area = width * height
  // A struct counts as one element. Its run waits for a press unless a script plays it.
  const words = project.words ?? game.rend_size() / 4, span = typed ? 1 : words, source = typed ? 3 : 0
  const sizes = [words, history, words, 16, (art?.length ?? 0) / 4, project.backdrop ? area : 0, project.frameWords ?? area]
  const at = sizes.map(size => game.blood_alloc(Math.max(size, 1) * 4, 16) >>> 0)
  need(at.every(pointer => pointer && pointer % 16 === 0), "game.wasm could not allocate its buffers")
  if (art) new Uint8Array(game.memory.buffer).set(art, at[4])
  const [r, h, p, o, a, wall, pixels] = at.map((pointer, i) => [pointer, sizes[i]])
  const session = [r[0], span, ...h, p[0], span]
  const view = ([pointer, size]) => new Uint32Array(game.memory.buffer, pointer, size)
  const must = (name, ...values) => {
    need(game["rend_" + name](...values.flat()) === 1, `rend_${name} refused seed ${seed}, policy ${policy}, tick ${tick}`)
  }
  const open = version => {
    for (const part of [r, h, p, o]) view(part).fill(0)
    return game.rend_open(seed, 0, version, 0, ...session, ...o) === 1
  }
  let seed = 1, policy = 0, tick = 0, version = project.tape.magic.length
  must("prepare", a, wall)
  const places = project.pictures && view(h).subarray(-project.pictures.places)
  const inbox = places && view(h).subarray(34 + project.messages.words)
  const lines = [`version ${version}`]
  for (policy = 0; policy <= policies.length; policy++) for (seed = 1; seed <= seeds; seed++) {
    tick = 0
    need(open(version), `rend_open refused seed ${seed}`)
    let hash = 2166136261, random = (seed * 8191 + policy) >>> 0 || 1, keys = 0, x = 0, y = 0
    for (tick = 1; tick <= TICKS; tick++) {
      if (policy < policies.length) keys = game.rend_agent(r[0], span, policy, ...h) >>> 0
      else if (tick % HOLD === 1) {
        for (const shift of [13, -17, 5]) random = (random ^ (shift > 0 ? random << shift : random >>> -shift)) >>> 0
        keys = random & valid
        x = random % width
        y = (random >>> 8) % height
      }
      if (places) view(h)[32] = pictureMessage(project.pictures.kind, places, inbox)?.length ?? 0
      must("advance", keys, x, y, source, session, o)
      const answer = view(o)
      need((answer[1] & ~valid) === 0 && (!(answer[0] & 512) || answer[4] + words <= history),
        `rend_advance returned invalid keys or a state outside its history at tick ${tick}`)
      for (let i = 0; i < 8; i++) hash = fold(hash, answer[i])
      if (tick % MARK) continue
      for (const part of [r, h]) for (const word of view(part)) hash = fold(hash, word)
      hash = fold(hash, game.rend_profile(r[0], span))
      if (seed === 1) {
        must("draw", session, a, wall, 256, pixels[0], project.frameSpan ?? pixels[1], o)
        const frame = view(pixels)
        if (project.presentation) {
          const used = usedWords(frame)
          need(frame[32] > 0 && used <= frame.length, "Invalid packet count")
          for (const word of frame.subarray(0, used)) hash = fold(hash, word)
        } else {
          for (const pixel of frame) hash = fold(hash, (pixel & 255) << 16 | pixel & 0xff00 | pixel >>> 16 & 255)
        }
      }
      lines.push(`${policy} ${seed} ${tick} ${hash}`)
    }
  }
  return lines
}
