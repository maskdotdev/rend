// The two presenters share a session and keep different evidence. Give each a
// fresh process so the CLI, the hosts and their reference builds agree.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"

const args = process.argv.slice(2)
const at = args.indexOf("--renderer")
const selected = at === -1 ? undefined : args.splice(at, 2)[1]
const check = args.indexOf("--verify")
const active = readGame("riftfall").renderer
const verify = check === -1 ? undefined : JSON.parse(readFileSync(join(args[check + 1], "receipt.json"))).renderer ?? "pixels"
if (at !== -1 && !["pixels", "quads"].includes(selected)) throw Error("Use --renderer pixels or --renderer quads")
if (selected && verify && verify !== selected) throw Error("The receipt uses " + verify)
const only = verify ?? selected
const players = only ? [only] : args.includes("--live") ? ["pixels", "quads"] : [active]
for (const renderer of players) {
  console.log("Riftfall ·", renderer)
  execFileSync(process.execPath, ["tests/riftfall/check.mjs", ...args], {
    stdio: "inherit", env: { ...process.env, REND_RENDERER_GAME: "riftfall", REND_RENDERER: renderer },
  })
}
