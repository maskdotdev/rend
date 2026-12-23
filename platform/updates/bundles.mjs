// A build is an authenticated head. Its four files are only ever handed out verified.
import { ROLES, sha256, verifyFile, verifyHead } from './manifest.mjs'

/// Authenticates a head. `digest` identifies the build, `revision` is its short name for hosts.
export async function openHead(bytes, key) {
  const manifest = await verifyHead(bytes, key)
  const digest = await sha256(bytes)
  const head = new TextDecoder().decode(bytes)
  return { head, digest, revision: digest.slice(0, 16), sequence: manifest.sequence, manifest }
}

export function hashesOf(builds) {
  return new Set(builds.flatMap(({ manifest }) => ROLES.map(role => manifest.files[role].sha256)))
}

/// Finds files in the store, then in the base game that came with the shell.
export function createShelf(store, base, bundled) {
  const inBase = hashesOf([bundled])

  /// Returns verified bytes, or the problem with the last copy. A damaged copy counts as missing.
  async function find(role, file) {
    const places = [{ stored: true, read: () => store.get(file.sha256) }]
    if (inBase.has(file.sha256)) places.push({ stored: false, read: () => base.object(file.sha256, file.size) })
    let problem = `${role} is not on this device`
    for (const { stored, read } of places) {
      try {
        const bytes = await read()
        if (bytes) return { bytes: await verifyFile(role, file, bytes), stored }
      } catch (error) {
        problem = error.message
      }
    }
    return { problem }
  }

  return {
    /// Reads a whole build without a network.
    async load({ manifest }) {
      const files = {}
      for (const role of ROLES) {
        const { bytes, problem } = await find(role, manifest.files[role])
        if (!bytes) throw new Error(problem)
        files[role] = bytes
      }
      return files
    },

    /// Completes a build in the store, downloading only what is missing. Files found in the base are
    /// stored too, because the next shell may bundle others.
    async stage({ manifest }, source) {
      const files = {}
      const downloaded = []
      let total = 0
      for (const role of ROLES) {
        const file = manifest.files[role]
        const found = await find(role, file)
        let bytes = found.bytes
        if (!bytes) {
          bytes = await verifyFile(role, file, await source.object(file.sha256, file.size))
          downloaded.push(role)
          total += bytes.length
        }
        if (!found.stored) await store.put(file.sha256, bytes)
        files[role] = bytes
      }
      return { files, downloaded, bytes: total }
    },
  }
}
