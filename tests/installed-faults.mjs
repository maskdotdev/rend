// Feeds both installed games a forged head, a damaged file and a stalled download, then a healthy
// release. Chromium also runs out of storage once. Each fault must leave the old game playable.
// Needs a launched Playwright browser and a fresh lab that offers aurora, with neither origin running.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { ROLES, sha256 } from '../platform/updates/manifest.mjs'
import { inspect, origins } from '../tools/ota/project.mjs'
import { serveShell } from '../tools/ota/serve.mjs'
import { IDLE } from '../tools/preview/actions.mjs'
import { preparePage, readRecord } from './installed-page.mjs'

const [STEP_MS, BOOT_MS, RUN_MS] = [30_000, 90_000, 300_000] // a first native launch may take a minute
const SCORE = 2 // checkpoint word
const PART = 64 * 1024 // what a stalled download delivers
const HEAD = '/head.json'
const DOWNLOADING = ['fetched', 'verified'] // the steps before the files are complete

// These run in Node for the native shell and in the page for the web shell. Playwright sends them as
// text, so they may use nothing else from this file. `qa` is what boot returned, on either side.
async function boot({ module, data }) {
  const { play } = await import(module)
  const qa = { steps: [], problems: [] }
  qa.session = await play({
    data, canvas: globalThis.document?.querySelector('#qa'), paused: true, interval: 0,
    onError: error => qa.problems.push(error.message),
    onClose: reason => qa.problems.push('closed: ' + reason),
    transition: async name => { qa.steps.push(name) },
  })
  return qa
}

async function update(qa) {
  qa.steps.length = 0
  try {
    const { outcome, downloaded } = await qa.session.update()
    return { outcome, downloaded, steps: [...qa.steps] }
  } catch (error) {
    return { outcome: 'refused', reason: error.message, cause: error.cause?.name, steps: [...qa.steps] }
  }
}

/// Plays the calls, then returns the last frame beside what the session believes and has complained of.
async function perform(qa, calls) {
  let frame
  for (const call of calls) frame = await qa.session.call(call)
  return { ...qa.session.status(), shown: frame.revision, state: frame.state, problems: qa.problems }
}

function within(label, work, ms = STEP_MS) {
  let timer
  const expired = new Promise((_, reject) => {
    timer = setTimeout(reject, ms, new Error(`${label} took longer than ${ms / 1000} seconds`))
  })
  return Promise.race([work, expired]).finally(() => clearTimeout(timer))
}

/// Serves only the paths in `files`. `fault` names one path, and either other `bytes` for it or the
/// clients still `waiting`: then no body ever ends, and `reached` resolves once each has asked.
async function openFeed(files, { url, port }) {
  const requests = { native: [], web: [] }
  const server = createServer((req, res) => {
    const client = req.headers.origin === url ? 'web' : 'native' // only a page sends its origin
    requests[client].push(req.url)
    const fault = feed.fault?.path === req.url ? feed.fault : null
    const bytes = req.method === 'GET' ? fault?.bytes ?? files.get(req.url) : undefined
    res.writeHead(bytes ? 200 : 404, {
      'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', Connection: 'close',
      'Content-Length': bytes?.length ?? 0, 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff',
    })
    if (!bytes || !fault?.waiting) return res.end(bytes)
    res.write(bytes.subarray(0, PART))
    if (fault.waiting.delete(client) && !fault.waiting.size) fault.reached.resolve()
  })
  const feed = {
    fault: null,
    take: client => requests[client].splice(0),
    sever: () => server.closeAllConnections(),
    close: () => new Promise(done => { server.close(done); server.closeAllConnections() }),
  }
  await once(server.listen(port, '127.0.0.1'), 'listening')
  return feed
}

