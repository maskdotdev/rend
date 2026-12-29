// In-memory edits for the WebAssembly, picture and live-player hosts.
import { sources } from "./sources.mjs"

// A patch counts from the repository, and for a game outside it from the game's own folder.
const patched = ({ home, at }) => home === at ? "" : at + "/"

/** The project as it would be with this patch applied. Nothing is written. It carries the new text and no longer the
 *  patch, which the build would apply once more. */
export function withPatch(project, patch, name = "The patch") {
  const { packages: [game], files } = sources(project), edits = new Map()
  const fail = why => { throw Error(`${name} ${why}`) }
  let file, before, after, at, shift = 0
  for (const line of patch.split("\n")) {
    const old = line.match(/^--- a\/(.+)$/), hunk = line.match(/^@@ -(\d+)/)
    if (old) {
      [file, shift] = [patched(game) + old[1], 0]
      if (!files.has(file)) fail(`changes ${old[1]}, which ${project.name} is not built from`)
      before = files.get(file).split("\n")
      after = [...before]
      edits.set(file, after)
    } else if (hunk && file) at = Number(hunk[1]) - 1
    else if (at !== undefined && /^[-+ ]/.test(line) && !line.startsWith("+++ ")) {
      if (line[0] === "+") { after.splice(at + shift, 0, line.slice(1)); shift++; continue }
      if (before[at] !== line.slice(1)) fail(`does not fit ${file}:${at + 1}. The game changed since it was written`)
      if (line[0] === "-") { after.splice(at + shift, 1); shift-- }
      at++
    }
  }
  if (!edits.size || at === undefined) fail("changes nothing")
  return { ...project, patch: undefined, edits: new Map([...edits].map(([file, lines]) => [file, lines.join("\n")])) }
}
