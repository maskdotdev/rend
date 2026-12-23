// Kills the installed native and web games at every step of a real update, then launches them again.
// The Blood builds, signed feed, SDL window, WebGL page and stores are all real. The native process
// gets SIGKILL and the page's renderer is crashed. Neither is a power loss, and the browser itself
// survives, so this does not prove that IndexedDB reached the disk.
// Usage: node tests/installed-kill.mjs [--evidence DIR]
// It opens windows. NODE_PATH may locate an existing Playwright installation.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { text } from 'node:stream/consumers'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { offer, prepare } from '../tools/ota/project.mjs'
import { serveFeed, serveShell } from '../tools/ota/serve.mjs'

import { preparePage } from './installed-page.mjs'

const SELF = fileURLToPath(import.meta.url)
const ROOT = resolve(SELF, '../..')
const CHILD = '--launch' // how this file starts itself as the native game's process
const NATIVE_MS = 90_000 // a first window may take a minute
const WEB_MS = 60_000
const CRASH_MS = 10_000
const SCORE = 2 // checkpoint word

// What the launch after a kill at each step must find: the outcome, sequence and highest sequence of
// its boot and of its own update, then the score after one more tap. Every game was saved at 100.
// A tap is worth 100 in release 1 and 250 in release 2.
const EXPECTED = {
  fetched: { boot: ['booted', 1, 1], update: ['updated', 2, 2], score: 350 },
  verified: { boot: ['booted', 1, 2], update: ['updated', 2, 2], score: 350 },
  staged: { boot: ['booted', 1, 2], update: ['updated', 2, 2], score: 350 },
  trial: { boot: ['recovered', 1, 2], update: ['blocked', 1, 2], score: 200 },
  presented: { boot: ['recovered', 1, 2], update: ['blocked', 1, 2], score: 200 },
  confirmed: { boot: ['booted', 2, 2], update: ['current', 2, 2], score: 350 },
}
const STEPS = Object.keys(EXPECTED)

/// One launch of an installed game. With `at` it scores, updates and halts at that step, or for
/// 'booted' halts as soon as the game is on screen. Without, it updates, taps and closes. The page gets
/// this function as source text, so it can use nothing above.
async function visit({ shell, data, at }) {
  const report = { reached: [] }
  const saveOf = ({ state, paused }) => ({ state, paused })
  const brief = ({ outcome, sequence, highWater, downloaded, frame }) =>
    ({ outcome, sequence, highWater, downloaded, save: frame ? saveOf(frame) : null })

  // One extra case suspends the first real object response before the updater reads its body.
  // Score and flush inside this interval, then die with the update still waiting for the feed.
  if (at === 'download') {
    const fetch = globalThis.fetch.bind(globalThis)
    globalThis.fetch = async (url, options) => {
      const response = await fetch(url, options)
      if (response.ok && new URL(response.url).pathname.startsWith('/objects/')) {
        report.saved = await tap()
        await globalThis.halt(report)
      }
      return response
    }
  }

  const { play } = await import(shell)
  const session = await play({
    data, canvas: globalThis.document?.querySelector('#qa'), paused: true, interval: 0,
    onResult(result) { report.boot ??= brief(result) },
    async transition(name) {
      report.reached.push(name)
      if (name === at) await globalThis.halt(report)
    },
  })

  if (at === 'booted') await globalThis.halt(report)

  /// Taps the spirit that the tune asks for and waits until that is saved.
  async function tap() {
    const request = { op: 0, x: 0, y: 290, pointer: 2, paused: 2, capture: 0, ticks: 0, expected: 0xffffffff }
    const { state } = await session.call(request)
    request.x = state[9] === 1 ? 345 : 615
    await session.call({ ...request, op: 1 })
    const frame = await session.call({ ...request, op: 2 })
    await session.flush()
    return saveOf(frame)
  }

  if (at && at !== 'download') report.saved = await tap()
  report.update = brief(await session.update())
  report.tapped = await tap()
  await session.close()
  return report
}

/// The native game's process. SIGKILL runs no handlers, so its window only sees stdin end.
async function runChild(plan) {
  const send = report => new Promise((done, fail) => process.send(report, error => error ? fail(error) : done()))
  process.once('disconnect', () => process.exit(1)) // the check has gone
  globalThis.halt = async report => {
    await send(report)
    process.kill(process.pid, 'SIGKILL')
  }
  await send(await visit(plan))
  process.exit()
}

