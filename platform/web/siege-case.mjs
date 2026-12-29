// Match the digests and the version 2 cases in tools/siege/worker/src/cases.blood.
// This runs only when opening Replays. The game loop never computes a digest.
export async function saveBattle(state) {
  const Words = 32768, Fighters = 128, FightersEnd = Fighters + 10000 * 3, HeaderEnd = 20, LogStart = Words - 744
  const spells = ["rally", "fire", "frost"] // actions 1, 2 and 3
  const verdicts = ["fighting", "held", "breached"]

  // Match the 64-bit wraparound of the native fingerprint.
  function hash(h, words) {
    for (const word of words) {
      h = BigInt.asUintN(64, (h ^ BigInt(word)) * 0x100000001b3n)
      h ^= h >> 32n
    }
    return h
  }

  if (state.length !== Words || state[0] !== 2 || state[23] > 45) throw new Error("Invalid Legions state")
  const [, seed, tick, phase, gate, kills, losses] = state

  const casts = Array.from({ length: state[23] }, (_, i) => {
    const cast = state[LogStart + 2 * i], place = state[LogStart + 2 * i + 1]
    return { tick: cast & 65535, action: spells[(cast >>> 16) - 1], x: place & 65535, y: place >>> 16 }
  })

  // Fighters, then header. Legions has no separate strides to hash between them.
  const field = hash(0xcbf29ce484222325n, state.subarray(Fighters, FightersEnd))
  const digest = hash(field, state.subarray(0, HeaderEnd)).toString(16).padStart(16, "0")

  // Field order determines the checksum of the compact JSON.
  const body = {
    version: 2, seed, ticks: tick, casts,
    expect: { verdict: verdicts[phase], tick, gate, kills, losses },
    digest,
  }
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)))
  const checksum = Array.from(new Uint8Array(sum), (byte) => byte.toString(16).padStart(2, "0")).join("")
  return `${JSON.stringify({ ...body, checksum }, null, 2)}\n`
}
