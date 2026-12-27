// Runs one art module for tools/pixels/build.mjs, away from the players and the build itself.
// Usage: node tools/art/prepare.mjs MODULE OUT [RENDERER]
// The module exports packArt(out, { renderer }). It writes its files to that folder and returns every path it read.
import { rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const [module, out, renderer] = process.argv.slice(2)
const { packArt } = await import(pathToFileURL(resolve(module)).href)
// Importing the module can install the canvas and fonts, so only later changes are edits. Linux stamps files
// from a clock that runs a few milliseconds behind Date.now(), so read that clock and wait for its next step.
const probe = join(out, ".clock")
const stamp = () => {
  writeFileSync(probe, "")
  return statSync(probe).ctimeMs
}
const started = stamp()
while (stamp() <= started);
rmSync(probe)
const inputs = await packArt(out, { renderer })
if (!Array.isArray(inputs) || !inputs.length) throw Error(`${module} must return the files it read`)
const paths = [...new Set(inputs.map(path => resolve(path)))].sort()
const edited = paths.find(path => statSync(path).ctimeMs > started)
if (edited) throw Error(`${edited} changed while it was read. Run the command again.`)
writeFileSync(join(out, "inputs.json"), JSON.stringify(paths))
