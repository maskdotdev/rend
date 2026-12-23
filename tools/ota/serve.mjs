// Read-only loopback origins for the internal update demo. One serves the publisher's public folder,
// the other an installed web shell. Each answers a fixed set of names. Neither checks signatures or
// hashes, because clients must refuse a bad feed on their own.
import { once } from 'node:events'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { MAX_HEAD } from '../../platform/updates/manifest.mjs'
import { MAX_OBJECT } from '../../platform/updates/store.mjs'

const HOST = '127.0.0.1'
const FEED = /^\/(head\.json|objects\/[0-9a-f]{64})$/
const SHELL = new RegExp('^/(' + [
  'index\\.html', 'shell\\.css', 'web\\.mjs', 'sw\\.js', 'config\\.json', 'wisp\\.svg', 'favicon\\.ico',
  'shaders/stage\\.(vert|frag)', 'base/head\\.json', 'base/objects/[0-9a-f]{64}',
  'platform/web/(game|renderer|host|input)\\.mjs', 'platform/updates/[a-z][a-z0-9-]*\\.mjs',
].join('|') + ')$')
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.vert': 'text/plain; charset=utf-8', '.frag': 'text/plain; charset=utf-8',
}

/** Serves /head.json and /objects/<sha256> from the public folder. Any origin may read them. */
export async function serveFeed(dir, { port = 0 } = {}) {
  return serve(dir, port, path => FEED.test(path) && path, {
    'Access-Control-Allow-Origin': '*',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'cross-origin',
  })
}

/** Serves an installed web shell. Its pages may connect only to themselves and to `feed`. */
export async function serveShell(dir, { port = 0, feed } = {}) {
  // The exact pattern also keeps anything but an origin out of the policy header.
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d*$/.test(feed) || !URL.canParse(feed)) {
    throw new Error(`The feed must be an origin like http://${HOST}:61923, got ${feed}.`)
  }
  return serve(dir, port, path => {
    // Only the page takes a query, such as ?paused=1.
    if (/^\/(index\.html)?(\?|$)/.test(path)) return '/index.html'
    return SHELL.test(path) && path
  }, {
    // Verified game files reach the renderer as blob URLs.
    'Content-Security-Policy': [
      "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self'",
      "img-src 'self' blob:", `connect-src 'self' blob: ${feed}`,
      "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join('; '),
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
}

async function serve(dir, port, find, headers) {
  const root = await realpath(dir)
  let host

  async function route(req, res) {
    // Clients keep verified copies themselves. The HTTP cache must never bring back an older file.
    for (const [name, value] of Object.entries({
      ...headers, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    })) res.setHeader(name, value)
    // Refuses pages that reach this port through a DNS name of their own.
    if (req.headers.host !== host) return refuse(res, 403, 'Host refused.')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD')
      return refuse(res, 405, 'Only GET and HEAD are allowed.')
    }
    const path = find(req.url) // Never decoded, so an encoded name matches nothing.
    const file = path && await load(join(root, path), req.method)
    if (!file) return refuse(res, 404, 'Not found.')
    if (file.oversize) return refuse(res, 500, 'File exceeds the installed game limit.')
    send(res, 200, TYPES[extname(path)] ?? 'application/octet-stream', file.bytes, file.size)
  }

  const server = createServer((req, res) => {
    route(req, res).catch(error => {
      console.error(error.message)
      refuse(res, 500, `Could not read the file (${error.code ?? error.name}).`)
    })
  })
  server.listen(port, HOST)
  try { await once(server, 'listening') }
  catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error(`Port ${port} is already in use on ${HOST}.`, { cause: error })
    throw error
  }
  host = `${HOST}:${server.address().port}`

  let closed
  return {
    url: 'http://' + host,
    // Cuts open downloads, as a server that went away would.
    close: () => closed ??= new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    }),
  }
}

// Check the open file before allocating its buffer. Keeping the same handle across the read
// makes the length and bytes agree even if the publisher switches the head in the meantime.
async function load(file, method) {
  let handle
  try {
    // Nonblocking, or a pipe would hang here. Windows has neither flag.
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const info = await handle.stat()
    if (!info.isFile() || await realpath(file) !== file) return
    const { size } = info
    if (size > (file.endsWith('/head.json') ? MAX_HEAD : MAX_OBJECT)) return { oversize: true }
    if (method === 'HEAD') return { size }
    const bytes = Buffer.allocUnsafe(size)
    for (let at = 0; at < size;) {
      const { bytesRead } = await handle.read(bytes, at, size - at, at)
      if (!bytesRead) throw new Error('File ended before its stated length.')
      at += bytesRead
    }
    return { bytes, size }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error
  } finally {
    await handle?.close()
  }
}

function refuse(res, status, message) {
  send(res, status, 'text/plain; charset=utf-8', Buffer.from(message + '\n'))
}

function send(res, status, type, bytes, size = bytes.length) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': size })
  res.end(bytes) // Node leaves out the body for HEAD.
}
