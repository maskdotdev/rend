// The market's rules. Everything it knows is in `state`, which the server keeps together with the answers.
const BUY = 1, SELL = 2, SEATS = 5, MOST = 30, START = 1000

export function play({ state, say }) {
  Object.assign(state, { next: 1, table: [], players: {}, sales: 0, ...state })
  // A card is worth what its number says, so nothing here depends on chance.
  const deal = () => { const id = state.next++; return [id, 5 + id * 7 % 23, id * 13 % 4] }
  while (state.table.length < SEATS) state.table.push(deal())
  const own = ({ coins, hand }) => ({ coins: [coins], hand })

  return { state,
    who: ({ player }) => typeof player === "string" && /^\w{1,20}$/.test(player) ? player : undefined,
    all(name) { return { table: state.table, ...own(state.players[name] ??= { coins: START, hand: [] }) } },
    /** Returns whether it happened. Somebody else may have been faster. */
    ask(name, [what, id]) {
      const me = state.players[name], from = what === BUY ? state.table : what === SELL ? me.hand : [], at = from.findIndex(card => card[0] === id), card = from[at]
      if (!card || what === BUY && (me.coins < card[1] || me.hand.length === MOST)) return false
      state.sales++
      if (what === BUY) { me.coins -= card[1]; me.hand.push(card); state.table[at] = deal() }
      else { me.coins += card[1]; me.hand.splice(at, 1) }
      say(name, own(me))
      if (what === BUY) for (const other in state.players) say(other, { table: state.table })
      return true
    },
    latest() {},
  }
}
