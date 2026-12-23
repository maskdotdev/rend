// Checks update downloads against real loopback servers that misbehave.
// Usage: node --test --test-timeout=20000 tests/ota-fetch.mjs
import assert from 'node:assert/strict'
import { getEventListeners, once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { httpSource } from '../platform/updates/fetch.mjs'
import { MAX_HEAD } from '../platform/updates/manifest.mjs'

const HASH = 'ab'.repeat(32)
const OBJECT = `object ${HASH.slice(0, 12)}`
const MIB = 1024 * 1024
const fill = (size, value = 7) => new Uint8Array(size).fill(value)

/// `requests` lists what arrived. `closed` settles when the first response ends or loses its connection.
async function serve(t, respond) {
  const requests = []
  const closed = Promise.withResolvers()
  const server = createServer((request, response) => {
    requests.push(request)
    response.on('error', () => {})
    response.on('close', () => closed.resolve({ finished: response.writableFinished }))
    respond(request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return { url: `http://127.0.0.1:${server.address().port}`, requests, closed: closed.promise }
}

const refuses = (promise, message) => assert.rejects(promise, { name: 'Error', message })

test('downloads the head and objects from fixed paths under the base', async t => {
  const feed = await serve(t, (request, response) => response.end(request.url))
  for (const [base, prefix] of [['', '/'], ['/', '/'], ['/a/b', '/a/b/'], ['/a/b/', '/a/b/']]) {
    const source = httpSource(feed.url + base)
    const path = `${prefix}objects/${HASH}`
    assert.equal(Buffer.from(await source.head()).toString(), `${prefix}head.json`)
    assert.equal(Buffer.from(await source.object(HASH, path.length)).toString(), path)
  }
  for (const { method, headers } of feed.requests) {
    assert.equal(method, 'GET')
    assert.equal(headers['cache-control'], 'no-cache')
    for (const name of ['cookie', 'authorization', 'referer']) assert.equal(headers[name], undefined)
  }
})

test('returns exactly the bytes sent, in a buffer of their own', async t => {
  const large = fill(3 * MIB).map((_, i) => i * 31)
  let head = fill(5)
  const feed = await serve(t, (request, response) => response.end(request.url === '/head.json' ? head : large))
  const source = httpSource(feed.url)
  for (const size of [5, 1, MAX_HEAD]) {
    head = fill(size, size)
    const bytes = await source.head()
    assert.equal(bytes.constructor, Uint8Array)
    assert.deepEqual(bytes, head)
    assert.equal(bytes.buffer.byteLength, size)
  }
  assert.ok(Buffer.from(await source.object(HASH, large.length)).equals(large))
})

test('accepts only plain HTTPS and loopback bases', () => {
  const fetcher = () => assert.fail('fetched')
  for (const url of ['https://example.test', 'https://example.test:8443/x/', 'http://127.0.0.1:1/base',
    'http://localhost:1', 'http://[::1]:1/']) httpSource(url, { fetcher })
  for (const [url, message] of [
    ...['', '/base', 'head.json', '//127.0.0.1/', undefined, null, new URL('https://example.test')]
      .map(url => [url, /absolute URL/]),
    ...['http://example.test', 'http://127.0.0.1.example.test', 'http://localhost.example.test', 'http://10.0.0.1',
      'http://0.0.0.0', 'ftp://127.0.0.1', 'file:///tmp/feed', 'data:,x'].map(url => [url, /HTTPS, or HTTP on loopback/]),
    ...['https://user@example.test', 'https://:word@example.test', 'http://127.0.0.1@example.test']
      .map(url => [url, /credentials|loopback/]),
    ...['https://example.test/?a=1', 'https://example.test/?', 'https://example.test/#a', 'https://example.test/#']
      .map(url => [url, /query or fragment/]),
  ]) assert.throws(() => httpSource(url, { fetcher }), message, String(url))
})

test('refuses invalid arguments without a request', async () => {
  for (const timeout of [0, -1, 1.5, NaN, Infinity, 2 ** 31, '10', null]) {
    assert.throws(() => httpSource('https://example.test', { timeout }), /invalid update timeout/)
  }
  assert.throws(() => httpSource('https://example.test', { fetcher: null }), /invalid update fetcher/)
  const source = httpSource('https://example.test', { fetcher: () => assert.fail('fetched') })
  for (const hash of [undefined, '', HASH.slice(1), HASH + 'a', HASH.toUpperCase(), HASH + '\n', '../head.json', [HASH]]) {
    await refuses(source.object(hash, 1), 'invalid object hash')
  }
  for (const size of [undefined, 0, -1, 1.5, NaN, Infinity, '1', 16 * MIB + 1]) {
    await refuses(source.object(HASH, size), 'invalid object size')
  }
})

test('refuses every status but 200', async t => {
  let status
  const feed = await serve(t, (_, response) => response.writeHead(status).end())
  const source = httpSource(feed.url)
  for (status of [201, 204, 206, 304, 403, 404, 500, 503]) await refuses(source.head(), `head.json failed with HTTP ${status}`)
  await refuses(source.object(HASH, 1), `${OBJECT} failed with HTTP 503`)
})

test('never follows a redirect', async t => {
  let status
  const feed = await serve(t, (_, response) => response.writeHead(status, { location: '/elsewhere' }).end('x'))
  for (status of [301, 302, 303, 307, 308]) await refuses(httpSource(feed.url).head(), 'head.json was redirected')
  assert.ok(feed.requests.every(({ url }) => url === '/head.json'))
  // Browsers report these instead.
  for (const response of [{ type: 'opaqueredirect', status: 0 }, { type: 'basic', status: 200, redirected: true }]) {
    await refuses(httpSource(feed.url, { fetcher: async () => response }).head(), 'head.json was redirected')
  }
})

test('refuses a declared length before reading the body', async t => {
  let length
  const feed = await serve(t, (_, response) => {
    response.writeHead(200, { 'content-length': length }).write('x') // the rest never comes
  })
  const source = httpSource(feed.url)
  length = MAX_HEAD + 1
  await refuses(source.head(), `head.json declares ${length} bytes, over the limit of ${MAX_HEAD}`)
  assert.deepEqual(await feed.closed, { finished: false })
  for (length of [99, 101]) await refuses(source.object(HASH, 100), `${OBJECT} declares ${length} bytes, expected 100`)
})

test('refuses a chunked body of the wrong length', async t => {
  let body
  const feed = await serve(t, (_, response) => {
    response.write(body.subarray(0, 1))
    response.end(body.subarray(1))
  })
  const source = httpSource(feed.url)
  body = fill(100)
  assert.deepEqual(await source.object(HASH, 100), body)
  await refuses(source.object(HASH, 101), `${OBJECT} ended after 100 of 101 bytes`)
  await refuses(source.object(HASH, 99), `${OBJECT} is larger than 99 bytes`)
  body = fill(MAX_HEAD + 1)
  await refuses(source.head(), `head.json is larger than ${MAX_HEAD} bytes`)
})

test('refuses an empty body', async t => {
  const feed = await serve(t, (_, response) => {
    response.flushHeaders() // chunked, without a declared length
    response.end()
  })
  await refuses(httpSource(feed.url).head(), 'head.json is empty')
  await refuses(httpSource(feed.url).object(HASH, 1), `${OBJECT} is empty`)
  const fetcher = async () => new Response(null)
  await refuses(httpSource(feed.url, { fetcher }).head(), 'head.json is empty')
})

test('hangs up on an endless body', async t => {
  const feed = await serve(t, (_, response) => {
    const more = () => { while (!response.destroyed && response.write(fill(4096))); }
    response.on('drain', more)
    more()
  })
  await refuses(httpSource(feed.url).head(), `head.json is larger than ${MAX_HEAD} bytes`)
  assert.deepEqual(await feed.closed, { finished: false })
})

test('refuses compressed responses, and bounds one a browser decoded silently', async t => {
  let encoding = 'gzip'
  const feed = await serve(t, (_, response) => {
    response.writeHead(200, { 'content-encoding': encoding }).end(encoding === 'gzip' ? gzipSync(fill(MIB)) : 'plain')
  })
  await refuses(httpSource(feed.url).head(), 'head.json has unsupported content encoding gzip')
  const fetcher = async (...args) => new Response((await fetch(...args)).body) // hides every header
  await refuses(httpSource(feed.url, { fetcher }).head(), `head.json is larger than ${MAX_HEAD} bytes`)
  encoding = 'identity'
  assert.equal(Buffer.from(await httpSource(feed.url).head()).toString(), 'plain')
})

test('one deadline covers headers and body, and hangs up', async t => {
  for (const respond of [
    () => {},
    (_, response) => response.flushHeaders(),
    (_, response) => {
      const drip = setInterval(() => response.write('x'), 20) // never idle for long
      response.on('close', () => clearInterval(drip))
    },
  ]) {
    const feed = await serve(t, respond)
    await refuses(httpSource(feed.url, { timeout: 200 }).head(), 'head.json timed out after 200 ms')
    assert.deepEqual(await feed.closed, { finished: false })
  }
})

test('the deadline holds for a fetcher that ignores its signal', async () => {
  let signal
  const fetcher = (_, options) => {
    signal = options.signal
    return new Promise(() => {})
  }
  await refuses(httpSource('https://example.test', { timeout: 20, fetcher }).head(), 'head.json timed out after 20 ms')
  assert.ok(signal.aborted)
})

test('a caller can cancel before the headers or during the body, which hangs up', async t => {
  const downloads = [
    (source, options) => source.head(options),
    (source, options) => source.object(HASH, 100, options),
  ]
  for (const download of downloads) {
    for (const partial of [false, true]) {
      const waiting = Promise.withResolvers()
      const feed = await serve(t, (_, response) => {
        if (partial) response.writeHead(200, { 'content-length': 100 }).write('partial')
        else waiting.resolve()
      })
      const fetcher = async (...args) => {
        const response = await fetch(...args)
        setImmediate(waiting.resolve) // by then the body is being read
        return response
      }
      const controller = new AbortController()
      const { signal } = controller
      const leaving = new Error('leaving')
      const source = httpSource(feed.url, { timeout: 60_000, fetcher })
      const result = assert.rejects(download(source, { signal }), error => error === leaving)
      await waiting.promise
      controller.abort(leaving)
      await result
      assert.deepEqual(await feed.closed, { finished: false })
      assert.equal(getEventListeners(signal, 'abort').length, 0)
    }
  }
})

test('cancelling ends a fetcher that ignores its signal, and later downloads send nothing', async () => {
  const signals = []
  const fetcher = (_, options) => {
    signals.push(options.signal)
    return new Promise(() => {})
  }
  const source = httpSource('https://example.test', { timeout: 60_000, fetcher })
  const controller = new AbortController()
  const { signal } = controller
  const result = refuses(source.head({ signal }), 'leaving')
  controller.abort(new Error('leaving'))
  await result
  await refuses(source.head({ signal }), 'leaving')
  await refuses(source.object(HASH, 1, { signal }), 'leaving')
  assert.deepEqual(signals.map(({ aborted }) => aborted), [true])
})

test('leaves no listener on the signal, however a download ends', async t => {
  let status = 200
  const feed = await serve(t, (_, response) => { if (status) response.writeHead(status).end('x') })
  const source = httpSource(feed.url, { timeout: 200 })
  const { signal } = new AbortController()
  const listeners = () => getEventListeners(signal, 'abort').length
  const first = source.head({ signal })
  assert.equal(listeners(), 1)
  await first
  assert.equal(listeners(), 0)
  for (const [next, message] of [[503, 'head.json failed with HTTP 503'], [0, 'head.json timed out after 200 ms']]) {
    status = next
    await refuses(source.head({ signal }), message)
    assert.equal(listeners(), 0)
  }
})

test('reports a lost or refused connection', async t => {
  const feed = await serve(t, (_, response) => {
    response.writeHead(200, { 'content-length': 100 })
    response.write('partial', () => setTimeout(() => response.destroy(), 50))
  })
  await assert.rejects(httpSource(feed.url).object(HASH, 100), error => {
    assert.match(error.message, new RegExp(`^${OBJECT} was interrupted after 7 bytes: .`))
    return error.cause instanceof Error
  })

  const gone = createServer().listen(0, '127.0.0.1')
  await once(gone, 'listening')
  const { port } = gone.address()
  gone.close()
  await once(gone, 'close')
  await refuses(httpSource(`http://127.0.0.1:${port}`).head(), 'head.json could not be fetched: ECONNREFUSED')
})

test('asks for no cache, credentials or redirects, and works after a failure', async () => {
  const calls = []
  // Browsers reject fetch when it is called as a method of anything but the window.
  const fetcher = async function (url, { signal, ...options }) {
    assert.equal(this, undefined)
    calls.push([url, options])
    if (calls.length === 1) throw new TypeError('Load failed')
    return new Response(`head ${calls.length}`)
  }
  const { head } = httpSource('https://example.test/feed', { fetcher })
  await refuses(head(), 'head.json could not be fetched: Load failed')
  assert.equal(Buffer.from(await head()).toString(), 'head 2')
  assert.equal(Buffer.from(await head()).toString(), 'head 3')
  const options = { cache: 'no-store', credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer' }
  assert.deepEqual(calls, Array(3).fill(['https://example.test/feed/head.json', options]))
})
