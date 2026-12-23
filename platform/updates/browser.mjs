// Presents verified bundles in the browser. It never downloads anything: the web host reads each
// file back through a blob URL of this page. The update controller calls one method at a time.

import { start } from "../web/host.mjs"
import { parseMaterial } from "./manifest.mjs"

const RENDER = 0, CANCEL = 3, RESUME = 7
const HELD_CONTROL = 4, SUSPENDED = 10 // checkpoint words
const KEEP_MODE = 2
const STILL = { ticks: 0, op: RENDER, x: 0, y: 0, pointer: 0, expected: 0xffffffff, paused: KEEP_MODE, capture: 0 }

const BLOB_ROLES = ["game", "lake", "atlas"]

const blobUrl = (bytes) => URL.createObjectURL(new Blob([bytes]))

/// `options` has canvas, vert and frag, and optionally paused, onInput(frame) and onClose(reason).
export function browserHost({ canvas, vert, frag, paused = false, onInput = () => {}, onClose = () => {} }) {
  const shaders = { vert: blobUrl(vert), frag: blobUrl(frag) }
  const listeners = new AbortController()
  let app = null
  let gl = null // the renderer's context. Asking for it earlier would create it with other settings.
  let active = new Map() // blob URLs by SHA-256. A context restore reads them again.
  let serial = 0 // 0 marks device input
  let closed = false

  const nextId = () => ++serial

  function current() {
    if (closed) throw new Error("host is closed")
    if (!app) throw new Error("no game installed")
    return app
  }

  const call = async (request) => current().call({ ...request, id: nextId() })

  /// Frees the URLs that `kept` does not share.
  function revoke(urls, kept) {
    for (const [digest, url] of urls) if (kept.get(digest) !== url) URL.revokeObjectURL(url)
  }

  function discard(next = new Map()) {
    app?.destroy()
    app = null
    revoke(active, next)
    active = new Map()
  }

  /// Holds the game and returns whether it already shows `save`, so that a swap in place keeps it.
  async function shows(save) {
    if (!app || !save) return false
    try {
      const { state } = await app.hold({ id: nextId(), held: true })
      return state.every((word, i) => word === save.state[i])
    } catch {
      return false // nothing usable is loaded
    }
  }

  /// Resolves with the game held. After a failure, either the previous game is still there and held,
  /// or nothing is loaded. Both accept another install.
  async function install({ manifest, files, revision }, save) {
    if (closed) throw new Error("host is closed")
    if (gl?.isContextLost()) throw new Error("WebGL context lost")
    const { water, glow, exposure, hue } = parseMaterial(files.material)
    const next = new Map()
    let loaded = false
    try {
      const urls = { ...shaders }
      for (const role of BLOB_ROLES) {
        const { sha256 } = manifest.files[role]
        if (!next.has(sha256)) next.set(sha256, active.get(sha256) ?? blobUrl(files[role]))
        urls[role] = next.get(sha256)
      }

      // The web host carries the state on screen into the new game. When that is not the save, as in
      // a rollback after probes, the old game could refuse it, so begin with a new one.
      if (!await shows(save)) {
        if (closed) throw new Error("host is closed")
        discard(next)
        app = start(canvas, onInput, true, { installed: true })
        gl = canvas.getContext("webgl2")
      }
      await current().load({ ...urls, revision, material: [water, glow, exposure, hue] }, nextId())
      loaded = true
      await current().hold({ id: nextId(), held: true })
      const frame = save
        ? await current().restore({ id: nextId(), revision, state: save.state, paused: save.paused })
        : await call({ ...STILL, paused: paused ? 1 : 0 })
      revoke(active, next)
      active = next
      return frame
    } catch (error) {
      if (loaded) discard(next)
      revoke(next, active)
      throw error
    }
  }

  function shut() {
    if (closed) return
    closed = true
    listeners.abort()
    discard()
    for (const url of Object.values(shaders)) URL.revokeObjectURL(url)
  }

  // A page kept for the back button returns intact, so only a final exit counts.
  window.addEventListener("pagehide", ({ persisted }) => {
    if (persisted) return
    shut()
    onClose("page closed")
  }, { signal: listeners.signal })

  return {
    install,
    call,

    /// Returns a frame that can be restored. A press ends here, as it would after any hold, and a
    /// hidden page's game resumes, though its clock stays stopped until the page is shown.
    async hold() {
      const held = current()
      let frame = await held.hold({ id: nextId(), held: true })
      try {
        if (frame.state[HELD_CONTROL]) frame = await call({ ...STILL, op: CANCEL })
        if (frame.state[SUSPENDED]) frame = await call({ ...STILL, op: RESUME })
        return frame
      } catch (error) {
        held.release() // a failed hold must not leave the game stuck
        throw error
      }
    },

    async release() { app?.release() },
    async close() { shut() },
  }
}
