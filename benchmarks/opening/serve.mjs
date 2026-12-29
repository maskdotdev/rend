// A page as a player gets it: compressed, over a real connection, at the
// speed of its line. No caching, so every visit is a first one.
import { createServer } from "node:http"
import { gzipSync } from "node:zlib"

/** Serves the pages by name. A rate in Mbit/s spreads each answer over time. */
export async function serve(pages, rate) {
  const packed = Object.fromEntries(Object.entries(pages).map(([name, html]) => [name, gzipSync(html, { level: 9 })]))
  const server = createServer((request, response) => {
    const body = packed[new URL(request.url, "http://localhost").pathname.slice(1)]
    if (!body) return response.writeHead(404).end()
    response.writeHead(200, { "Content-Type": "text/html", "Content-Encoding": "gzip", "Content-Length": body.length, "Cache-Control": "no-store" })
    if (!rate) return response.end(body)
    const began = performance.now()
    let sent = 0
    const timer = setInterval(() => {
      const due = Math.min(body.length, Math.ceil((performance.now() - began) * rate * 125))
      if (due > sent) response.write(body.subarray(sent, sent = due))
      if (sent === body.length) { clearInterval(timer); response.end() }
    }, 4)
    response.on("close", () => clearInterval(timer))
  })
  await new Promise(done => server.listen(0, "127.0.0.1", done))
  return {
    size: name => packed[name].length,
    url: name => `http://127.0.0.1:${server.address().port}/${name}`,
    close() { server.closeAllConnections(); return new Promise(done => server.close(done)) },
  }
}
