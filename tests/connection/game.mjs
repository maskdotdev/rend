// A game for the tests that only counts what it was asked. `done` is kept with the answers, and `ages` is for steering.
export function play({ state, say }) {
  Object.assign(state, { done: {}, order: [], ...state })
  const ages = []
  let count = 0
  return { ages, state,
    who: ({ player }) => player,
    all: () => ["all", count],
    ask(player, [, id]) { state.done[id] = (state.done[id] ?? 0) + 1; state.order.push(id); return [1, id] },
    latest(player, [, at]) { ages.push(Date.now() - at) },
    left() {},
    /** Says the next number to everybody. */
    count(players) { count++; for (const player of players) say(player, ["count", count]) } }
}
