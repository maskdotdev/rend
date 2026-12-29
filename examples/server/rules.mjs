// The server's side of docs/connection.md, to copy and to change. It knows neither the socket nor what is played.
import { randomBytes } from "node:crypto"

const SILENCE = 30_000 // a page that says nothing for this long is gone, asleep or in a pocket
const LATE = 1000 // what counts only now came too late after this
const AWAY = 10 * 60_000 // a player whose page is gone this long belongs to no page anymore, and it begins anew
const DAY = 24 * 3_600_000 // a page may come back this long and ask again
const random = () => randomBytes(9).toString("base64url")

/** `game` has the five things that only it knows:
 *    who(greeting)          the player's name, or nothing for somebody who may not play
 *    all(player)            everything that the player's page shows
 *    ask(player, what)      does what has to happen, at once, and returns the answer
 *    latest(player, what)   takes what counts only now
 *    left(player)           the player's line is gone
 *  `memory` holds the answers under a name. Keep it in one place with everything that `ask` changes. `save` writes both down
 *  together, before anybody hears the answer. `remember` is how much of what was said is kept for a page that comes back. */
export function createRules({ game, memory = { name: random(), pages: {} }, save = () => {}, remember = 500, silence = SILENCE, time = Date.now }) {
  const players = new Map(), lines = new Set()

  function tell(line, frame) { line.send(JSON.stringify(frame)) }
  function hangUp(line) { lines.delete(line); line.close() }

  /** Says something to a player. A page that comes back soon hears what it missed. */
  function say(name, what) {
    const player = players.get(name)
    if (!player) return
    player.said.push(what)
    player.count++
    if (player.said.length > remember) player.said.shift()
    if (player.line) tell(player.line, ["say", what])
  }

  function greet(line, { page, take, session, heard, ...greeting }) {
    const name = game.who(greeting)
    if (name === undefined || typeof page !== "string") { tell(line, ["over", "refused"]); return hangUp(line) }
    const player = players.get(name) ?? { name, said: [], count: 0 }
    // The player belongs to the page that they chose last. One that only comes back by itself does not take them.
    if (player.page !== undefined && player.page !== page && !take) { tell(line, ["over", "elsewhere"]); return hangUp(line) }
    players.set(name, player)
    const before = player.line
    if (before) {
      if (player.page !== page) tell(before, ["over", "elsewhere"])
      before.player = undefined // what still comes from there counts no more
      hangUp(before)
    }
    line.player = player
    player.line = line
    player.page = page
    const missed = player.count - heard
    const on = session !== undefined && session === player.session && missed >= 0 && missed <= player.said.length
    if (!on) Object.assign(player, { session: random(), said: [], count: 0 })
    tell(line, ["welcome", { session: player.session, memory: memory.name, time: time() }])
    if (!on) say(name, game.all(name))
    else for (const what of player.said.slice(player.said.length - missed)) tell(line, ["say", what])
  }

  /** Does it once, however often it is asked. */
  function once(line, page, n, upto, what) {
    if (typeof page !== "string" || !Number.isSafeInteger(n) || !Number.isSafeInteger(upto)) return
    const { name } = line.player, book = (memory.pages[`${name} ${page}`] ??= { upto: 0, answers: {} })
    book.at = time()
    if (upto > book.upto) {
      for (const old in book.answers) if (old <= upto) delete book.answers[old] // the page has them
      book.upto = upto
    }
    if (n <= book.upto) return tell(line, ["answer", page, n]) // done, and nobody knows the answer anymore
    if (!(n in book.answers)) {
      book.answers[n] = game.ask(name, what) ?? null
      save()
    }
    tell(line, ["answer", page, n, book.answers[n]])
  }

  return {
    say,
    /** Whether the player's page is there, and how many bytes wait for its line. */
    waiting: name => players.get(name)?.line?.waiting(),
    /** A page has opened a line, which can `send(text)`, `close()` and say what is `waiting()`. */
    open(line) {
      lines.add(line)
      line.heard = time()
      return {
        hear(text) {
          line.heard = time()
          const [kind, ...rest] = JSON.parse(text), { player } = line
          if (kind === "hello" && !player && lines.has(line)) return greet(line, rest[0])
          if (!player) return
          if (kind === "ask") return once(line, ...rest)
          if (kind === "ping") return tell(line, ["pong", rest[0], time()])
          if (kind === "latest" && time() - rest[0] <= LATE) game.latest(player.name, rest[1])
        },
        lost() {
          lines.delete(line)
          const { player } = line
          if (player?.line !== line) return
          player.line = undefined
          player.gone = time()
          game.left?.(player.name)
        },
      }
    },
    /** Call it every few seconds. */
    sweep() {
      const at = time()
      for (const line of lines) if (at - line.heard > silence) hangUp(line)
      for (const [name, player] of players) if (!player.line && at - player.gone > AWAY) players.delete(name)
      for (const [key, { at: last }] of Object.entries(memory.pages)) if (at - last > DAY) delete memory.pages[key]
    },
  }
}
