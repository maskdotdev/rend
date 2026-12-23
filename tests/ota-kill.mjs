// Kills an installed shell at every transition of an update and of a withdrawal, then relaunches it.
// The updater, store, downloads, publisher, processes and disk are real. The window and game are a
// fake in tests/fixtures/ota-kill.mjs, so this proves nothing about a real window or power loss.
// Usage: node --test --test-timeout=60000 tests/ota-kill.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'
import { ROLES } from '../platform/updates/manifest.mjs'
import { initPublisher, publish, withdraw } from '../tools/ota/publisher.mjs'

const TRANSITIONS = ['fetched', 'verified', 'staged', 'trial', 'presented', 'confirmed']
const SHELL = fileURLToPath(new URL('./fixtures/ota-kill.mjs', import.meta.url))
const SCORE = 2 // checkpoint word
const AFTER_EXPIRY = 30 // days
const base64 = bytes => Buffer.from(bytes).toString('base64')

function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0])
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  return new Uint8Array(Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 4 + 1) * height))), chunk('IEND', Buffer.alloc(0)),
  ]))
}

// The fake game reads the last byte of its module. A correct tap is worth `n` hundred points, so the
// next tap shows which rules are running.
const files = n => ({
  game: Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, 3, 1, 0x6e, n),
  lake: png(8, 8),
  atlas: png(1024, 512),
  material: new TextEncoder().encode(JSON.stringify({ water: n, glow: 1, exposure: 1, hue: 0 })),
})

