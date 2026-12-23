// Plays signed updates on both installed shells: the native window and WebGL in a real browser.
// The project, servers, sessions and stores are the ones people use. All of it lives in a scratch
// directory. Leave the game window alone while this runs, because a click in it counts as play.
// Usage: ./tools/check-ota --live [--browser chromium|webkit] [--samples N] [--evidence DIR]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { subscribe } from 'node:diagnostics_channel'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { ROLES } from '../platform/updates/manifest.mjs'
import { offer, prepare, rollback } from '../tools/ota/project.mjs'
import { OLD } from '../tools/ota/routes.mjs'
import { serveFeed, serveShell } from '../tools/ota/serve.mjs'
import { IDLE } from '../tools/preview/actions.mjs'
import { preparePage } from './installed-page.mjs'
import { offline as checkOffline } from './installed-offline.mjs'
import { faults } from './installed-faults.mjs'
import { gallery } from './installed-report.mjs'

const { values: options } = parseArgs({ options: {
  browser: { type: 'string', default: 'chromium' },
  samples: { type: 'string', default: '0' },
  evidence: { type: 'string' },
} })
const samples = Number(options.samples)
if (!Number.isInteger(samples) || samples < 0 || samples > 100) {
  console.error('--samples takes a whole number from 0 to 100')
  process.exit(2)
}
if (!['chromium', 'webkit'].includes(options.browser)) {
  console.error('--browser takes chromium or webkit')
  process.exit(2)
}

const root = fileURLToPath(new URL('..', import.meta.url))
const CLIENTS = ['native', 'web']
const [LEFT, RIGHT] = [345, 615]
const SCORE = 2 // checkpoint word
const LIMIT = 90_000 // a first native launch may take a minute

// Sequence 1 is the installed base, so these are signed as 2 to 6. `plays` is the release on screen
// afterwards. `repainted` says whether the same checkpoint must look different, where that is certain.
const STEPS = [
  { name: 'art', example: 'aurora', outcome: 'updated', plays: 2, roles: ['lake', 'material'], repainted: true, tap: RIGHT, score: 200 },
  { name: 'rules', example: 'bonus', outcome: 'updated', plays: 3, roles: ['game'], tap: RIGHT, score: 450 },
  { name: 'broken', example: 'broken', outcome: 'rolled-back', plays: 3, roles: ['game'], repainted: false, score: 450 },
  { name: 'lights', example: 'lights', outcome: 'refused', plays: 3, roles: [], repainted: false, score: 450,
    reason: /needs lights, which this shell does not have/ },
  { name: 'withdrawal', target: 1, outcome: 'withdrawn', plays: 6, roles: [], repainted: true, tap: LEFT, score: 550 },
]

// These run in Node for the native shell and in the page for the web shell, each with its own
// `globalThis.qa`. Playwright sends them as text, so they may use nothing else from this file.

async function boot({ module, data }) {
  const { play } = await import(module)
  const qa = globalThis.qa = { marks: {}, problems: [] }
  qa.session = await play({
    data, canvas: globalThis.document?.querySelector('#qa'), paused: true, interval: 0,
    onResult: result => { qa.booted ??= result },
    onError: error => qa.problems.push(error.message),
    onClose: reason => qa.problems.push('closed: ' + reason),
    transition: async name => { qa.marks[name] = performance.now() },
  })
  return qa.booted
}

/// `activationMs` runs from complete files to a confirmed game, or to the old one being back.
async function update() {
  const { session } = globalThis.qa
  const marks = globalThis.qa.marks = {}
  const start = performance.now()
  let result
  try {
    result = await session.update()
  } catch (error) {
    result = { outcome: 'refused', ...session.status(), downloaded: [], bytes: 0, reason: error.message }
  }
  const end = performance.now()
  const ms = duration => Math.round(duration * 100) / 100
  return {
    ...result, totalMs: ms(end - start),
    activationMs: marks.staged === undefined ? null : ms((marks.confirmed ?? end) - marks.staged),
  }
}

