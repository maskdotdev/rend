// Independently replay the button schedule in the shipped Wasm module. Check the full game
// state and draw packets on each observed swap, including releases between simulation ticks.
import { readFileSync } from "node:fs"
import { createGameSync, frameHash } from "../../platform/web/game.mjs"

function verify(bytes, file) {
  const game = createGameSync(bytes, { sprites: true })
  const request = new Uint32Array(40)
  let frame, round = 0, count = 0
  function act(ticks, op = 0, contact = 0) {
    const at = contact ? [480, 270] : [0, 0]
    request.set([2, ticks, op, ...at, contact, 0xffffffff, 0])
    frame = game.frame(request)
    request.set(frame.subarray(0, 32), 8)
  }
  function tap(contact) { act(0, 1, contact); act(0, 2, contact) }
  try {
    act(0)
    for (const line of readFileSync(file, "utf8").trim().split("\n")) {
      const [kind, , number, tick, phase, score, jump, held, hash] = line.split(" ")
      if (kind === "jump") {
        if (+number !== round || +tick !== frame[1]) throw Error(`${file} misplaced jump`)
        tap(4)
      }
      if (kind !== "swap" || number === "0") continue
      if (+number !== round) {
        if (+number !== round + 1) throw Error(`${file} skipped a round`)
        round++
        act(0, 4)
        tap(3)
      }
      act(+tick - frame[1])
      if (frameHash(frame) !== +hash || +phase !== frame[6] || +score !== frame[2] ||
          +jump !== frame[11] || +held !== frame[5]) {
        throw Error(`${file} round ${round} tick ${tick} diverged. Expected ${frameHash(frame)}, saw ${hash}`)
      }
      count++
    }
    if (!count) throw Error(`${file} has no gameplay`)
    return count
  } finally {
    game.destroy()
  }
}

const [, , wasm, ...traces] = process.argv
const bytes = readFileSync(wasm)
console.log(JSON.stringify(traces.map(file => verify(bytes, file))))
