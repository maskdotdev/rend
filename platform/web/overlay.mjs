// The words and the buttons over the picture. The clock, the input and the session stay in pixels.mjs.
// Neither half needs the other, and a page imports only what its game uses.
const NAMES = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓" }

/** Calls `begin` once, now on a touch screen and otherwise at the first finger. */
function onTouch(begin) {
  if (matchMedia("(any-pointer: coarse)").matches) return begin()
  // A frame may report no coarse pointer. Listen until the first finger actually touches it.
  const observe = event => {
    if (event.pointerType !== "touch") return
    window.removeEventListener("pointerdown", observe, true)
    begin()
  }
  window.addEventListener("pointerdown", observe, true)
}

/** Says how to start, go on, play again or take over, for a finger or for the keyboard. */
export function createHints({ display, description, controls, bindings }) {
  const note = document.getElementById("note")
  let touch = false, told
  onTouch(() => { touch = true; told = undefined })

  const main = Object.keys(bindings).find(code => bindings[code] === controls.primary) ?? Object.keys(bindings)[0]
  const how = () => touch || !main ? "Tap" : "Press " + (NAMES[main] ?? main.replace(/^(Key|Digit)/, ""))
  const words = {
    // The description may name keys, and the buttons on a touch screen carry their own names.
    start: () => [display, ...(touch ? [] : [description]), `${how()} to start`].join("\n"),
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
  }
}

/** Puts a game's buttons on a touch screen. `buttons` comes from createButtons in buttons.mjs and hears every finger. */
export function createPads({ buttons: labels, controls }, buttons) {
  const pads = document.getElementById("pads")
  // Directions go left and actions right. One kind alone is split between both thumbs.
  const names = Object.keys(labels), actions = names.filter(name => /ary$/.test(name))
  const ways = names.filter(name => !actions.includes(name))
  const half = list => [list.slice(0, Math.ceil(list.length / 2)), list.slice(Math.ceil(list.length / 2))]
  for (const side of ways.length && actions.length ? [ways, actions] : half(names)) {
    const group = document.createElement("div")
    for (const name of side) {
      const button = document.createElement("button")
      button.textContent = labels[name]
      button.id = "pad-" + name
      button.tabIndex = -1
      buttons.touch(button, () => controls[name])
      group.append(button)
    }
    pads.append(group)
  }
  onTouch(() => { pads.hidden = false })
}
