// The words and the buttons over the picture. The clock, the input and the session stay in pixels.mjs.
import { createButtons } from "./buttons.mjs"

const NAMES = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓" }

/** `press(keys)` hears the keys held on screen after every change. */
export function createOverlay({ project, press }) {
  const { controls, bindings } = project
  // Buttons on the screen. Directions go left and actions right. One kind alone is split between both thumbs.
  const pads = document.getElementById("pads"), note = document.getElementById("note")
  const buttons = createButtons({ keys: {}, change: press })
  const names = Object.keys(project.buttons ?? {}), actions = names.filter(name => /ary$/.test(name))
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

  return {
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
  }
}
