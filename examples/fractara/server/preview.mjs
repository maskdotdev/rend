// The existing local fixture owns both seats and its disposable PostgreSQL world.
// The shared entry point never opens a connection or gives credentials to a game.
import { main } from "../../../tools/preview/cli.mjs"

export function start({ name }, args) {
  return main(["dev", "--game", name, ...args])
}

export function control({ name }, args) {
  return main(["live", ...args.filter(arg => arg !== "--duo")], { game: name, duo: args.includes("--duo") })
}
