// The showcase shares one game and one field among the tour, free play,
// the one-spell drill and the replay library. No menu ships by default.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { paths, root, savePreview, webParts } from "./build.mjs"
import { drillTape, recording } from "./search.mjs"

const web = file => readFileSync(join(root, "platform/web", file), "utf8")
const example = name => join(root, "examples/siege/cases", name + ".json")

export function showcase(wasm, agent, save) {
  const drill = web("drill.html").match(/<style>[\s\S]*?<\/main>/)?.[0]
  if (!drill) throw new Error("Could not find the drill layout")
  const tape = drillTape(agent, example("last-stand")).toString("base64")
  const replays = {}
  for (const [key, name] of [["commander", "commander"], ["rescue", "rescue"], ["flawless", "legions"]]) {
    replays[key] = recording(agent, example(name), true).toString("base64")
  }
  const parts = {
    ...webParts("siege", paths(true).out, wasm),
    drill, tape, replays: JSON.stringify(replays),
    challenge: web("drill.mjs").replace("export ", ""),
    recorder: web("siege-case.mjs").replace("export ", ""),
    controls: web("legions.mjs").replace("export ", ""),
  }
  const page = web("legions.html").replace(/{{(\w+)}}/g, (_, key) => {
    if (!Object.hasOwn(parts, key)) throw new Error("Unknown showcase field " + key)
    return parts[key]
  })
  if (Buffer.byteLength(page) >= 1536 * 1024) throw new Error("The offline showcase exceeds 1.5 MiB")
  const bytes = /\.zip$/i.test(save) ? compress(page) : page
  return savePreview("Emberfall.html", bytes, save)
}

function compress(page) {
  const local = join(root, ".rend/deps/legions-zip", process.platform === "win32" ? "Scripts/python.exe" : "bin/python3")
  const python = process.env.REND_PYTHON || (existsSync(local) ? local : "python3")
  const result = spawnSync(python, [join(root, "tools/siege/compact.py")],
    { input: page, maxBuffer: 1536 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || "The ZIP builder stopped")
  if (!result.stdout.length || result.stdout.length >= 1024 ** 2) throw new Error("Invalid showcase ZIP size")
  return result.stdout
}
