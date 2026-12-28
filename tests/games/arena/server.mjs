// The arena's rules. Twenty times a second it moves everybody and tells everybody. Nothing of it outlives the server.
const WIDTH = 640, HEIGHT = 360, EDGE = 14, SPEED = 9
const BEAT = 50, HOLDS = 1000 // who has said nothing for this long steers no more
const EVERY = 4000, WARNING = 1500 // between two blows, and how long before one lands everybody hears of it
const FULL = 20_000 // bytes on their way to one page. The next places replace those that would only wait

export function play({ say, waiting }) {
  const players = new Map(), known = { steers: 0, landed: [] }
  let next = 1, blows = 0, blow, due = Date.now() + EVERY
  const clamp = (n, most) => Math.min(most - EDGE, Math.max(EDGE, n))
  const beat = setInterval(() => {
    const now = Date.now()
    for (const [name, p] of players) {
      if (now - p.steered < HOLDS) { p.x = clamp(p.x + SPEED * p.dx, WIDTH); p.y = clamp(p.y + SPEED * p.dy, HEIGHT) }
      if (now - p.seen > 60_000 && waiting(name) === undefined) players.delete(name)
    }
    if (now >= due) {
      due = now + EVERY
      const n = blows++
      blow = [60 + n * 197 % 520, 50 + n * 131 % 260, 50 + n * 17 % 50, now + WARNING]
      for (const name of players.keys()) say(name, { blow })
    }
    if (blow && now >= blow[3]) {
      const [x, y, r] = blow
      if (known.landed.push(blow) > 100) known.landed.shift()
      for (const p of players.values()) if (Math.hypot(p.x - x, p.y - y) < r) p.hits++
      blow = undefined
    }
    const list = [...players.values()].slice(0, 16).map(p => [p.id, Math.round(p.x), Math.round(p.y), p.color, p.hits])
    for (const name of players.keys()) if (waiting(name) < FULL) say(name, { players: list })
  }, BEAT)

  return { known, players,
    who: ({ player }) => typeof player === "string" && /^\w{1,20}$/.test(player) ? player : undefined,
    all(name) {
      const p = players.get(name) ?? { id: next, x: 80 + next * 97 % 480, y: 60 + next * 61 % 240, color: 0x606060 | next++ * 0x3d7f13 & 0x9f9f9f, hits: 0, dx: 0, dy: 0, steered: 0 }
      p.seen = Date.now()
      players.set(name, p)
      return { me: p.id, ...blow && { blow } }
    },
    ask() {},
    latest(name, [, x, y]) {
      const p = players.get(name), long = Math.max(1, Math.hypot(x - 100, y - 100) / 100)
      if (!(x >= 0 && x <= 200 && y >= 0 && y <= 200)) return
      known.steers++
      Object.assign(p, { dx: (x - 100) / 100 / long, dy: (y - 100) / 100 / long, steered: Date.now(), seen: Date.now() })
    },
    left(name) { const p = players.get(name); if (p) p.steered = 0 },
    close() { clearInterval(beat) } }
}
