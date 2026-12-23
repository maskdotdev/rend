// A bounded trail of actual presentations. Between them, the fixed-step clock
// can be recovered from the tick difference. Never invent a missing input.
const MAX_STEPS = 2048
const MAX_TICKS = 72000
const MAX_IDLE = 7200

const checkpoint = ({ state, paused, hash, draws, command, activated }) =>
  ({ state, paused, hash, draws, command, activated })

const word = x => Number.isInteger(x) && x >= 0 && x <= 0xffffffff
function valid(call) {
  return Array.isArray(call) && call.length === 6 && call.every(word) &&
    call[0] <= 8 && call[1] <= 10 && call[5] <= 1
}

export class History {
  #revision
  #initial
  #steps = []
  #boundary

  #start(frame, boundary) {
    this.#initial = checkpoint(frame)
    this.#revision = frame.revision
    this.#steps = []
    this.#boundary = boundary
  }

  // An agent's call has already been normalized. An input from the glass
  // carries the same six words on its receipt, including the actual pause bit.
  accept(frame, call, device) {
    if (!this.#initial) return this.#start(frame, "join")
    if (this.#revision !== frame.revision) return this.#start(frame, "reload")
    const before = this.#steps.at(-1)?.after ?? this.#initial
    const calls = call ? [[call.ticks, call.op, call.x, call.y, call.pointer,
      call.paused === 2 ? +before.paused : call.paused]] : device
    if (!Array.isArray(calls) || !calls.length || calls.length > 16 || !calls.every(valid)) {
      return this.#start(frame, "unknown input")
    }
    // A suspended game can refuse elapsed ticks. Only animate the clock
    // for ticks that the checkpoint actually consumed.
    const elapsed = frame.state[1] - before.state[1]
    const ticks = calls.reduce((sum, words) => sum + words[0], 0)
    const idle = elapsed - (before.state[10] ? 0 : ticks)
    if (idle < 0 || idle > MAX_IDLE) return this.#start(frame, "clock gap")
    this.#steps.push({ idle, calls, after: checkpoint(frame) })
    while (this.#steps.length > MAX_STEPS || frame.state[1] - this.#initial.state[1] > MAX_TICKS) {
      this.#initial = this.#steps.shift().after
      this.#boundary = "retention limit"
    }
  }

  save(frame, expect = {}) {
    const last = this.#steps.at(-1)?.after
    if (!last || last.hash !== frame.hash || frame.revision !== this.#revision) {
      throw Error("Game changed while saving the case. Pause and save again.")
    }
    return {
      boundary: this.#boundary,
      tape: { initial: this.#initial, steps: this.#steps.slice(), expect },
    }
  }
}
