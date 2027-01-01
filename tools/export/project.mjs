// Finds games for the hosts that are still in JavaScript. The answers come from the program in tools/kiln.
import { createHash } from "node:crypto"
import { projects } from "./resolver.mjs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")

// A command takes the name of a game in this repository or the folder of any game. Only a folder has a slash or is all dots.
const isFolder = game => /\/|^\.\.?$/.test(game)

/** Keeps a folder right when a command moves to this repository. A name stays as it is. */
export const gameArgument = game => isFolder(game) ? resolve(game) : game

/** The name of a game and its folder, seen from this repository. A game elsewhere is called like its Blood package. */
export const findGame = game => projects("find", [game])

/** One native request checks all names and folders, including duplicate names. */
export const readGames = asked => projects("select", asked)

/** Sharing keeps the original arguments so later builds see edits. */
export function chooseGames(asked) {
  return new Map(readGames(asked).map(({ name }, i) => [name, asked[i]]))
}

/** What to type for this game in a command. */
export function called({ name, home }) {
  if (!home || home === join("examples", name) || home === join("benchmarks", name)) return name
  const folder = resolve(root, home)
  return /^[\w./-]+$/.test(folder) ? folder : `'${folder.replaceAll("'", "'\\''")}'`
}

const request = (game, { renderer } = {}) => renderer === undefined ? [game] : [game, renderer]
export const readProject = (game, options) => projects("project", request(game, options))
export const readGame = (game, options) => projects("game", request(game, options))
