// A small server for an online game, without a library. It hands out the page and plays with everybody who opens it.
//   node examples/server/server.mjs GAME.mjs FOLDER [--port N] [--host ADDRESS] [--keep FILE]
// GAME.mjs exports `play({ state, say })`, which returns what rules.mjs asks of a game. FOLDER is what
// `./rend export GAME --target online` made. With --keep the state and the answers outlive the server.
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { extname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { pathToFileURL } from "node:url"
import { createRules } from "./rules.mjs"
import { accept } from "./socket.mjs"

const TYPES = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".webp": "image/webp", ".mp3": "audio/mpeg" }

export async function serve({ play, folder, port = 0, host = "127.0.0.1", keep, ...rest }) {
  // What a request changed and what it was answered are one file, so neither is ever there without the other.
  const kept = keep && existsSync(keep) ? JSON.parse(readFileSync(keep, "utf8")) : { state: {}, memory: { name: randomBytes(9).toString("base64url"), pages: {} } }
  const save = () => {
    if (!keep) return
    writeFileSync(keep + ".new", JSON.stringify(kept))
    renameSync(keep + ".new", keep)
  }
  save()
  const game = play({ state: kept.state, say: (player, what) => rules.say(player, what), waiting: player => rules.waiting(player) })
  const rules = createRules({ game, memory: kept.memory, save, ...rest })
  const sweeping = setInterval(rules.sweep, Math.min(5000, rest.silence ?? 5000))

  const http = createServer(async (request, answer) => {
    const path = new URL(request.url, "http://here").pathname, file = join(folder, path.endsWith("/") ? "index.html" : path)
    const data = extname(file) && !/\.\.|[^\w./-]/.test(path) && await readFile(file).catch(() => {}) // the others play on meanwhile
    if (!data) return answer.writeHead(404).end()
    answer.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": path.startsWith("/files/") ? "public, max-age=31536000, immutable" : "no-cache" })
    answer.end(data)
  })
  http.on("upgrade", (request, socket, head) => accept(request, socket, head, rules.open))
  await new Promise((done, fail) => http.on("error", fail).listen(port, host, done))
  return { address: `http://${host}:${http.address().port}`, rules, game,
    close() { clearInterval(sweeping); game.close?.(); http.close(); http.closeAllConnections() } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { port, ...more }, positionals: [game, folder] } = parseArgs({ allowPositionals: true, options: { port: { type: "string" }, host: { type: "string" }, keep: { type: "string" } } })
  const { play } = await import(pathToFileURL(resolve(game)).href)
  console.log(`${(await serve({ play, folder, port: Number(port ?? 0), ...more })).address}/`)
}
