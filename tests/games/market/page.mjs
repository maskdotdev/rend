// The page's side of the market. It keeps nothing: what the server says is what the player sees.
const STATES = ["connecting", "connected", "returning", "elsewhere", "refused"]
const HERE = 3, ANSWER = 20, NO = 0, YES = 1, NOBODY_KNOWS = 2

export function connect({ open, onAsk, facts }) {
  const player = new URLSearchParams(location.search).get("player") ?? "guest"
  const server = window.market = open({
    url: "/play", who: { player }, keep: `market ${player}`,
    onState: state => facts.line.set([STATES.indexOf(state)]),
    onSaid(news) { for (const name in news) facts[name].set(news[name]) },
  })
  onAsk(async ({ words, answer }) => {
    if (words[0] === HERE) return server.retry()
    const done = await server.ask(words)
    answer(ANSWER, [done === undefined ? NOBODY_KNOWS : done ? YES : NO])
  })
}
