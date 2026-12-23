// A bounded trail of actual presentations. Between them, the fixed-step clock
// can be recovered from the tick difference. Never invent a missing input.
const MAX_STEPS = 2048
const MAX_TICKS = 72000
const MAX_IDLE = 7200
const SUSPEND = 6, RESUME = 7
const SUSPENDED = 10

const checkpoint = ({ state, paused, hash, draws, command, activated }) =>
  ({ state: state.slice(), paused, hash, draws, command, activated })

const same = (a, b) => a.paused === b.paused && a.hash === b.hash && a.draws === b.draws &&
  a.command === b.command && a.activated === b.activated && a.state.every((word, i) => word === b.state[i])

const duration = ({ idle, calls }) => calls.reduce((sum, call) => sum + call[0], idle)

const word = x => Number.isInteger(x) && x >= 0 && x <= 0xffffffff
function valid(call) {
  return Array.isArray(call) && call.length === 6 && call.every(word) &&
    call[0] <= 8 && call[1] <= 10 && call[5] <= 1
}

export class History {
  #revision
  #initial
  #steps = []
  #ticks = 0
  #boundary

  #start(frame, boundary) {
    this.#initial = checkpoint(frame)
    this.#revision = frame.revision
    this.#steps = []
    this.#ticks = 0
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
    // A waiting agent can poll hundreds of times while a world starts. Keep
    // every input and server receipt but only one copy of a still observation.
    if (this.#steps.length && call?.op === 0 && !call.ticks && same(before, frame)) return
    // The game consumes ticks before applying each operation. A single
    // presentation can span both suspend and resume.
    let idle = frame.state[1] - before.state[1]
    let suspended = before.state[SUSPENDED]
    for (const [ticks, op] of calls) {
      if (!suspended) idle -= ticks
      if (op === SUSPEND || op === RESUME) suspended = op === SUSPEND
    }
    if (idle < 0 || idle > MAX_IDLE) return this.#start(frame, "clock gap")
    const step = { idle, calls: calls.map(words => words.slice()), after: checkpoint(frame) }
    this.#steps.push(step)
    this.#ticks += duration(step)
    while (this.#steps.length > MAX_STEPS || this.#ticks > MAX_TICKS) {
      const dropped = this.#steps.shift()
      this.#initial = dropped.after
      this.#ticks -= duration(dropped)
      this.#boundary = "retention limit"
    }
  }

  // Appending and evicting entries only changes the array. The checkpoints
  // and recorded inputs themselves are immutable once accepted.
  copy() {
    const fork = new History()
    fork.#initial = this.#initial
    fork.#revision = this.#revision
    fork.#steps = this.#steps.slice()
    fork.#ticks = this.#ticks
    fork.#boundary = this.#boundary
    return fork
  }

  save(frame, expect = {}) {
    const last = this.#steps.at(-1)?.after
    if (!last || !same(last, frame) || frame.revision !== this.#revision) {
      throw Error("Game changed while saving the case. Pause and save again.")
    }
    return {
      boundary: this.#boundary,
      tape: { initial: this.#initial, steps: this.#steps.slice(), expect },
    }
  }
}
