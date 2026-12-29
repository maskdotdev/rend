// Runs ./rend dev as somebody at a terminal does. `in` is another checkout that has its own copy of the tool.
import { spawn } from "node:child_process"
import { once } from "node:events"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { root } from "../../tools/pixels/build.mjs"

/** Resolves when the players can start. `report(target, revision, error)` hears of every reload that worked or did not. */
export async function dev(game, { in: folder = root, target = "web", seed = 7, paused = false, report = () => {} } = {}) {
  const child = spawn(join(folder, "rend"), ["dev", game, "--target", target, "--seed", String(seed), "--no-open", ...(paused ? ["--paused"] : [])],
    { cwd: folder, stdio: ["ignore", "pipe", "pipe"] })
  let ready, errors = ""
  child.stderr.on("data", text => { errors += text })
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const ended = once(child, "exit")
    child.kill("SIGINT")
    const [code] = await ended
    if (code !== 0) throw Error(`./rend dev ${game} ended with ${code}. ${errors}`)
  }
  const started = new Promise((done, failed) => {
    child.once("error", failed)
    child.once("exit", code => failed(Error(`./rend dev ${game} ended with ${code}. ${errors}`)))
    ready = done
  })
  let pid
  createInterface({ input: child.stdout }).on("line", line => {
    pid ??= / pid (\d+)$/.exec(line)?.[1]
    if (pid && (target === "macos" || line.startsWith("http://"))) ready({ pid: Number(pid), url: line, seed, close })
    const [, who, revision, error] = /^(web|native|build) +([0-9a-f]{12}) (?:running|kept the running game\. (.*))$/.exec(line) ?? []
    if (who) report(who, revision, error)
  })
  return started
}
