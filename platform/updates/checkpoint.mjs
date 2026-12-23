// What a host's frame must prove before the updater trusts it, and the save taken from it.
// docs/preview-protocol.md lists the words.

const STATE_WORDS = 32
const HELD_CONTROL = 4
const HELD_POINTER = 5
const SUSPENDED = 10
const MAX_DRAWS = 1024
const MAX_WORD = 0xffffffff

/// A plain render that keeps the pause mode.
export const RENDER = Object.freeze({
  ticks: 0, op: 0, x: 0, y: 0, pointer: 0, expected: MAX_WORD, paused: 2, capture: 0,
})

/// A press or a suspension also lives in a device or a window, so a save cannot bring it back.
export const isSettled = ({ state }) => !state[HELD_CONTROL] && !state[HELD_POINTER] && !state[SUSPENDED]

/// Returns the frame if it is well formed, whatever its game is doing.
export function checkFrame(frame) {
  if (frame === null || typeof frame !== 'object') throw new Error('the host returned no frame')
  checkPose(frame)
  const { revision, hash, draws, command, activated } = frame
  if (typeof revision !== 'string') throw new Error('the frame has no revision')
  if (![hash, draws, command, activated].every(isWord)) throw new Error('the frame has an invalid result')
  if (draws < 1 || draws > MAX_DRAWS) throw new Error(`the frame has ${draws} draws, expected 1 to ${MAX_DRAWS}`)
  return frame
}

/// Returns the frame if `revision` drew it without acting, and it still shows `expected`, if any.
export function checkRender(frame, revision, expected = null) {
  checkFrame(frame)
  if (frame.revision !== revision) throw new Error(`the frame is from ${frame.revision}, expected ${revision}`)
  if (frame.activated) throw new Error('the game acted on a plain render')
  if (frame.command) throw new Error('the game has a pending command')
  if (!isSettled(frame)) throw new Error('the game is suspended or has a held press')
  if (expected && !samePose(frame, expected)) throw new Error('the game changed the save it was given')
  return frame
}

/// A copy, so nothing the host does later can change it.
export const saveOf = ({ state, paused }) => ({ state: [...state], paused })

/// Returns the save if a game may be restored from it.
export function checkSave(save) {
  if (save === null || typeof save !== 'object') throw new Error('the save is missing')
  checkPose(save)
  if (!isSettled(save)) throw new Error('the save is suspended or has a held press')
  return saveOf(save)
}

function checkPose({ state, paused }) {
  if (!Array.isArray(state) || state.length !== STATE_WORDS || !Array.from(state).every(isWord)) {
    throw new Error(`the state must be ${STATE_WORDS} unsigned words`)
  }
  if (!state[0]) throw new Error('the state has no schema') // all zeros would ask for a new game
  if (typeof paused !== 'boolean') throw new Error('the pause mode must be true or false')
}

const isWord = value => Number.isInteger(value) && value >= 0 && value <= MAX_WORD
export const samePose = (a, b) => a.paused === b.paused && a.state.every((word, i) => word === b.state[i])