/// Returns what was seen, ready for JSON. `lowStorage.tested` says whether a real quota was hit.
export async function faults({ browser, dir, sequence }) {
  const { url, feed: feedUrl } = await origins(dir)
  const { manifest } = await inspect(dir)
  assert.deepEqual([manifest.sequence, manifest.action], [sequence, 'update'], 'publish aurora before this check')
  const pathOf = role => '/objects/' + manifest.files[role].sha256
  const files = new Map()
  for (const path of [HEAD, ...ROLES.map(pathOf)]) files.set(path, await readFile(join(dir, 'publisher/public', path)))
  const [head, lake] = [files.get(HEAD), files.get(pathOf('lake'))]
  const { payload, signature } = JSON.parse(head)
  const forged = Buffer.from(JSON.stringify({ payload, signature: (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1) }))
  assert.equal(forged.length, head.length)
  const damaged = lake.with(lake.length >> 1, lake[lake.length >> 1] ^ 1)
  const kind = browser.browserType().name()
  const report = { browser: `${kind} ${browser.version()}` }
  const [pageErrors, closers] = [[], []]
  async function run() {
    const feed = await openFeed(files, { url, port: Number(new URL(feedUrl).port) })
    closers.push(() => feed.close())
    const shell = await serveShell(join(dir, 'installed/web'), { port: Number(new URL(url).port), feed: feedUrl })
    closers.push(() => shell.close())
    const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 })
    closers.push(() => context.close())
    const page = await context.newPage()
    page.on('pageerror', error => pageErrors.push(error.message))
    await preparePage(page, url)

    // Chromium may go on using the free space it saw earlier, so the quota has to be there before the
    // game opens its store. Saves and the game module fit. The lake does not.
    const quota = lake.length >> 1
    const cdp = kind === 'chromium' ? await context.newCDPSession(page) : null
    await cdp?.send('Storage.overrideQuotaForOrigin', { origin: url, quotaSize: quota })

    const data = join(dir, 'data/faults')
    const { key } = JSON.parse(await readFile(join(dir, 'installed/web/config.json'), 'utf8'))
    const opening = boot({ module: pathToFileURL(join(dir, 'installed/native/native.mjs')).href, data })
    closers.push(() => opening.then(({ session }) => session.close(), () => {})) // even if it opens late
    const loading = page.evaluateHandle(boot, { module: url + '/web.mjs' })
    const [game, tab] = await within('Boot', Promise.all([opening, loading]), BOOT_MS)
    const both = async (label, job, arg) => {
      const [native, web] = await within(label, Promise.all([job(game, arg), tab.evaluate(job, arg)]))
      return { native, web }
    }
    /// Both clients must show this release and score, after any calls.
    async function expectGame(label, { sequence, revision }, highWater, score, calls = [IDLE]) {
      const seen = await both(label, perform, calls)
      for (const [client, { state, unsaved, ...rest }] of Object.entries(seen)) {
        assert.deepEqual({ ...rest, score: state[SCORE] },
          { sequence, highWater, revision, shown: revision, problems: [], score }, `${label}: ${client}`)
      }
      assert.deepEqual(seen.web.state, seen.native.state, label + ': web and native disagree')
      assert.deepEqual(pageErrors, [], label + ': page errors')
    }

    /// Each result must have this outcome, these steps and exactly these downloads behind it.
    function examine(label, results, { outcome = 'refused', reason = /^$/, steps = DOWNLOADING, roles = ['lake'] }) {
      for (const [client, result] of Object.entries(results)) {
        const name = `${label}: ${client}`
        assert.equal(result.outcome, outcome, `${name} ${result.reason ?? ''}`)
        assert.match(result.reason ?? '', reason, name)
        assert.deepEqual(result.steps, steps, name + ' steps')
        assert.deepEqual(feed.take(client), [HEAD, ...roles.map(pathOf)], name + ' requests')
      }
      return results
    }
    const revisionOf = async bytes => (await sha256(bytes)).slice(0, 16)
    const base = { sequence: 1, revision: await revisionOf(await readFile(join(dir, 'publisher/history/1.json'))) }
    await expectGame('base', base, 1, 0)

    feed.fault = { path: HEAD, bytes: forged }
    report.signature = examine('signature', await both('signature', update),
      { reason: /^head signature does not match the public key$/, steps: [], roles: [] })
    await expectGame('signature', base, 1, 0) // a forged head may not raise the highest sequence either

    feed.fault = { path: pathOf('lake'), bytes: damaged }
    report.damaged = examine('damaged', await both('damaged', update), { reason: /^lake does not match its hash$/ })
    await expectGame('damaged', base, sequence, 0)

    feed.fault = { path: pathOf('lake'), waiting: new Set(['native', 'web']), reached: Promise.withResolvers() }
    let settled = false
    const updates = both('stalled update', update)
    updates.then(() => { settled = true }, () => { settled = true }) // awaited below, unless a check fails first
    await within('Both lake requests', feed.fault.reached.promise)
    const tap = [1, 2].map(op => ({ ...IDLE, op, x: 345, y: 290, pointer: 2 }))
    await expectGame('stalled tap', base, sequence, 100, tap)
    // Look in both stores without asking either game to save. Killing a stalled client must
    // not lose progress just because a file is slow.
    const deadline = performance.now() + 5000
    do {
      const [native, web] = await Promise.all([
        readFile(join(data, 'state.json'), 'utf8').then(JSON.parse), readRecord(page, key),
      ])
      if (native.active.save.state[SCORE] === 100 && web.active.save.state[SCORE] === 100) {
        assert.deepEqual(native, web, 'the stores disagree while the download is stalled')
        assert.equal(native.highest.sequence, sequence)
        report.savedDuringStall = { score: 100, highWater: sequence }
        break
      }
      await sleep(20)
    } while (performance.now() < deadline)
    assert.ok(report.savedDuringStall, 'the tap was not saved by both clients during the stall')
    assert.equal(settled, false, 'the downloads must still be stalled after the save')
    feed.sever()
    report.stalled = examine('severed', await updates, { reason: /^object [0-9a-f]{12} was interrupted after \d+ bytes/ })
    await expectGame('severed', base, sequence, 100)

    feed.fault = null
    report.lowStorage = { tested: false, reason: 'only Chromium can override the quota of one origin' }
    if (cdp) {
      const { web } = examine('low storage', { web: await within('Low storage', tab.evaluate(update)) },
        { reason: /^Could not save object [0-9a-f]{64}\./ })
      assert.equal(web.cause, 'QuotaExceededError', web.reason)
      await expectGame('low storage', base, sequence, 100)
      await cdp.send('Storage.overrideQuotaForOrigin', { origin: url }) // without a size, this clears it
      report.lowStorage = { tested: true, quota, web }
    }

    const steps = [...DOWNLOADING, 'staged', 'trial', 'presented', 'confirmed']
    report.recovered = examine('healthy', await both('healthy', update), { outcome: 'updated', steps, roles: ['lake', 'material'] })
    await expectGame('healthy', { sequence, revision: await revisionOf(head) }, sequence, 100)
    return { ...report, sequence, score: 100 }
  }

  const [result] = await Promise.allSettled([within('The fault checks', run(), RUN_MS)])
  const cleaned = await Promise.allSettled(closers.map(close => within('Cleanup', close())))
  const errors = [result, ...cleaned].filter(({ status }) => status === 'rejected').map(({ reason }) => reason)
  if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, errors.map(String).join('; '))
  return result.value
}