const call = async request => globalThis.qa.session.call(request)
const close = async () => globalThis.qa?.session?.close()
const problems = async () => globalThis.qa.problems

function describeWebGL() {
  const gl = document.querySelector('#qa').getContext('webgl2')
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const byClient = async job => Object.fromEntries(await Promise.all(CLIENTS.map(async name => [name, await job(name)])))

/// Alternate genuinely different signed games. The first two offers warm the object store.
/// Only the in-game checks are timed. Publication, captures and Playwright are outside these spans.
async function measure(both, state) {
  const rows = []
  for (let i = 0; i < samples + 2; i++) {
    const example = i % 2 ? 'bonus' : 'aurora'
    const { manifest } = await offer(root, dir, example)
    const results = await both('timed swap', update)
    const row = { sequence: manifest.sequence, example }
    for (const name of CLIENTS) {
      const { outcome, sequence, bytes, activationMs, totalMs, frame } = results[name]
      assert.deepEqual([outcome, sequence], ['updated', manifest.sequence])
      assert.deepEqual(frame.state, state)
      if (i >= 2) assert.equal(bytes, 0, 'a cached swap downloaded content')
      row[name] = { bytes, totalMs, activationMs }
    }
    rows.push(row)
  }
  const warmup = rows.splice(0, 2)
  const summary = {}
  for (const name of CLIENTS) {
    const stats = metric => {
      const sorted = rows.map(row => row[name][metric]).sort((a, b) => a - b)
      const at = q => sorted[Math.ceil(q * samples) - 1]
      return { p50: at(0.5), p95: at(0.95), max: at(1) }
    }
    const totalMs = stats('totalMs')
    summary[name] = { totalMs, activationMs: stats('activationMs') }
    console.log(`${name} · ${samples} cached swaps · p50 ${totalMs.p50} ms · p95 ${totalMs.p95} ms`)
  }
  return { warmup, rows, summary }
}

async function within(label, work) {
  const timer = new AbortController()
  const expired = delay(LIMIT, null, { signal: timer.signal }).then(() => {
    throw new Error(`${label} took longer than ${LIMIT / 1000} seconds`)
  })
  try {
    return await Promise.race([work, expired])
  } finally {
    timer.abort()
  }
}

/// One digest over every name and byte, to prove that updates leave an installed shell alone.
async function fingerprint(dir) {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(entry => !entry.isDirectory())
  const paths = files.map(entry => join(entry.parentPath, entry.name)).sort()
  let baseBytes = 0, shellBytes = 0
  const lines = await Promise.all(paths.map(async path => {
    const name = relative(dir, path)
    const bytes = await readFile(path)
    if (name.startsWith('base' + sep)) baseBytes += bytes.length
    else shellBytes += bytes.length
    return `${sha256(bytes)} ${name}\n`
  }))
  return { files: paths.length, shellBytes, baseBytes, sha256: sha256(lines.join('')) }
}

/// Launch one more copy with the incompatible profile from the delivery report. Preserve the
/// bundled game, its digest and key. Capability refusal must happen before writing any state.
async function incompatible() {
  const native = join(dir, 'installed/native'), old = join(scratch, 'old'), data = join(scratch, 'old-data')
  const path = join(native, 'config.json')
  const config = JSON.parse(await readFile(path))
  await cp(native, old, { recursive: true, filter: name => name !== path })
  await writeFile(join(old, 'config.json'), JSON.stringify({ ...config, profile: OLD }), { flag: 'wx' })
  const { play } = await import(pathToFileURL(join(old, 'native.mjs')))
  const reason = 'update needs wasm, which this shell does not have'
  await assert.rejects(async () => {
    const game = await play({ data, interval: 0 })
    await game.close()
  }, { message: reason })
  assert.deepEqual((await readdir(data)).filter(name => name !== 'windows' && name !== 'lock'), [])
  assert.deepEqual(await readdir(join(data, 'windows')), [])
  return { profile: OLD.name, outcome: 'refused', reason }
}

/// Both hosts must show the same game, down to its draw packets.
function agree(frames, label) {
  for (const field of ['revision', 'paused', 'state', 'hash', 'draws', 'activated', 'command']) {
    assert.deepEqual(frames.web[field], frames.native[field], `${label}: web and native disagree on ${field}`)
  }
  return frames.native
}

function decodePNG({ png }, label) {
  const bytes = Buffer.from(String(png).split(',')[1] ?? '', 'base64')
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a', `${label} is not a PNG`)
  assert.ok(bytes.length > 10_000, `${label} looks empty, it has ${bytes.length} bytes`)
  return bytes
}

function loadDriver() {
  const require = createRequire(import.meta.url)
  try {
    return require(require.resolve('playwright', { paths: [join(root, '.rend/qa'), root] }))[options.browser]
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    console.error('Install the browser driver for the live checks.\n' +
      '  npm install --prefix .rend/qa playwright\n' +
      '  .rend/qa/node_modules/.bin/playwright install ' + options.browser)
    process.exit(1)
  }
}

const driver = loadDriver()
let folder
if (options.evidence) {
  await mkdir(options.evidence, { recursive: true })
  folder = await mkdtemp(join(resolve(options.evidence), `installed-${options.browser}-`))
  console.log('Evidence in', folder)
}
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'rend-installed-')))
const dir = join(scratch, 'demo') // prepare() creates it whole
// Run last to first. A build stopped by a signal may still be writing for a moment.
const closers = [() => rm(scratch, { recursive: true, force: true, maxRetries: 5 })]
const report = {
  ok: false, date: new Date().toISOString(), browser: options.browser,
  platform: `${process.platform} ${process.arch}`, node: process.version, steps: [],
}

