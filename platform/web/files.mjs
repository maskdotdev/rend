/** The files a page on a site needs to open the game, one after the other like the bundle of an offline page. */
export async function openFiles(list) {
  return new Uint8Array(await new Blob(await Promise.all(list.map(bytesOf))).arrayBuffer())
}

async function bytesOf([path, size]) {
  // The browser may keep such a file for ever. If what it has is broken, ask the site once more.
  for (const cache of ["default", "reload"]) {
    try {
      // The mode of a preload without crossorigin. WebKit would fetch the file twice for any other.
      const response = await fetch(path, { mode: "no-cors", credentials: "include", cache })
      const bytes = response.ok && await response.arrayBuffer()
      if (bytes?.byteLength === size) return bytes
    } catch { /* the connection broke */ }
  }
  throw Error("Part of the game did not arrive. Reload the page to try again.")
}
