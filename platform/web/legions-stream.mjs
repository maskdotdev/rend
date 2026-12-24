// The response contains a Wasm program followed by packed field words.
// HTTP handles any Brotli decoding. All lengths below are decoded bytes.
// Keep only the unread part of the current chunk while Wasm starts up.
export async function loadLegions(file, programSize, artWords, programSHA, artSHA) {
  if (!Number.isInteger(programSize) || programSize < 8 || programSize > 512 * 1024) throw new Error("Bad game size")
  if (!Number.isInteger(artWords) || artWords < 1 || artWords > 512 * 1024) throw new Error("Bad field size")
  if (!globalThis.crypto?.subtle) throw new Error("Open the game over HTTPS or localhost to verify the download")

  async function verify(bytes, expected, name) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    const hex = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("")
    if (hex !== expected) throw new Error("Damaged " + name)
  }

  // Every content change gets a different filename. Even when navigating
  // from Watch to Play reloads the shell, reuse the same verified bytes.
  const response = await fetch(file, { mode: "same-origin", cache: "force-cache" })
  if (!response.ok || !response.body) {
    response.body?.cancel().catch(() => {})
    throw new Error("Game download failed (HTTP " + response.status + ")")
  }
  let reader = response.body.getReader()
  let rest = new Uint8Array(0)
  let started = false

  function cancel() {
    reader?.cancel().catch(() => {})
    reader = rest = null
  }
  async function pull() {
    while (!rest.length) {
      const { done, value } = await reader.read()
      if (!reader) throw new Error("Download cancelled")
      if (done) return false
      rest = value
    }
    return true
  }
  async function fill(target) {
    for (let at = 0; at < target.length;) {
      if (!await pull()) throw new Error("Truncated download")
      const part = rest.subarray(0, target.length - at)
      target.set(part, at)
      at += part.length
      rest = rest.subarray(part.length)
    }
  }
  async function readInto(destination) {
    if (started || !reader) throw new Error("Field stream already used")
    started = true
    try {
      if (!(destination instanceof Uint8Array) || destination.length !== artWords * 4) throw new Error("Bad field buffer")
      await fill(destination)
      if (await pull()) throw new Error("Trailing data after the field")
      await verify(destination, artSHA, "field")
      if (!reader) throw new Error("Download cancelled")
      reader.releaseLock()
      reader = rest = null
    } catch (error) {
      cancel()
      throw error
    }
  }

  try {
    const program = new Uint8Array(programSize)
    await fill(program)
    await verify(program, programSHA, "game")
    return { program, field: { words: artWords, readInto }, cancel }
  } catch (error) {
    cancel()
    throw error
  }
}
