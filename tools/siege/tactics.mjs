// Package a measured choice of orders, the matching game and the local artwork.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { build, paths, root, webParts } from "./build.mjs"

const [dest] = process.argv.slice(2)
const data = JSON.parse(readFileSync(0, "utf8"))
const combined = data.spell === "all"
const names = ["fire", "frost", "rally"]
const fields = combined ? data.fields : [data]
if (data.fighters !== 100000 || !Array.isArray(fields) || fields.length !== (combined ? 3 : 1))
  throw new Error("Expected a complete Grand Siege placement table")
function field({ spell, rows, best }, index) {
  if (rows?.length !== 756 || !names.includes(spell) || (combined && spell !== names[index]))
    throw new Error("Invalid spell table")
  for (const [i, row] of rows.entries()) {
    if (row.length !== 7 || !row.every(Number.isSafeInteger) || row[0] !== 196 + 32 * (i % 42)
      || row[1] !== 160 + 32 * Math.floor(i / 42)) throw new Error("Invalid commander grid")
  }
  return { spell, rows, best }
}
// Only the checkpoint and the measured choices belong in the offline page.
const { at, seed, ticks, start, waiting } = data
const table = { at, seed, ticks, start, waiting,
  ...(combined ? { spell: "all", fields: fields.map(field) } : field(data)) }
const { out } = paths("grand")
await build("web", { legion: "grand" })
const parts = {
  ...webParts("tactics", out, join(out, "siege.wasm")),
  table: JSON.stringify(table).replaceAll("<", "\\u003c"),
}
const html = readFileSync(join(root, "platform/web/tactics.html"), "utf8")
writeFileSync(dest, html.replace(/{{(host|wasm|art|codeBytes|table)}}/g, (_, key) => parts[key]), { flag: "wx" })
