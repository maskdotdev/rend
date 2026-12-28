// The page's side of the arena. Everybody's place is a fact, and a blow is a message with the ticks that are left until it lands.
const STATES = ["connecting", "connected", "returning", "elsewhere", "refused"]
const HERE = 2, BLOW = 16, TICK = 1000 / 60

export function connect({ open, onAsk, onRest, facts, deliver }) {
  const player = new URLSearchParams(location.search).get("player") ?? `guest${Math.floor(Math.random() * 1e6)}`
  let resting = false
  onRest(value => { resting = value })
  const server = window.arena = open({
    url: "/play", who: { player },
    onState: state => facts.line.set([STATES.indexOf(state)]),
    onSaid({ me, players, blow }) {
      if (me) facts.me.set([me])
      if (players) facts.players.set(players)
      if (!blow || resting) return
      const [x, y, r, at] = blow
      deliver(BLOW, Uint32Array.of(x, y, r, Math.round(server.until(at) / TICK)))
    },
  })
  onAsk(({ words, latest }) => { if (words[0] === HERE) server.retry(); else server.ask(words, latest) })
}