function within(ms, work, problem) {
  let timer
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${problem()} within ${ms / 1000} s`)), ms)
  })
  return Promise.race([work, limit]).finally(() => clearTimeout(timer))
}

/// `running` holds a way to end each process under way.
async function launchNative(temp, running, plan) {
  const child = fork(SELF, [CHILD, JSON.stringify(plan)], {
    detached: true, // a group of its own, which includes the window
    execArgv: [...process.execArgv, '--disable-warning=ExperimentalWarning'], // node:sqlite
    env: { ...process.env, TMPDIR: temp }, // where checkWindows looks for strays
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  const end = () => {
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ }
  }
  running.add(end)
  let report
  child.on('message', message => { report = message })
  try {
    // The window shares stderr, so `close` also waits for the window to go.
    const finished = Promise.all([text(child.stderr), once(child, 'close')])
    const [errors, ended] = await within(NATIVE_MS, finished, () =>
      child.exitCode === null && child.signalCode === null ? 'the native shell did not finish' : 'the window did not follow its shell')
    assert.deepEqual(ended, plan.at ? [null, 'SIGKILL'] : [0, null], `the native shell ended with ${ended}\n${errors}`)
    assert.ok(report, 'the native shell sent no report')
    return report
  } catch (error) {
    end()
    throw error
  } finally {
    running.delete(end)
  }
}

/// A closed shell leaves no window files. A killed one leaves its own, but none from the kill before it.
async function checkWindows(temp, data, killed) {
  const windows = join(data, 'windows')
  const left = await readdir(windows)
  assert.equal(left.length, killed ? 1 : 0, `window directories left behind: ${left.join(', ') || 'none'}`)
  for (const name of left) assert.notEqual((await readdir(join(windows, name))).length, 0, 'the killed window had no files')
  const strays = (await readdir(temp)).filter(name => name.startsWith('rend-ota-'))
  assert.deepEqual(strays, [], 'window files outside the data directory')
}

/// Each launch is a new page. The context keeps the database, as a browser profile would.
async function launchWeb(context, url, plan) {
  const page = await context.newPage()
  await preparePage(page, url)
  await page.evaluate(() => {
    globalThis.halt = report => {
      globalThis.marker = report
      return new Promise(() => {})
    }
  })
  const played = page.evaluate(visit, plan)
  let report
  if (plan.at) {
    const marker = page.waitForFunction(() => globalThis.marker, null, { timeout: WEB_MS })
    report = await Promise.race([
      marker.then(handle => handle.jsonValue()),
      played.then(() => assert.fail(`the page never stopped at ${plan.at}`)),
    ])
    await crash(context, page)
  } else {
    report = await within(WEB_MS, played, () => 'the page did not finish')
  }
  await within(CRASH_MS, page.close(), () => 'the page did not close')
  return report
}

async function crash(context, page) {
  const cdp = await context.newCDPSession(page)
  const crashed = page.waitForEvent('crash', { timeout: CRASH_MS })
  cdp.send('Page.crash').catch(() => {}) // the renderer dies before it can answer
  await crashed
}

/// Kills one new installation at `at` and checks what the next launch makes of it.
async function check(launch, at, changes) {
  const first = await launch({ at })
  const last = at === 'download' ? 'verified' : at
  assert.deepEqual(first.reached, STEPS.slice(0, STEPS.indexOf(last) + 1), 'the update took other steps')
  assert.deepEqual(outcomeOf(first.boot), ['installed', 1, 1], 'first boot')
  assert.deepEqual([first.boot.save.state[SCORE], first.saved.state[SCORE]], [0, 100], 'first tap')

  const { boot, update, tapped } = await launch({})
  const expected = EXPECTED[last]
  assert.deepEqual(outcomeOf(boot), expected.boot, 'boot after the kill')
  assert.deepEqual(boot.save, first.saved, 'the kill changed the save')
  assert.deepEqual(outcomeOf(update), expected.update, 'update after the kill')
  // Files staged before the kill are not downloaded again.
  const missing = update.outcome === 'updated' && at !== 'staged' ? changes : []
  assert.deepEqual([...update.downloaded].sort(), [...missing].sort(), 'downloads after the kill')
  if (update.save) assert.deepEqual(update.save, first.saved, 'the update changed the save')
  assert.equal(tapped.state[SCORE], expected.score, 'score after one more tap')
  return {
    boot: outcomeOf(boot), saved: boot.save.state[SCORE],
    update: outcomeOf(update), downloaded: update.downloaded, score: tapped.state[SCORE],
  }
}

const outcomeOf = ({ outcome, sequence, highWater }) => [outcome, sequence, highWater]

function findChromium() {
  const require = createRequire(import.meta.url)
  try {
    return require(require.resolve('playwright', { paths: [join(ROOT, '.rend/qa'), ROOT] })).chromium
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    throw new Error('Install the browser driver for the installed checks.\n' +
      '  npm install --prefix .rend/qa playwright\n' +
      '  .rend/qa/node_modules/.bin/playwright install chromium', { cause: error })
  }
}

/// Returns the number of failed cases. `defer` registers cleanup, which runs last to first.
/// No further case starts once `signal` has aborted.
async function run(evidence, defer, signal) {
  const chromium = findChromium()
  if (evidence) await mkdir(evidence, { recursive: true }) // fails before the slow builds
  const temp = await mkdtemp(join(tmpdir(), 'rend-installed-'))
  defer(() => rm(temp, { recursive: true, force: true, maxRetries: 5 }))
  const running = new Set()
  defer(() => { for (const end of running) end() })

  const lab = join(temp, 'lab')
  const origins = await prepare(ROOT, lab)
  const { manifest, report: { changes } } = await offer(ROOT, lab, 'bonus')
  assert.equal(manifest.sequence, 2)
  console.log('release 2 changes', changes.join(', '))

  const port = origin => Number(new URL(origin).port)
  const feed = await serveFeed(join(lab, 'publisher', 'public'), { port: port(origins.feed) })
  defer(() => feed.close())
  const site = await serveShell(join(lab, 'installed', 'web'), { port: port(origins.url), feed: origins.feed })
  defer(() => site.close())
  const browser = await chromium.launch({
    args: process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : ['--enable-unsafe-swiftshader'],
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, // or Playwright exits before the cleanup
  })
  defer(() => browser.close())

  const shells = {
    async native(at) {
      const plan = { shell: pathToFileURL(join(lab, 'installed', 'native', 'native.mjs')).href, data: join(temp, 'data-' + at) }
      const launch = async step => {
        const report = await launchNative(temp, running, { ...plan, ...step })
        await checkWindows(temp, plan.data, Boolean(step.at))
        return report
      }
      const found = await check(launch, at, changes)
      // One case is enough to show that kills in a row, with no normal close between, do not add up.
      if (at === STEPS.at(-1)) for (const step of [{ at: 'booted' }, { at: 'booted' }, {}]) await launch(step)
      return found
    },
    async chromium(at) {
      const context = await browser.newContext({ viewport: { width: 960, height: 540 } })
      try {
        return await check(step => launchWeb(context, site.url, { shell: '/web.mjs', ...step }), at, changes)
      } finally {
        await context.close()
      }
    },
  }

  const cases = []
  for (const [shell, play] of Object.entries(shells)) {
    for (const at of [...STEPS, 'download']) {
      try {
        const found = await play(at)
        cases.push({ shell, at, ok: true, ...found })
        console.log('ok    ', shell, 'killed at', at, '|', found.boot.join(' '), '|', found.update.join(' '), '| score', found.score)
      } catch (error) {
        signal.throwIfAborted() // the cleanup ended this case
        cases.push({ shell, at, ok: false, error: redact(error.message, temp) })
        console.error('FAILED', shell, 'killed at', at, '\n', error)
      }
    }
  }

  const failed = cases.filter(({ ok }) => !ok).length
  if (evidence) {
    const file = join(await mkdtemp(join(evidence, 'installed-kill-')), 'report.json')
    await writeFile(file, JSON.stringify({
      ok: !failed, date: new Date().toISOString(), platform: `${process.platform} ${process.arch}`,
      node: process.version, chromium: browser.version(), changes, cases,
    }, null, 2) + '\n')
    console.log('Report in', file)
  }
  console.log(failed ? `FAILED ${failed} of ${cases.length} kills` : `PASS all ${cases.length} kills recovered`)
  return failed
}

/// Leaves out where this ran, and hashes and keys.
function redact(message, temp) {
  return message.replaceAll(temp, '<temp>').replaceAll(ROOT, '<repo>').replaceAll(homedir(), '~')
    .replace(/127\.0\.0\.1:\d+/g, '<loopback>').replace(/[0-9a-f]{32,}/g, '<hash>')
}

async function main() {
  let evidence
  try {
    ({ evidence } = parseArgs({ options: { evidence: { type: 'string' } } }).values)
    if (evidence === '') throw new Error('--evidence needs a directory')
  } catch (error) {
    console.error(error.message + '\nUsage: node tests/installed-kill.mjs [--evidence DIR]')
    process.exit(2)
  }

  const stop = new AbortController()
  const interrupted = once(stop.signal, 'abort').then(() => stop.signal.throwIfAborted())
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => stop.abort(new Error('Stopped by ' + signal)))
  }
  const cleanups = []
  let code = 1
  try {
    const work = run(evidence && resolve(evidence), job => cleanups.unshift(job), stop.signal)
    const failed = await Promise.race([work, interrupted])
    code = failed ? 1 : 0
  } catch (error) {
    console.error(error)
  }
  for (const job of cleanups) {
    try {
      await job()
    } catch (error) {
      console.error('Cleanup failed.', error)
      code = 1
    }
  }
  process.exit(code)
}

if (process.argv[2] === CHILD) await runChild(JSON.parse(process.argv[3]))
else await main()
