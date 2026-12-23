// Checkout-local development service. Only compiled web files are public.
// A random bearer token in the private session file authorizes control.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preview } from './preview.mjs'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const home = join(root, '.rend', 'preview')
const dir = join(home, 'objects')
const session = join(home, 'session.json')
const lock = join(home, 'owner')
const options = JSON.parse(process.argv[2])
const web = options.targets.includes('web')
const token = randomBytes(32).toString('hex')
const shell = new Set(['/index.html', '/app.mjs', '/host.mjs', '/game.mjs', '/input.mjs', '/renderer.mjs', '/stage.css', '/wisp.svg'])
const types = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.wasm': 'application/wasm', '.vert': 'text/plain', '.frag': 'text/plain',
}
let app, url, owner = false, stopping

function claim() {
  mkdirSync(dir, { mode: 0o700, recursive: true })
  try {
    const pid = Number(readFileSync(lock, 'utf8'))
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0) }
      catch (e) {
        if (e.code !== 'ESRCH') throw e
        unlinkSync(lock)
      }
    }
  } catch (e) { if (e.code !== 'ENOENT') throw e }
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
    owner = true
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error('A preview is already starting or running. Use ./rend live status.')
    throw e
  }
}

// Every caller shares one shutdown and its result.
function stop() {
  return stopping ??= shutdown()
}

// The session, lock and port stay until cleanup ends. A second stop can then
// wait for it, and a new preview cannot start in the meantime.
async function shutdown() {
  let result = { ok: true }
  try { await app?.close() }
  catch (e) {
    console.error(e.message)
    process.exitCode = 1
    result = { ok: false, error: e.message }
  }
  server.close()
  if (owner) {
    try {
      if (JSON.parse(readFileSync(session, 'utf8')).token === token) unlinkSync(session)
    } catch (e) { if (e.code !== 'ENOENT') console.error(e.message) }
    rmSync(lock, { force: true })
    owner = false
  }
  const timer = setTimeout(() => server.closeAllConnections(), 500)
  timer.unref()
  return result
}

async function body(req, limit) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Expected JSON.')
  let size = 0
  const parts = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('Request too large.')
    parts.push(chunk)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}

function json(res, result, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(result))
}

async function route(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; frame-ancestors 'none'; base-uri 'none'")
  if (url !== 'http://' + req.headers.host || (req.headers.origin && req.headers.origin !== url)) {
    return json(res, { ok: false, error: 'Origin refused.' }, 403)
  }
  const path = req.url.split('?')[0]
  const control = req.method === 'POST' && path === '/api'
  if (!app || (stopping && !control)) return json(res, { ok: false, error: 'Preview unavailable.' }, 503)
  if (control) {
    if (req.headers.authorization !== 'Bearer ' + token) return json(res, { ok: false, error: 'Unauthorized.' }, 401)
    const request = await body(req, 4096)
    if (request.op === 'stop') return json(res, await stop())
    if (stopping) return json(res, { ok: false, error: 'Preview is stopping.' }, 503)
    return json(res, await app.request(request))
  }
  if (web && req.method === 'POST' && /^\/ack\/[a-f0-9]{32}$/.test(path)) {
    const ok = app.receive(path.slice(5), await body(req, 32 * 1024 * 1024))
    return json(res, { ok }, ok ? 200 : 404)
  }
  if (web && req.method === 'GET') {
    if (path === '/events') return app.join(res)
    const name = path === '/' ? '/index.html' : path
    const artifact = /^\/art\/[a-f0-9]{16}\.(png|wasm|vert|frag)$/.test(name)
    if (artifact || shell.has(name)) {
      const file = artifact ? join(dir, name.slice(5)) : join(root, 'platform/web', name)
      const contents = await readFile(file)
      if (artifact) res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
      res.setHeader('Content-Type', types[extname(name)])
      res.setHeader('Content-Length', contents.length)
      return res.end(contents)
    }
  }
  res.writeHead(404)
  res.end()
}

const server = createServer((req, res) => {
  route(req, res).catch(e => {
    if (res.headersSent || res.destroyed) return res.end()
    if (e.code === 'ENOENT') { res.writeHead(404); return res.end() }
    json(res, { ok: false, error: e.message }, 400)
  })
})
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

try {
  claim()
  server.listen(options.port, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + server.address().port
  app = preview({ ...options, root, dir, url })
  const result = await app.start()
  if (!stopping) {
    const data = { pid: process.pid, url, token, targets: options.targets, paused: options.paused }
    writeFileSync(session + '.tmp', JSON.stringify(data), { mode: 0o600 })
    renameSync(session + '.tmp', session)
    process.send?.(result)
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
  // The launcher may remove this checkout as soon as it hears of the failure.
  await stop()
  if (process.connected) process.send({ ok: false, error: e.message })
}
