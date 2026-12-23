// Bounds the build artifacts kept in .rend/preview/objects. Evicting one costs
// at most a rebuild. Any name or file type not matched here is never removed.
import { lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const ARTIFACT = /^([0-9a-f]{16})\.(png|vert|frag|dylib|so|wasm)$/
export const LIMITS = { png: 12, vert: 32, frag: 32, dylib: 32, so: 32, wasm: 32 }
export const RELOADS_PER_SCAN = 16

// Files are immutable and builds reuse old ones, so modification times say when
// an artifact was built, not when it was last used. `manifests` lists those in use.
export function prune(dir, manifests) {
  const used = new Set(manifests.flatMap(m => [m.game, m.vert, m.frag, m.lake, m.atlas]))
  const kinds = {}
  for (const name of readdirSync(dir)) {
    const [, hash, kind] = ARTIFACT.exec(name) ?? []
    if (kind) (kinds[kind] ??= []).push({ hash, file: join(dir, name) })
  }
  let failure
  for (const [kind, entries] of Object.entries(kinds)) {
    if (entries.length <= LIMITS[kind]) continue
    const files = []
    for (const entry of entries) {
      const info = lstatSync(entry.file, { throwIfNoEntry: false })
      if (info?.isFile()) files.push({ ...entry, built: info.mtimeMs })
    }
    files.sort((a, b) => b.built - a.built)
    for (const { hash, file } of files.slice(LIMITS[kind])) {
      if (used.has(hash)) continue
      try { unlinkSync(file) }
      catch (e) { if (e.code !== 'ENOENT') failure ??= e }
    }
  }
  if (failure) throw failure
}

// Call only from the preview queue, between builds. The work is synchronous so a
// stopping service cannot release its lock halfway through. The first call scans
// what earlier sessions left. A failure is logged and never reaches the game.
export function createPruner(dir) {
  let wait = 0
  return manifests => {
    if (wait-- > 0) return
    wait = RELOADS_PER_SCAN - 1
    try { prune(dir, manifests) }
    catch (e) { if (e.code !== 'ENOENT') console.error('Could not remove old preview files. ' + e.message) }
  }
}