/// Serves the publisher's public folder. `down` drops every connection, `head` replaces head.json.
async function serve(t, folder) {
  const feed = { url: '', down: false, head: null, requests: [] }
  const server = createServer((request, response) => {
    feed.requests.push(request.url)
    if (feed.down) return request.socket.destroy()
    if (!/^\/(head\.json|objects\/[0-9a-f]{64})$/.test(request.url)) return response.writeHead(404).end()
    response.end(request.url === '/head.json' && feed.head || readFileSync(join(folder, request.url)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  feed.url = `http://127.0.0.1:${server.address().port}`
  return feed
}

const progress = ({ state, paused }) => ({ state, paused })

/// A publisher, its feed and one installed shell with release 1 built in.
async function install(t) {
  const root = mkdtempSync(join(tmpdir(), 'rend-kill-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'publisher')
  const key = await initPublisher(dir)
  const { manifest, head } = await publish(dir, files(1))
  const objects = Object.entries(files(1)).map(([role, bytes]) => [manifest.files[role].sha256, base64(bytes)])
  const feed = await serve(t, join(dir, 'public'))
  const shell = join(root, 'shell.json')
  writeFileSync(shell, JSON.stringify({
    store: join(root, 'store'), url: feed.url, key: base64(key),
    base: { head: base64(head), files: Object.fromEntries(objects) },
  }))

  let highWater = 0
  const app = {
    dir, feed,
    saves: null, // what the next launch may restore, or null for a new game

    /// Runs `steps` in a new process. Returns the report of each step, the points `reached` during the
    /// update, and what a tap was `worth`. Checks what must hold for every launch.
    async launch(steps, plan = {}) {
      feed.requests = []
      // node:sqlite warns on every launch, which would bury a real error.
      const options = process.execArgv.filter(arg => !arg.startsWith('--test'))
      options.push('--disable-warning=ExperimentalWarning')
      const child = spawn(process.execPath, [...options, SHELL, shell, JSON.stringify({ steps, ...plan })], {
        stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000,
      })
      const [output, errors, ended] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')])
      assert.deepEqual(ended, plan.kill ? [null, 'SIGKILL'] : [0, null], `the shell stopped early\n${output}${errors}`)

      const run = { reached: [] }
      for (const { step, at, result, ...line } of output.trim().split('\n').map(line => JSON.parse(line))) {
        if (at) {
          if (step === 'update') run.reached.push({ at, ...line })
          continue
        }
        run[step] = { ...result, ...line }
        const { status, screen } = line
        assert.equal(screen.held, false, `${step} left the game held`)
        assert.equal(status.revision, screen.revision, `${step} shows another revision than it reports`)
        assert.ok(status.highWater >= highWater, `high water fell from ${highWater} to ${status.highWater}`)
        assert.ok(status.highWater >= status.sequence, 'high water is below the active sequence')
        highWater = status.highWater
      }
      const { boot, update, tap, save } = run
      if (boot) {
        const shown = progress(boot.screen)
        if (app.saves?.length === 1) assert.deepEqual(shown, app.saves[0], 'boot changed the save')
        else if (app.saves) assert.ok(app.saves.some(one => isDeepStrictEqual(one, shown)), 'boot lost the save')
        if (update) assert.deepEqual(progress(update.screen), shown, 'the update changed the game in progress')
        app.saves = [shown]
      }
      if (tap) run.worth = tap.screen.state[SCORE] - (update ?? boot).screen.state[SCORE]
      if (save) app.saves = [progress(save.screen)]
      return run
    },
  }

  const first = await app.launch(['boot', 'tap', 'pause', 'save'])
  assert.deepEqual([first.boot.outcome, first.boot.sequence, first.worth], ['installed', 1, 100])
  assert.deepEqual([app.saves[0].state[SCORE], app.saves[0].paused], [100, true])
  return app
}

/// The outcome of a step, with the sequences reported by both the result and the status.
function settled({ error, outcome, sequence, highWater, status }) {
  assert.equal(error, undefined)
  assert.deepEqual([sequence, highWater], [status.sequence, status.highWater])
  return [outcome, sequence, highWater]
}

function assertDownloads({ requests }, { downloaded, bytes }, { files: descriptors }) {
  const paths = downloaded.map(role => `/objects/${descriptors[role].sha256}`)
  assert.deepEqual([...requests].sort(), ['/head.json', ...paths].sort())
  assert.equal(bytes, downloaded.reduce((sum, role) => sum + descriptors[role].size, 0))
}

/// The release was fetched but neither tried nor downloaded again.
function assertUntouched({ requests }, { boot, update }) {
  assert.deepEqual(requests, ['/head.json'])
  assert.deepEqual(update.screen.installs, boot.screen.installs)
}

// `worth` is what a tap is worth before the change, after it, and after the release that follows.
const CHANGES = {
  update: {
    from: 1, worth: [100, 200, 100],
    outcome: 'updated', release: dir => publish(dir, files(2)),
    then: 'withdrawn', follow: dir => withdraw(dir, 1),
  },
  withdrawal: {
    from: 2, worth: [200, 100, 300],
    outcome: 'withdrawn', release: dir => withdraw(dir, 1),
    then: 'updated', follow: dir => publish(dir, files(3)),
  },
}

for (const [name, { from, worth, outcome, release, then, follow }] of Object.entries(CHANGES)) {
  for (const at of TRANSITIONS) {
    test(`${name} killed at ${at}`, async t => {
      const app = await install(t)
      const { dir, feed } = app
      if (from === 2) {
        await publish(dir, files(2))
        const { update } = await app.launch(['boot', 'update', 'tap', 'save'])
        assert.deepEqual(settled(update), ['updated', 2, 2])
      }
      const to = from + 1
      const claimed = TRANSITIONS.indexOf(at) >= TRANSITIONS.indexOf('trial')
      const confirmed = at === 'confirmed'
      const abandoned = claimed && !confirmed
      const active = confirmed ? to : from

      // The player taps once during the download, so the game on screen is ahead of the last save.
      const { manifest } = await release(dir)
      const [saved] = app.saves
      const { boot, reached } = await app.launch(['boot', 'update'], { kill: ['update', at], live: true })
      const passed = reached.filter(point => point.at !== 'install')
      assert.deepEqual(passed.map(point => point.at), TRANSITIONS.slice(0, TRANSITIONS.indexOf(at) + 1))
      for (const point of passed.slice(1)) assert.equal(point.sequence, to, point.at)
      const live = progress(passed[0].screen)
      assert.equal(live.state[SCORE], saved.state[SCORE] + worth[0])
      for (const { at: point, screen } of passed) {
        assert.deepEqual(progress(screen), live, point)
        const presented = point === 'presented' || point === 'confirmed'
        assert.equal(screen.revision !== boot.screen.revision, presented, `${point} shows the wrong release`)
        if (presented) assert.ok(screen.held, `${point} came after the release of the hold`)
      }

      // A confirmed release keeps the tap. An abandoned trial may fall back to the last save.
      app.saves = confirmed ? [live] : abandoned ? [saved, live] : [saved]
      feed.down = true
      const recovered = await app.launch(['boot'], { days: AFTER_EXPIRY })
      assert.deepEqual(feed.requests, [], 'recovery used the network')
      assert.deepEqual([recovered.boot.outcome, recovered.boot.sequence], [abandoned ? 'recovered' : 'booted', active])
      const { highWater } = recovered.boot.status
      if (claimed) assert.equal(highWater, to)
      else assert.ok(highWater === from || highWater === to, `high water is ${highWater}`)

      // Nothing was saved since, so this shows that the recovery itself was kept.
      const offline = await app.launch(['boot', 'update', 'tap', 'save'])
      assert.deepEqual([offline.boot.outcome, offline.boot.sequence], ['booted', active])
      assert.match(offline.update.error, /head\.json/)
      assertUntouched(feed, offline)
      assert.equal(offline.worth, worth[confirmed ? 1 : 0])

      // The same head is still served. Nothing but an unclaimed release may be tried again.
      feed.down = false
      const retry = await app.launch(['boot', 'update', 'tap', 'save'])
      if (claimed) {
        assert.deepEqual(settled(retry.update), [abandoned ? 'blocked' : 'current', active, to])
        assertUntouched(feed, retry)
      } else {
        assert.deepEqual(settled(retry.update), [outcome, to, to])
        assertDownloads(feed, retry.update, manifest)
      }
      assert.equal(retry.worth, worth[abandoned ? 0 : 1])
      const again = await app.launch(['boot', 'update'])
      assert.deepEqual(settled(again.update), [abandoned ? 'blocked' : 'current', abandoned ? from : to, to])
      assertUntouched(feed, again)

      // A newer signed release always gets through, and then the killed one is stale.
      const next = await follow(dir)
      const moved = await app.launch(['boot', 'update', 'tap', 'save'])
      assert.deepEqual(settled(moved.update), [then, to + 1, to + 1])
      assertDownloads(feed, moved.update, next.manifest)
      assert.equal(moved.worth, worth[2])
      feed.head = readFileSync(join(dir, 'history', `${to}.json`))
      const replayed = await app.launch(['boot', 'update', 'tap', 'save'])
      assert.ok(replayed.update.error || replayed.update.outcome === 'blocked', 'an old head was accepted')
      assertUntouched(feed, replayed)
      assert.equal(replayed.worth, worth[2])

      feed.down = true
      const last = await app.launch(['boot'], { days: AFTER_EXPIRY })
      assert.deepEqual(settled(last.boot), ['booted', to + 1, to + 1])
      assert.deepEqual(feed.requests, [])
    })
  }
}

test('a release that dies while loading stays abandoned when its recovery is killed too', async t => {
  const app = await install(t)
  const { dir, feed } = app
  await publish(dir, files(2))
  await app.launch(['boot', 'update'], { kill: ['update', 'install'] })
  for (let i = 0; i < 2; i++) await app.launch(['boot'], { kill: ['boot', 'install'] })

  const { boot, update, worth } = await app.launch(['boot', 'update', 'tap', 'save'])
  assert.deepEqual([boot.sequence, boot.highWater, worth], [1, 2, 100])
  assert.deepEqual(settled(update), ['blocked', 1, 2])
  assertUntouched(feed, { boot, update })

  await publish(dir, files(3))
  const fixed = await app.launch(['boot', 'update', 'tap'])
  assert.deepEqual([...settled(fixed.update), fixed.worth], ['updated', 3, 3, 300])
})
