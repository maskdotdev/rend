// Package a measured choice of orders, the matching game and the local artwork.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { build, paths, root, webParts } from "./build.mjs"

const [dest] = process.argv.slice(2)
const data = JSON.parse(readFileSync(0, "utf8"))
if (data.fighters !== 100000 || data.rows?.length !== 756 || !["fire", "frost", "rally"].includes(data.spell))
  throw new Error("Expected a complete Grand Siege placement table")
for (const [i, row] of data.rows.entries()) {
  if (row.length !== 7 || !row.every(Number.isSafeInteger) || row[0] !== 196 + 32 * (i % 42)
    || row[1] !== 160 + 32 * Math.floor(i / 42)) throw new Error("Invalid commander grid")
}
// The page does not need the original case path or any information about the host.
const { at, seed, spell, ticks, best, start, waiting, rows } = data
const { out } = paths("grand")
await build("web", { legion: "grand" })
const parts = {
  ...webParts("tactics", out, join(out, "siege.wasm")),
  table: JSON.stringify({ at, seed, spell, ticks, best, start, waiting, rows }).replaceAll("<", "\\u003c"),
}
const html = readFileSync(join(root, "platform/web/tactics.html"), "utf8")
writeFileSync(dest, html.replace(/{{(host|wasm|art|codeBytes|table)}}/g, (_, key) => parts[key]), { flag: "wx" })