async function run() {
  console.log('building the installed shells')
  const { url, feed } = await prepare(root, dir)
  const installed = await byClient(name => fingerprint(join(dir, 'installed', name)))
  assert.equal(installed.native.baseBytes, installed.web.baseBytes, 'both shells need the same bundled game')
  report.installed = installed

  const feedServer = await serveFeed(join(dir, 'publisher', 'public'), { port: Number(new URL(feed).port) })
  closers.push(() => feedServer.close())
  const shell = await serveShell(join(dir, 'installed', 'web'), { port: Number(new URL(url).port), feed })
  closers.push(() => shell.close())

  // What the feed was really asked for. Only a page sends its origin.
  const requests = { native: [], web: [] }
  subscribe('http.server.request.start', ({ request }) => {
    if ('http://' + request.headers.host === feed) requests[request.headers.origin === url ? 'web' : 'native'].push(request.url)
  })
  report.incompatible = await within('Old shell', incompatible())
  assert.deepEqual(requests.native, [], 'an incompatible shell contacted the feed')
  console.log('old shell  refused     missing wasm, no feed request or save')

  const gpu = process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : ['--enable-unsafe-swiftshader']
  const browser = await driver.launch({
    args: options.browser === 'chromium' ? gpu : [],
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, // the cleanup below closes it
  })
  closers.push(() => browser.close())
  report.browser += ' ' + browser.version()
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 })
  const pageErrors = []
  let offline = false // then failed requests are expected on the console
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error' && !offline) pageErrors.push(message.text()) })

  const sources = {
    native: { module: pathToFileURL(join(dir, 'installed', 'native', 'native.mjs')).href, data: join(dir, 'data') },
    web: { module: url + '/web.mjs' },
  }
  const both = (label, job, arg = () => undefined) => within(label, byClient(name =>
    name === 'web' ? page.evaluate(job, arg(name)) : job(arg(name))))
  const start = async label => {
    await preparePage(page, url)
    return both(label, boot, name => sources[name])
  }
  closers.push(close) // the native session, the page goes with its browser

  const revisions = [] // by sequence, from the signed bytes
  const signedHead = async sequence => {
    const bytes = await readFile(join(dir, 'publisher', 'history', `${sequence}.json`))
    const head = sha256(bytes)
    revisions[sequence] = head.slice(0, 16)
    return { sequence, head, headBytes: bytes.length }
  }

  /// Checks the outcome on each client and returns what the report keeps of it.
  function examine(label, results, expected, files = {}) {
    return Object.fromEntries(CLIENTS.map(name => {
      const { outcome, sequence, highWater, revision, downloaded, bytes, reason, activationMs, totalMs } = results[name]
      assert.deepEqual({ outcome, sequence, highWater, revision, downloaded, bytes }, expected,
        `${label}: ${name} ${reason ?? ''}`)
      const sizes = Object.fromEntries(downloaded.map(role => [role, files[role].size]))
      return [name, { outcome, sequence, highWater, revision, downloaded: sizes, bytes, activationMs, totalMs, reason }]
    }))
  }

  const look = async label => {
    const frames = await both(label, call, () => ({ ...IDLE, capture: 1 }))
    const pictures = await byClient(name => decodePNG(frames[name], `${label}: ${name} capture`))
    return { ...agree(frames, label), pictures }
  }

  async function tap(label, x) {
    const contact = { ...IDLE, x, y: 290, pointer: 2 }
    agree(await both(label, call, () => ({ ...contact, op: 1 })), label + ' press')
    agree(await both(label, call, () => ({ ...contact, op: 2 })), label + ' release')
  }

  /// Ends a step: score, release and pictures on both clients, and nothing complained.
  async function finish(entry, score, sequence) {
    const { name } = entry
    const shown = await look(name)
    assert.equal(shown.state[SCORE], score, name + ': score')
    assert.equal(shown.revision, revisions[sequence], name + ': revision on screen')
    assert.equal(shown.paused, true, name + ': the game should stay paused')
    assert.deepEqual(await both(name, problems), { native: [], web: [] }, name + ': problems')
    assert.deepEqual(pageErrors, [], name + ': page errors')
    Object.assign(entry, { score, draws: shown.draws, frameHash: shown.hash.toString(16).padStart(8, '0') })
    if (folder) {
      entry.pictures = await byClient(async client => {
        const file = `${report.steps.length + 1}-${name}-${client}.png`
        await writeFile(join(folder, file), shown.pictures[client])
        return file
      })
    }
    report.steps.push(entry)
    const { native, web } = entry.clients
    console.log(name.padEnd(10), native.outcome.padEnd(11), `release ${sequence}, score ${score}, ${native.bytes} content bytes` +
      (native.activationMs === undefined || native.activationMs === null ? '' :
        `, activated in ${native.activationMs} ms native and ${web.activationMs} ms web`))
    return shown
  }

  const bundled = await signedHead(1)
  const booted = await start('base')
  report.renderer = await page.evaluate(describeWebGL)
  const base = { sequence: 1, highWater: 1, revision: revisions[1], downloaded: [], bytes: 0 }
  const first = { name: 'base', signed: bundled, clients: examine('base', booted, { outcome: 'installed', ...base }) }
  await tap('base', LEFT)
  let before = await finish(first, 100, 1)
  assert.deepEqual(requests, { native: [], web: [] }, 'the base game must not need the feed')

  let highWater = 1
  for (const [index, step] of STEPS.entries()) {
    const { name, example, target, outcome, plays, roles, repainted, reason, score } = step
    const signed = index + 2
    const { manifest, report: change } = target ? await rollback(dir, target) : await offer(root, dir, example)
    assert.equal(manifest.sequence, signed, name + ': signed sequence')
    const { files } = manifest
    const entry = { name, signed: { ...await signedHead(signed), action: manifest.action, change: change.kind } }
    if (outcome !== 'refused') highWater = signed // a shell only remembers what it could run

    for (const client of CLIENTS) requests[client].length = 0
    const results = await both(name, update)
    const bytes = roles.reduce((sum, role) => sum + files[role].size, 0)
    entry.clients = examine(name, results,
      { outcome, sequence: plays, highWater, revision: revisions[plays], downloaded: roles, bytes }, files)
    const asked = ['/head.json', ...ROLES.filter(role => roles.includes(role)).map(role => '/objects/' + files[role].sha256)]
    for (const client of CLIENTS) {
      const label = `${name}: ${client}`
      assert.deepEqual(requests[client], asked, label + ' requests to the feed')
      const { route } = change.shells.find(shell => shell.name === client)
      assert.equal(route, outcome === 'refused' ? 'shell-update' : 'ota', label + ' route in the change report')
      if (outcome === 'rolled-back') assert.ok(results[client].reason, label + ' gave no reason')
      if (reason) assert.match(results[client].reason, reason, label)
    }

    const after = await look(name)
    assert.deepEqual(after.state, before.state, name + ': the update changed the progress')
    for (const client of CLIENTS) {
      const same = after.pictures[client].equals(before.pictures[client])
      if (repainted !== undefined) assert.equal(!same, repainted, `${name}: ${client} picture changed`)
      entry.clients[client].repainted = !same
    }
    if (step.tap) await tap(name, step.tap)
    before = await finish(entry, score, plays)
  }

  // Both sessions start again from disk, with nobody to ask.
  offline = true
  await both('close', close)
  await feedServer.close()
  const last = { sequence: 6, highWater: 6, revision: revisions[6], downloaded: [], bytes: 0 }
  const entry = { name: 'offline', clients: examine('offline', await start('offline'), { outcome: 'booted', ...last }) }
  for (const [client, result] of Object.entries(await both('offline', update))) {
    assert.equal(result.outcome, 'refused', client + ' updated without a feed')
    assert.match(result.reason, /head\.json could not be fetched/, client)
    entry.clients[client].laterUpdate = result.reason
  }
  const { state, hash } = await finish(entry, 550, 6)
  assert.deepEqual({ state, hash }, { state: before.state, hash: before.hash }, 'offline: the restart changed the game')
  if (samples) {
    const restarted = await serveFeed(join(dir, 'publisher', 'public'), { port: Number(new URL(feed).port) })
    closers.push(() => restarted.close())
    offline = false
    report.benchmark = await measure(both, state)
    await restarted.close()
  }
  await both('close', close)

  await shell.close()
  // A different profile takes a new art update through the ordinary UI, then reopens
  // the game from its service worker with both origins unavailable.
  const art = await offer(root, dir, 'aurora')
  report.faults = await faults({ browser, dir, sequence: art.manifest.sequence })
  console.log('both games played through a stalled download and refused a bad signature and damaged object')
  if (report.faults.lowStorage.tested) console.log('the web game recovered after exceeding its storage quota')
  report.offline = await within('Service worker', checkOffline({ browser, dir, folder, sequence: art.manifest.sequence }))
  console.log('reopened the web app with both servers stopped and scored again')

  assert.deepEqual(await byClient(name => fingerprint(join(dir, 'installed', name))), installed, 'an installed shell changed')
}

const stopped = Promise.withResolvers()
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => stopped.reject(new Error('Stopped by ' + signal)))
}
const failures = []
await Promise.race([run(), stopped.promise]).catch(error => failures.push(error))
for (const clean of closers.reverse()) {
  await within('Cleanup', clean()).catch(error => failures.push(error))
}

report.ok = !failures.length
if (failures.length) report.errors = failures.map(error => error.message)
if (folder) {
  // Messages may name local directories. Longer paths go first, since one can contain another.
  let text = JSON.stringify(report, null, 2) + '\n'
  for (const [path, name] of [
    [scratch, '<scratch>'], [scratch.replace(/^\/private/, ''), '<scratch>'], [folder, '<evidence>'],
    [resolve(root), '<checkout>'], [homedir(), '~'],
  ]) text = text.replaceAll(path, name)
  await writeFile(join(folder, 'report.json'), text)
  if (report.ok) await writeFile(join(folder, 'index.html'), gallery(report))
}
for (const error of failures) console.error(error)
if (report.ok) console.log(`PASS: ${report.steps.length} steps on native and ${report.browser} (${report.renderer})`)
process.exit(report.ok ? 0 : 1) // nothing left over may keep a failed run alive
