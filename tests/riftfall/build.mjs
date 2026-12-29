// The checks build the same project and players as ./rend export.
import { readProject } from "../../tools/export/project.mjs"
import * as pixels from "../../tools/pixels/build.mjs"
import { trials as worker } from "../../tools/pixels/worker.mjs"

export const project = readProject("riftfall")
export const root = pixels.root
export const out = pixels.out(project)
export const library = () => pixels.library(project)
export const wasm = () => pixels.wasm(project)
export const artwork = () => pixels.artwork(project)
export const web = options => pixels.web(project, options)
export const native = options => pixels.native(project, { ...options, qaHeader: options?.qa ? "tests/riftfall/rift_qa.h" : undefined })

// Historical column order used by the text reports.
export function trials() {
  return worker({
    ...project,
    text: {
      row: ["seed", "mode", "room", "inputs", "ticks", "health", "kills", "shards", "peakEnemies", "picked",
        "perfectDodges", "hash"],
      summary: ["runs", "wins", "losses", "firstWin", "firstLoss", "kills", "peakEnemies", "perfectDodges",
        "longest", "hash"],
    },
  })
}
