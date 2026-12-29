// A project's server owns its protocol, seats and authority. The development
// commands resolve the same small adapter for every game and renderer.
import { realpathSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { called, readGame } from "../export/project.mjs"
import { diagnosis } from "../export/resolver.mjs"

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)))

export async function dispatch(operation, [name, ...args]) {
  const game = readGame(name)
  if (!game.server) throw Error(`${game.display} has no development server.\nTry ./rend dev ${called(game)}`)
  if (args.includes("--duo") && game.server.seats.length !== 2) throw Error("--duo needs a two-seat server")
  const path = join(root, game.home, "server/preview.mjs")
  if (realpathSync(path) !== path) throw Error("A development server must belong to the project, without links")
  const adapter = await import(pathToFileURL(path).href)
  if (typeof adapter[operation] !== "function") throw Error(`The development server must export ${operation}(game, args)`)
  return adapter[operation](game, args.filter(arg => arg !== "--server"))
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2)
  dispatch(command === "live" ? "control" : "start", args).catch(error => {
    const { report, text } = diagnosis(command, args[0], error.message)
    if (args.includes("--json")) console.log(JSON.stringify(report))
    console.error("rend: " + text)
    process.exitCode = 1
  })
}
