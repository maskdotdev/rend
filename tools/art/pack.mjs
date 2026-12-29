// What an art.mjs written in JavaScript needs to pack its own files. The packer itself, the format of
// assets/pack.json and the layout of the block are in tools/export/projects/src/packet_parts.blood.
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { packRecipe } from "../export/resolver.mjs"

const here = fileURLToPath(new URL("./", import.meta.url))
const require = createRequire(new URL("./package.json", import.meta.url))

/** The masks of the font families that a recipe names, which its game depends on. */
export function fontInputs(fonts) {
  return [...new Set(fonts.filter(font => font.family).map(({ family }) => join(here, "strikes", family + ".rfs")))]
}

/** The canvas library of this folder. It installs its locked version the first time that something needs it. */
export function loadCanvas() {
  if (!existsSync(join(here, "node_modules/@napi-rs/canvas"))) {
    execFileSync("npm", ["ci", "--prefix", here, "--no-fund", "--no-audit"], { stdio: ["ignore", 2, 2] })
  }
  return require("@napi-rs/canvas")
}

/** Splits what the packer returns into game.rpk and the size of each part of it. */
export function unpackReport(packed) {
  const report = {}
  for (const [i, name] of ["rooms", "fightersAndItems", "type", "effects"].entries()) {
    report[name] = { bytes: packed.readUInt32LE(i * 8), compressed: packed.readUInt32LE(i * 8 + 4) }
  }
  return { bytes: packed.subarray(32), report }
}

/** The finished game.rpk of a project whose `home` has a recipe. */
export const pack = project => unpackReport(packRecipe(project))
