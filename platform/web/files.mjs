// Only the first files are needed to open the game. The rest wait for a room or a track to ask for them.
let sizes
async function openFiles(element) {
  sizes = new Map(JSON.parse(element.textContent))
  const data = {}, pending = []
  for (const path of sizes.keys()) {
    const name = { zlib: "code", rpk: "art", snd: "sounds" }[path.split(".").pop()]
    if (!name) break
    pending.push(bytesOf(path).then(bytes => { data[name] = new Uint8Array(bytes) }))
  }
  await Promise.all(pending)
  return data
}

async function bytesOf(path, options) {
  const kind = { zlib: "the game", rpk: "the artwork", snd: "the sounds", mp3: "the music" }[path.split(".").pop()] ?? "a picture"
  let bytes
  try {
    // Match a same-site preload without crossorigin. Otherwise WebKit asks for the file twice.
    const response = await window.fetch(path, { mode: "no-cors", credentials: "include", redirect: "error", ...options })
    if (response.ok) bytes = await response.arrayBuffer()
  } catch (error) {
    if (options?.signal?.aborted) throw error
  }
  if (bytes && bytes.byteLength === sizes.get(path)) return bytes
  // An immutable file can stay broken in the cache even after a reload. Pictures already retry this way.
  if (!options?.cache) return bytesOf(path, { ...options, cache: "reload" })
  throw Error(`Could not load ${kind}. ${bytes ? "The file has the wrong size. " : ""}Reload the page to try again.`)
}

// Pictures retry and music can go on to another track. Say what went wrong without stopping play.
async function fetch(path, options) {
  const bytes = await bytesOf(path, options).catch(error => {
    if (!options.signal.aborted) {
      const notice = document.createElement("output")
      notice.textContent = error.message
      document.getElementById("app").append(notice)
      setTimeout(() => notice.remove(), 5000)
    }
    throw error
  })
  return { ok: true, arrayBuffer: () => bytes }
}
