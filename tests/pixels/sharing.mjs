// Starts the real ./rend share for a test, with a folder of its own for the runs, and reads them with ./rend runs.
import { execFile, spawn } from "node:child_process"
import { createHmac } from "node:crypto"
import { once } from "node:events"
import { cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const root = fileURLToPath(new URL("../../", import.meta.url)), call = promisify(execFile)

/** Copies Quiver to a folder outside the examples, where it needs a name of its own. A test can edit that one. */
export function archery(folder, name = "archery") {
  const game = join(folder, name), source = join(game, "src/quiver.blood")
  cpSync(join(root, "examples/quiver"), game, { recursive: true, filter: from => !from.endsWith("/.blood") })
  for (const file of ["package.blood", ...readdirSync(join(game, "src")).map(file => "src/" + file)]) {
    writeFileSync(join(game, file), readFileSync(join(game, file), "utf8").replace(/\bquiver\b/g, name))
  }
  return { game, name, source, original: readFileSync(source, "utf8") }
}

/** What ./rend share says when it does not start with these arguments. */
export async function refusal(...args) {
  try { await call(join(root, "rend"), ["share", ...args], { cwd: root, timeout: 60000 }) } catch (error) { return error.stderr.trim() }
  throw Error(`./rend share ${args.join(" ")} must not end well`)
}

/**
 * Serves `games`, each a name or a folder, once every one was tried. `said` has the lines of the terminal and `offered`
 * the names of what can be played. The runs go to `home`. `from` is another checkout.
 */
export async function share(games, { home, flag, from = root }) {
  const env = { ...process.env, REND_SHARE_DIR: home }
  const child = spawn(join(from, "rend"), ["share", ...games, "--port", "0", ...(flag ? ["--flag", flag] : [])], { cwd: from, env, stdio: ["ignore", "pipe", "pipe"] })
  const said = [], ended = once(child, "exit"), stop = () => child.kill("SIGKILL")
  let alive = true
  ended.then(() => { alive = false })
  process.once("exit", stop)
  for (const stream of [child.stdout, child.stderr]) {
    let rest = ""
    stream.setEncoding("utf8").on("data", text => {
      const lines = (rest + text).split("\n")
      rest = lines.pop()
      said.push(...lines)
    })
  }
  const says = async (what, most = 60000) => {
    for (const end = Date.now() + most; Date.now() < end; await sleep(10)) {
      const line = said.find(text => what.test(text))
      if (line !== undefined) return line
      if (!alive) break
    }
    throw Error(`./rend share did not say ${what}. ${said.join("\n")}`)
  }
  const ready = await says(/^Ready: /)
  const key = readFileSync(join(home, "secret"), "utf8")
  return {
    url: said[0], said, says, home, offered: ready.match(/^Ready: (.*)\. Runs go to /)[1].split(", "),
    alive: () => alive,
    pass: (name, visit) => createHmac("sha256", key).update(`${name} ${visit}`).digest("hex"),
    async close() {
      process.off("exit", stop)
      stop()
      await ended
    },
  }
}

/** What ./rend runs prints about the runs in `home`. */
export const runs = async (home, ...args) => (await call(join(root, "rend"), ["runs", ...args], { cwd: root, env: { ...process.env, REND_SHARE_DIR: home }, maxBuffer: 1 << 28 })).stdout
export const report = async (home, ...args) => JSON.parse(await runs(home, ...args, "--json"))
