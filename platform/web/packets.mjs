// What pixels.mjs needs to show a game with a typed world: the WebGL 2 picture, the buttons on a touch screen,
// the words over the picture and the sounds. The clock, the input, the recording and the session stay there.
import { createRenderer, decodePicture } from "./renderer.mjs"
import { createButtons } from "./buttons.mjs"

const MATERIAL = [0, 1, 1, 0] // water, glow, exposure, hue
const MOST = 1920 // pixels on the longer side of the canvas
const NAMES = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓" }

// What the renderer needs from a page that carries its own files. Any uniform and any picture may be missing.
const profile = stage => ({ stage, assets: ["vert", "frag", "lake", "atlas"], uniforms: [], optional: ["uLake", "uAtlas", "uTime", "uMaterial"],
  expected: "sampler2D uLake, sampler2D uAtlas, float uTime, vec4 uMaterial",
  // Shader text is ready. The tool that packed the pictures has checked their kind.
  async load(names, files, _, most) {
    return Object.fromEntries(await Promise.all(names.map(async name => {
      if (typeof files[name] === "string") return [name, files[name]]
      const image = await decodePicture(name, files[name], files[name][0] === 0x52 ? "image/webp" : "image/png")
      const width = image.naturalWidth ?? image.width, height = image.naturalHeight ?? image.height
      if (width > most || height > most) throw Error(`${name} is ${width}x${height}, over ${most} on a side`)
      return [name, { image, width, height }]
    })))
  } })

/** Takes apart the block that tools/pixels/media.mjs packs. */
export function openMedia(raw) {
  const start = 4 + new DataView(raw.buffer, raw.byteOffset).getUint32(0, true), files = {}
  let at = start
  for (const [name, size] of JSON.parse(new TextDecoder().decode(raw.subarray(4, start)))) {
    const bytes = raw.subarray(at, at += size)
    files[name] = /^(vert|frag)$/.test(name) ? new TextDecoder().decode(bytes) : bytes
  }
  return files
}

/**
 * `press(keys)` hears the keys held on screen after every change. `redraw()` asks for another frame and `lost()`
 * reports that the picture is gone for now. `sounds` is the game's table, with `createSound` to play it.
 */
export function createStage({ canvas, project, press, redraw, lost, fail, sounds, createSound }) {
  const { width, height, controls, bindings, reads } = project
  let renderer, files, ready = false
  try { renderer = createRenderer(canvas, { own: profile([width, height]) }) } catch {
    throw Object.assign(Error(`${project.display} needs WebGL 2, which this browser does not offer. ` +
      "Turn on hardware acceleration in its settings, or try a current version of another browser."), { plain: true })
  }

  /** Decodes and compiles everything. The picture only changes with `commit`. */
  async function prepare(raw) {
    const next = openMedia(raw), revision = await renderer.prepare({ urls: next, material: MATERIAL })
    return { abort: revision.abort, commit() { revision.commit(); files = raw; ready = true } }
  }

  canvas.addEventListener("webglcontextlost", () => { ready = false; lost() })
  canvas.addEventListener("webglcontextrestored", () => {
    prepare(files).then(revision => { revision.commit(); redraw() }).catch(fail)
  })
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    const scale = Math.min(window.devicePixelRatio || 1, MOST / Math.max(w, h))
    const size = [Math.round(w * scale), Math.round(h * scale)]
    if (size[0] === canvas.width && size[1] === canvas.height) return
    ;[canvas.width, canvas.height] = size
    redraw()
  }).observe(canvas)

  // Buttons on the screen. Directions go left and actions right. One kind alone is split between both thumbs.
  const pads = document.getElementById("pads"), note = document.getElementById("note")
  const buttons = createButtons({ keys: {}, change: press })
  const names = Object.keys(project.buttons), actions = names.filter(name => /ary$/.test(name))
  const ways = names.filter(name => !actions.includes(name))
  const half = list => [list.slice(0, Math.ceil(list.length / 2)), list.slice(Math.ceil(list.length / 2))]
  for (const side of ways.length && actions.length ? [ways, actions] : half(names)) {
    const group = document.createElement("div")
    for (const name of side) {
      const button = document.createElement("button")
      button.textContent = project.buttons[name]
      button.id = "pad-" + name
      button.tabIndex = -1
      buttons.touch(button, () => controls[name])
      group.append(button)
    }
    pads.append(group)
  }
  let touch = false, told
  const fingers = () => { touch = true; told = undefined; pads.hidden = !names.length }
  if (matchMedia("(any-pointer: coarse)").matches) fingers()
  // Some browsers report no coarse pointer inside a frame, so the first finger brings the buttons too.
  addEventListener("pointerdown", event => { if (!touch && event.pointerType === "touch") fingers() }, true)

  const main = Object.keys(bindings).find(code => bindings[code] === controls.primary) ?? Object.keys(bindings)[0]
  const how = () => touch || !main ? "Tap" : "Press " + (NAMES[main] ?? main.replace(/^(Key|Digit)/, ""))
  const words = {
    // The description may name keys, and the buttons on a touch screen carry their own names.
    start: () => [project.display, ...(touch ? [] : [project.description]), `${how()} to start`].join("\n"),
    rest: () => `Paused\n${how()} to go on`,
    won: () => `You made it\n${how()} to play again`,
    lost: () => `The run is over\n${how()} to play again`,
    replay: () => `Replay. ${how()} to take over`,
  }

  let sound, opening
  if (sounds) sound = createSound({ ...sounds, load: async name => openMedia(files)["sound/" + name].slice().buffer })

  return {
    prepare,
    /** Draws the words of one frame. */
    draw(frame) { if (ready) renderer.draw(frame) },
    /** Shows one of the texts above, or nothing. */
    tell(state) {
      if (state === told) return
      told = state
      note.hidden = !state
      if (!state) return
      note.className = state === "replay" ? "small" : ""
      note.textContent = words[state]()
    },
    release: () => buttons.clear(true),
    // Browsers only start sound from a gesture. A device without sound must not stop the game.
    unlock() { opening ??= sound?.toggle().catch(() => {}) },
    mute() { if (sound && opening) opening = opening.then(() => sound.toggle()).catch(() => {}) },
    /** Plays the events of one tick, as engine/src/events.blood packs them. */
    hear(low, high) {
      if (!sound) return
      for (const word of [low, high]) for (let bits = word; bits; bits >>>= 8) sound.play((bits & 255) >> 3, bits & 7)
    },
    /** Moves the sounds that never stop, or fades them out. `run` holds the words of the world. */
    follow(run, playing) {
      if (!sound?.on || !sounds.voice) return
      if (!playing) return sound.hush()
      const view = { uint32_t: run, int32_t: new Int32Array(run.buffer, run.byteOffset, run.length), float: new Float32Array(run.buffer, run.byteOffset, run.length) }
      sound.follow(Object.fromEntries(Object.entries(reads).map(([name, [at, type]]) => [name, view[type][at]])))
    },
  }
}
