// Produce the two examples with the public CLI. The browser receives both
// original recordings and verifies the entire pair again in Blood/Wasm.
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
const run = promisify(execFile)
export async function forkExample() {
  const dir = await mkdtemp(".rend/site/fork-")
  try {
    const miss = join(dir, "miss.qvr"),
      hit = join(dir, "hit.qvr")
    const commands = []
    const invoke = async (...args) => {
      commands.push(
        "./rend " +
          args
            .map((arg) => (arg.startsWith(dir + "/") ? '"$run/' + arg.slice(dir.length + 1) + '"' : arg))
            .join(" "),
      )
      const { stdout } = await run("./rend", args, { timeout: 60000 })
      return JSON.parse(stdout)
    }
    const before = await invoke("playtest", "quiver", "--seed", "2", "--policy", "snap", "--save", miss)
    const after = await invoke(
      "fork",
      "quiver",
      miss,
      "--at",
      "57",
      "--keys",
      "none",
      "--policy",
      "lead",
      "--save",
      hit,
    )
    if (
      before.outcome !== "loss" ||
      after.outcome !== "win" ||
      after.parent !== before.hash ||
      after.at.tick !== 57
    )
      throw Error("The original Quiver case has changed. Check the fork before showing it.")
    const runs = []
    for (const [game, path] of [
      [before, miss],
      [after, hit],
    ]) {
      const { verified, hash } = await invoke("replay", "quiver", path)
      if (!verified || hash !== game.hash) throw Error("CLI verification failed for " + game.policy)
      runs.push({
        policy: game.policy,
        hash,
        outcome: game.outcome,
        ...game.metrics,
        recording: await readFile(path, "base64"),
      })
    }
    return { runs, at: after.at.tick, commands: ["run=$(mktemp -d)", ...commands].join("\n") }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
