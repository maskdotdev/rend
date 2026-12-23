// Translate the same player actions for a live host and a disposable fork.
const ANY = 0xffffffff
export const IDLE = { ticks: 0, op: 0, x: 0, y: 0, pointer: 0, expected: ANY, paused: 2, capture: 0 }

function integer(value, min, max, field) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error('Invalid ' + field)
  return value
}

const NAMED_KEYS = { Enter: 13, Esc: 27 }

// The game decides what a key does. Reset and help have operations of their own.
function keyCode(key) {
  if (typeof key === 'string') {
    if (/^[A-Z12]$/.test(key)) return key.charCodeAt(0)
    if (Object.hasOwn(NAMED_KEYS, key)) return NAMED_KEYS[key]
  }
  throw new Error('Invalid key')
}

/** Checks a request and returns its host call. A tap also needs its `release`. */
export function translate(request) {
  const call = { ...IDLE }
  if (request.expected !== undefined) call.expected = integer(request.expected, 0, ANY - 1, 'tick')
  switch (request.op) {
    case 'inspect': break
    case 'pause': call.paused = 1; break
    case 'resume': call.paused = 0; break
    case 'step':
      call.paused = 1
      call.ticks = integer(request.ticks ?? 1, 1, 8, 'step')
      break
    case 'down':
    case 'up':
    case 'tap':
      call.op = request.op === 'up' ? 2 : 1
      call.pointer = integer(request.pointer ?? 1, 1, ANY, 'pointer')
      if (request.op === 'tap') {
        call.x = integer(request.spirit, 1, 2, 'spirit') === 1 ? 345 : 615
        call.y = 290
      } else {
        call.x = integer(request.x, 0, ANY, 'x')
        call.y = integer(request.y, 0, ANY, 'y')
      }
      break
    case 'cancel':
      call.op = 3
      call.pointer = integer(request.pointer ?? 0, 0, ANY, 'pointer')
      break
    case 'reset': call.op = 4; break
    case 'help-panel': call.op = 5; break
    case 'key':
      call.op = 10
      call.x = keyCode(request.key)
      break
    case 'capture': call.capture = 1; break
    case 'verify': call.paused = 1; break
    default: throw new Error('Unknown live command.')
  }
  return call
}

/**
 * A tap's tick guards the press. The paired release still has to arrive even
 * if a running clock advanced.
 */
export const release = call => ({ ...call, op: 2, expected: ANY })
