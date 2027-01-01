// What `./rend pace` says about a game before any device shows it: how often its pictures paint their own screen, and with what.
// Pixels are what a graphics card pays for. A quad costs its whole rectangle, also where it is empty or something hides it later.
import { playtest } from "./agent.mjs"
import { machine, outlined } from "./machine.mjs"

const KINDS = ["solids", "sprites", "the backdrop", "glows", "rings", "ellipses", "letters", "round boxes"], MATERIALS = 128
const FIRST = 40, WORDS = 8, CLOCK = 1, COUNT = 32, LIGHTS = 33, WIDTH = 36, HEIGHT = 37 // in a list, as platform/web/quads.mjs has them
const SMOOTH = 16 // the first word a session puts out has it when a picture between two ticks makes sense
const MOMENTS = 24, WATCHED = 3600

/** Adds how many times a list paints its stage to `sums`, by kind of quad and by material. */
export function painted(list, sums = new Map()) {
  const width = list[WIDTH], height = list[HEIGHT], boxes = FIRST + (list[COUNT] + list[LIGHTS]) * WORDS
  for (let i = 0, at = FIRST; i < list[COUNT]; i++, at += WORDS) {
    const x = (list[at] << 8 >> 8) / 256, y = (list[at + 1] << 8 >> 8) / 256, kind = list[at + 7] & 255, box = list[at + 6] >>> 24
    const w = (list[at + 2] & 65535 | list[at] >>> 24 << 16) / 128, h = (list[at + 2] >>> 16 | list[at + 1] >>> 24 << 16) / 128
    let area = w * h
    if (!(list[at + 7] >>> 16)) { // what is turned counts whole
      const [left, top, right, bottom] = box ? Array.from(list.subarray(boxes + 4 * box - 4, boxes + 4 * box), n => n / 256) : [0, 0, width, height]
      area = Math.max(0, Math.min(right, width, x + w / 2) - Math.max(left, 0, x - w / 2)) * Math.max(0, Math.min(bottom, height, y + h / 2) - Math.max(top, 0, y - h / 2))
    }
    const name = kind < MATERIALS ? KINDS[kind] : `material ${kind - MATERIALS}`
    sums.set(name, (sums.get(name) ?? 0) + area / width / height)
  }
  return sums
}

/** `count` moments at equal distances, the start and the end among them. */
export const spread = (length, count) => [...new Set(Array.from({ length: count }, (_, i) => Math.round(i * length / (count - 1))))]

/** Plays a recording, or the first minute of the game's own bot, and looks at moments all over it. Only a game with quads has
 *  such lists. */
export async function survey(project, tape) {
  if (!project.presentation?.quads) return null
  const bytes = tape ?? playtest(await machine(project), { limit: WATCHED }).bytes
  // Only a whole session decides whether a picture between two ticks makes sense.
  const world = await machine(project, true, true), run = world.codec.openTape(bytes), wanted = new Set(spread(run.length, MOMENTS)), sums = new Map()
  let jumps = 0, seen = 0, rests = 0, plain = project.presentation.outlines !== false // whether it pays for outlines and shows none
  world.reset(run.seed, run.profile, run.version, run.first)
  for (let tick = 0; tick < run.length; tick++) {
    const [keys, x, y, batch] = run.at(tick)
    world.tick(keys, x, y, batch, false)
    if (!wanted.has(tick + 1)) continue
    const end = world.frame(256).slice()
    seen++
    painted(end, sums)
    plain &&= !outlined(end)
    const moves = world.frame(128).some((word, i) => word !== end[i] && i !== CLOCK)
    if (!moves) rests++
    else if (!(world.output[0] & SMOOTH)) jumps++
  }
  // A short timing window might never reach the divergence. Check the complete
  // recording here while the survey already has its last world.
  if (tape && world.codec.worldHash(world.s) !== run.finalHash) throw Error("Replay diverged from the recorded state.")
  const parts = [...sums].map(([name, sum]) => [name, sum / seen]).sort((a, b) => b[1] - a[1])
  return { times: parts.reduce((sum, [, times]) => sum + times, 0), parts, jumps: jumps / seen, rests: rests / seen, plain }
}

export const explain = ({ times, parts, jumps, rests, plain }) => [
  `Its pictures paint their screen ${times.toFixed(1)} times over: ${parts.filter(([, times], i) => i < 8 && times >= 0.01).map(([name, times]) => `${name} ${times.toFixed(2)}`).join(", ")}`,
  `At ${Math.round(100 * rests)}% of the moments nothing moved between two ticks, so the graphics card of a browser could rest.`,
  ...(plain ? ["No sprite had an outline. If none ever has, `\"outlines\": false` in presentation makes every sprite and letter cheaper."] : []),
  ...(jumps > 0.5 ? ["Things move between two ticks, and a fast display does not show it, because the scene of `describe` has no action or a clock that does not grow by one with every tick."] : [])].join("\n")
