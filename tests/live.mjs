// A real preview, with a disposable source tree. Never edits the caller's game.
// NODE_PATH may locate an existing Playwright installation.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { emulatorID, simulatorID } from '../tools/preview/devices.mjs'
import { PREVIEW_WORKSPACE } from '../tools/preview/build.mjs'
import { instrument, measurePace } from '../benchmarks/preview/pace.mjs'

const { values: options } = parseArgs({ options: {
  browser: { type: 'string', default: 'chromium' },
  samples: { type: 'string', default: '0' },
  pace: { type: 'string' },
  evidence: { type: 'string' },
  'web-only': { type: 'boolean' },
  mobile: { type: 'string' },
  windows: { type: 'boolean' },
} })
const samples = Number(options.samples)
assert.ok(Number.isSafeInteger(samples) && samples >= 0 && samples <= 100)
const pace = Number(options.pace ?? 0)
if (options.pace !== undefined && (!Number.isInteger(pace) || pace < 1 || pace > 300)) {
  console.error('--pace takes 1 to 300 whole seconds')
  process.exit(2)
}
assert.ok(['chromium', 'webkit'].includes(options.browser))
const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
let playwright
try {
  playwright = require.resolve('playwright', { paths: [join(root, '.rend/qa'), root] })
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
  console.error('Install the browser driver for the live checks.\n' +
    '  npm install --prefix .rend/qa playwright\n' +
    '  .rend/qa/node_modules/.bin/playwright install ' + options.browser)
  process.exit(1)
}
const driver = require(playwright)[options.browser]
const exec = promisify(execFile)
const native = !options['web-only']
const phones = options.mobile ? [...new Set(options.mobile.split(','))] : []
assert.ok(phones.every(name => name === 'ios' || name === 'android') && (!phones.length || native))
assert.ok(!options.windows || native)
const names = native ? ['native', 'web', ...phones] : ['web']
if (options.windows) names.push('windows')
const env = { ...process.env, BLOOD: (await exec(join(root, 'rend'), ['blood-path'])).stdout.trim() }
const linker = join(root, '.rend/llvm/bin/wasm-ld')
if (!env.BLOOD_WASM_LD && existsSync(linker)) env.BLOOD_WASM_LD = linker
// The scratch tree has no Windows app of its own.
if (options.windows) env.REND_WINDOWS_HOST = resolve(root, env.REND_WINDOWS_HOST || '.rend/windows/RendPreview.exe')
const scratch = await mkdtemp(join(tmpdir(), 'rend-play-'))
const here = name => join(scratch, name)
const cli = async (...args) => JSON.parse((await exec(here('tools/preview/test-client'), [...args, '--json'], { env, cwd: scratch })).stdout)
const rules = 'examples/wispwake/src/rules.blood'
const frame = 'examples/wispwake/src/frame.blood'
const shader = 'engine/shaders/stage.frag'
const assets = 'examples/wispwake/assets/'
const material = assets + 'material.json'
const lake = assets + 'lake.png'
const originals = new Map()
let browser, page, url, token
const errors = [], assetsFetched = []
const read = file => readFile(here(file), 'utf8')

async function api(op, fields = {}) {
  const response = await fetch(url + '/api', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ op, target: 'all', ...fields }), signal: AbortSignal.timeout(30000),
  })
  return response.json()
}

async function statusUntil(condition, label) {
  const limit = performance.now() + 18000
  let last
  do {
    last = await api('status')
    if (condition(last)) return last
    await delay(10)
  } while (performance.now() < limit)
  assert.fail(label + ' timed out. ' + JSON.stringify(last))
}

function aligned(frames) {
  assert.deepEqual(frames.map(f => f.name).sort(), [...names].sort())
  for (const current of frames.slice(1)) {
    for (const field of ['revision', 'paused', 'state', 'hash', 'activated', 'command', 'draws']) {
      assert.deepEqual(current[field], frames[0][field], current.name + ' disagrees on ' + field)
    }
  }
  return frames[0]
}

async function play(op, fields) {
  const result = await api(op, fields)
  assert.ok(result.ok, op + ' — ' + result.error)
  return aligned(result.frames)
}

function replace(file, from, to) {
  const original = originals.get(file)
  assert.ok(original.includes(from), 'edit no longer matches ' + file)
  return original.replace(from, to)
}

async function edit(file, bytes, { rejection, unchanged = false, quiet = false } = {}) {
  const old = await api('status')
  const state = aligned(old.clients).state
  assetsFetched.length = 0
  const start = performance.now()
  await writeFile(here(file), bytes)
  const current = await statusUntil(s => {
    if (s.reloadSeq <= old.reloadSeq) return false
    if (rejection) return s.error
    return !s.error && (unchanged ? s.revision === old.revision : s.revision !== old.revision)
  }, file + ' edit')
  const ms = Math.round(performance.now() - start)
  if (rejection) {
    assert.match(current.error, rejection)
    assert.equal(current.revision, old.revision)
  }
  const visible = await play('inspect')
  assert.equal(visible.revision, current.revision)
  assert.deepEqual(visible.state, state, file + ' changed a paused game')
  assert.equal(visible.paused, true)
  assert.ok((await page.title()).includes(visible.revision))
  if (!quiet) console.log(rejection ? 'refused' : 'presented', file, ms + ' ms', current.error?.split('\n')[0] ?? current.revision)
  if (!quiet && !rejection && !unchanged && process.env.REND_TIMINGS) console.log(JSON.stringify(current.timing))
  return { ms, build: current.buildMs, present: current.presentMs, revision: current.revision, ...current.timing }
}

async function pixels() {
  const { frames } = await api('capture')
  aligned(frames)
  return Promise.all(frames.map(async f => {
    const data = await readFile(f.file)
    assert.equal(data.toString('hex', 0, 8), '89504e470d0a1a0a')
    assert.ok(data.length > 10000)
    return data
  }))
}

function changed(before, after) {
  for (const i in names) assert.ok(!before[i].equals(after[i]), names[i] + ' screenshot did not change')
}

async function launch() {
  for (const path of ['rend', 'package.lock', 'tools/preview', 'platform/web', 'platform/desktop', 'engine', 'examples/wispwake']) {
    await cp(join(root, path), here(path), { recursive: true })
  }
  await writeFile(here('workspace.blood'), PREVIEW_WORKSPACE)
  if (pace && native) await instrument(scratch)
  if (phones.length) {
    // Use the checkout's SDK cache and debug signing key. Game sources, build
    // stores, captures and the control socket all stay in the scratch tree.
    await mkdir(here('.rend'))
    await symlink(join(root, 'tools/build-mobile'), here('tools/build-mobile'))
    await symlink(join(root, '.rend/mobile'), here('.rend/mobile'))
  }
  for (const file of [frame, rules, shader, material]) originals.set(file, await read(file))
  for (const file of [lake, assets + 'atlas.png']) originals.set(file, await readFile(here(file)))
  const up = await cli('dev', '--no-open', '--paused', '--targets', names.join(','))
  assert.ok(up.ok)
  url = up.url
  ;({ token } = JSON.parse(await read('.rend/preview/session.json')))
  assert.equal((await fetch(url + '/api', { method: 'POST' })).status, 401)
  for (const path of ['/.rend/preview/session.json', '/art/0000000000000000.dylib', '/../../package.lock']) {
    assert.equal((await fetch(url + path)).status, 404)
  }
  browser = await driver.launch(options.browser === 'chromium' ? { args: ['--enable-unsafe-swiftshader'] } : {})
  page = await browser.newPage({ viewport: { width: 960, height: 540 }, hasTouch: true })
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', req => { if (req.url().includes('/art/')) assetsFetched.push(req.url().split('.').pop()) })
  await page.goto(url)
  const ready = await statusUntil(s => s.clients.length === names.length || s.error, 'startup')
  assert.equal(ready.error, null)
  assert.equal(aligned(ready.clients).state[1], 0)
  assert.ok(ready.clients.every(f => f.paused))
  await page.evaluate(() => { window.originalCanvas = document.querySelector('canvas') })
  console.log(options.browser, browser.version(), names.join(' + '), 'ready', ready.revision)
}

async function playtest() {
  const start = await play('reset')
  const stale = await api('step', { ticks: 1, expected: 1 })
  assert.equal(stale.ok, false)
  assert.match(stale.error, /stale/i)
  assert.deepEqual((await play('inspect')).state, start.state)
  await play('tap', { spirit: 1 })
  // Let the first hit settle. Capture the second in mid-animation, with the
  // edited reward on screen. The tick is identical across independent runs.
  for (let i = 0; i < 8; i++) await play('step', { ticks: 8 })
  const held = await play('down', { x: 615, y: 290, pointer: 17, expected: 64 })
  assert.deepEqual(held.state.slice(1, 6), [64, 100, 1, 2, 17])
  await edit(rules, replace(rules, 'points_per_hit() -> u32 { 100 }', 'points_per_hit() -> u32 { 250 }'))
  assert.deepEqual(assetsFetched, ['wasm'])
  const released = await play('up', { x: 615, y: 290, pointer: 17 })
  assert.deepEqual(released.state.slice(1, 6), [64, 350, 2, 0, 0])
  await play('step', { ticks: 5 })
  const verified = await cli('live', 'verify')
  assert.deepEqual(aligned(verified.frames).state.slice(1, 3), [70, 350])
  for (const result of verified.frames) {
    assert.ok(result.proof.ok)
    assert.equal(result.proof.hash, result.hash)
    assert.equal(JSON.parse(await readFile(result.file + '.json', 'utf8')).before.state[1], 69)
  }
  console.log('held contact survived a rule edit, scored 350, verified tick 70, hash', verified.frames[0].hash)
  await edit(rules, originals.get(rules))
  // Replay the edited module after the clients have moved on to a different one.
  let folder
  if (options.evidence) {
    await mkdir(options.evidence, { recursive: true })
    folder = await mkdtemp(join(resolve(options.evidence), 'wispwake-'))
    console.log('Captures and replays in', folder)
  }
  for (const result of verified.frames) {
    let file = result.file
    if (folder) {
      file = join(folder, (result.name === 'web' ? options.browser : result.name) + '.png')
      for (const suffix of ['', '.json']) await cp(result.file + suffix, file + suffix)
    }
    const replayed = await cli('live', 'replay', file)
    assert.deepEqual(replayed.frames[0].proof, result.proof)
    assert.deepEqual(replayed.frames[0].state, result.state)
  }
  const first = await pixels()
  await edit(material, replace(material, '"hue": 0', '"hue": 1.3'))
  assert.deepEqual(assetsFetched, [])
  const second = await pixels()
  changed(first, second)
  await edit(shader, replace(shader, 'color * uMaterial.z', 'color * (uMaterial.z * 0.45)'))
  assert.deepEqual(assetsFetched, ['frag'])
  const third = await pixels()
  changed(second, third)
  await edit(lake, originals.get(assets + 'atlas.png'))
  assert.deepEqual(assetsFetched, ['png'])
  changed(third, await pixels())
  await edit(lake, originals.get(lake))
  await edit(shader, originals.get(shader))
  await edit(material, originals.get(material))
  assert.deepEqual(await pixels(), first)
  const invalid = [
    [shader, 'not valid GLSL', /shader|ERROR|syntax|compile/i],
    [rules, 'not valid Blood', /failed|error/i],
    [rules, replace(rules, 'points_per_hit() -> u32 { 100 }', 'points_per_hit() -> u32 { 0 }'), /did not raise the score/i],
    [frame, replace(frame, 'SCHEMA: u32 = 1', 'SCHEMA: u32 = 2'), /schema|restart/i],
    [frame, replace(frame, 'output[32] = count', 'output[32] = count + 1024'), /packet|count|draw/i],
    [material, '{"hue":3}', /water/i],
  ]
  for (const [file, bytes, rejection] of invalid) {
    await edit(file, bytes, { rejection })
    await play('step', { ticks: 1 })
    await edit(file, originals.get(file), { unchanged: true, quiet: true })
  }
  // Desktop GL accepts a visibly darker scene. WebGL and mobile GLES must
  // refuse it. Check the rejecting host and the pixels after rollback.
  const beforeRollback = await pixels()
  const dark = replace(shader, 'color * uMaterial.z', 'color * (uMaterial.z * 0.25)')
  await edit(shader, '#ifdef GL_ES\n#error deliberate rejection\n#endif\n' + dark, { rejection: /^web — /m })
  assert.deepEqual(await pixels(), beforeRollback)
  await edit(shader, originals.get(shader), { unchanged: true })
  await play('reset')
  await play('down', { x: 345, y: 290, pointer: 7 })
  await play('help-panel')
  assert.equal((await play('up', { x: 345, y: 290, pointer: 7 })).state[2], 0)
  await play('help-panel')
  assert.ok(await page.evaluate(() => window.originalCanvas === document.querySelector('canvas')))
  assert.equal(await page.locator('#notice').isVisible(), false)
}

async function devices() {
  const score = async expected => statusUntil(s => s.clients.find(c => c.name === 'web')?.state[2] === expected, 'browser score ' + expected)
  await page.keyboard.press('KeyA')
  await score(100)
  await page.touchscreen.tap(615, 290)
  await score(200)
  await page.setViewportSize({ width: 413, height: 845 })
  await page.waitForFunction(() => document.querySelector('canvas').width === 413)
  await page.mouse.click(264, 10)
  await page.mouse.click(264, 431)
  await score(300)
  await page.keyboard.press('h')
  await statusUntil(s => s.clients.find(c => c.name === 'web')?.state[6] === 1, 'open help')
  await page.touchscreen.tap(148, 431)
  await statusUntil(s => s.clients.find(c => c.name === 'web')?.state[6] === 0, 'dismiss help')
  await score(300)
  await page.setViewportSize({ width: 960, height: 540 })
  await page.waitForFunction(() => document.querySelector('canvas').width === 960)
  await play('reset')
  if (phones.includes('ios')) {
    // XCTest drives the running simulator app. Keep Xcode's user and build
    // files in the local cache, out of both the sources and game assets.
    const project = join(root, '.rend/mobile/ios/touch')
    await cp(join(root, 'tests/ios'), project, { recursive: true })
    await exec('xcodebuild', ['test', '-quiet', '-project', join(project, 'RendChecks.xcodeproj'),
      '-scheme', 'RendChecks', '-destination', 'platform=iOS Simulator,id=' + await simulatorID(),
      '-derivedDataPath', join(project, 'DerivedData'), '-parallel-testing-enabled', 'NO'],
    { timeout: 180000, maxBuffer: 8 << 20 })
    await statusUntil(s => s.clients.find(f => f.name === 'ios')?.state[2] === 100, 'iOS tap')
    await play('reset')
    console.log('XCUITest touch reached the spirit through SDL')
  }
  if (phones.includes('android')) {
    // Travel through Android's input stack and SDL, bypassing the Rend control channel.
    const selected = ['-s', await emulatorID()]
    const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT
    const adb = sdk ? join(sdk, 'platform-tools', 'adb') : 'adb'
    const { stdout } = await exec(adb, [...selected, 'shell', 'dumpsys', 'window'], { timeout: 15000, maxBuffer: 8 << 20 })
    const focus = stdout.match(/mCurrentFocus=.*$/m)?.[0]
    if (focus?.includes('ImmersiveModeConfirmation')) {
      assert.fail('Dismiss the Android first-run fullscreen tip in the emulator and repeat this check.')
    }
    assert.match(focus ?? '', /org\.rend\.preview/, 'Only tap when Rend Preview has focus')
    const { stdout: png } = await exec(adb, [...selected, 'exec-out', 'screencap', '-p'],
      { encoding: 'buffer', maxBuffer: 32 << 20, timeout: 15000 })
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
    assert.ok(width > height, 'Android should show the landscape stage')
    const scale = Math.min(width / 960, height / 540)
    const x = String(Math.round(width / 2 - 135 * scale)), y = String(Math.round(height / 2 + 20 * scale))
    await exec(adb, [...selected, 'shell', 'input', 'tap', x, y])
    await statusUntil(s => s.clients.find(f => f.name === 'android')?.state[2] === 100, 'Android tap')
    await play('reset')
    console.log('Android OS touch reached the spirit through SDL', width, height)
  }
  await play('resume')
  await delay(450)
  const frozen = await api('pause')
  assert.ok(frozen.frames.every(f => f.state[1] > 0), 'every host should animate')
  await play('reset')
  console.log('keyboard, touch, pointer, help, resize, animation and pause passed')
}

async function restoreContext() {
  const before = await play('step', { ticks: 3 })
  const pixelsBefore = await pixels()
  const restored = await page.evaluate(() => new Promise((resolve, reject) => {
    const canvas = document.querySelector('canvas')
    const loss = canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
    if (!loss) return resolve(false)
    const timeout = setTimeout(() => reject(new Error('WebGL restoration timed out')), 5000)
    canvas.addEventListener('webglcontextlost', () => setTimeout(() => loss.restoreContext(), 100), { once: true })
    canvas.addEventListener('webglcontextrestored', () => {
      clearTimeout(timeout)
      resolve(true)
    }, { once: true })
    loss.loseContext()
  }))
  if (!restored) {
    console.log('browser does not expose WEBGL_lose_context')
    return
  }
  const after = await play('inspect')
  assert.deepEqual(after.state, before.state)
  assert.equal(after.hash, before.hash)
  assert.deepEqual(await pixels(), pixelsBefore)
  console.log('WebGL context restored with the same checkpoint and pixels')
}

async function runningEdit() {
  await play('reset')
  const old = await play('resume')
  await writeFile(here(rules), replace(rules, 'points_per_hit() -> u32 { 100 }', 'points_per_hit() -> u32 { 275 }'))
  // The browser must keep accepting device input while the compiler is working.
  await page.keyboard.press('KeyA')
  const next = await statusUntil(s => !s.error && s.revision !== old.revision, 'live rule change')
  assert.ok(next.clients.every(f => !f.paused && f.state[1] > 0 && f.revision === next.revision))
  await page.touchscreen.tap(615, 290)
  await statusUntil(s => s.clients.find(c => c.name === 'web')?.state[2] === 375, 'live score')
  const stopped = await api('pause')
  assert.ok(stopped.ok)
  await play('reset')
  await edit(rules, originals.get(rules))
  console.log('running clocks and keyboard input survived a live rule change')
}

async function benchmark() {
  const summary = {}
  for (const [file, change] of [
    [material, i => replace(material, '"hue": 0', '"hue": ' + (0.01 * i).toFixed(3))],
    [shader, i => replace(shader, 'color * uMaterial.z', 'color * (uMaterial.z * ' + (0.9 - 0.001 * i).toFixed(4) + ')')],
    [rules, i => replace(rules, 'points_per_hit() -> u32 { 100 }', 'points_per_hit() -> u32 { ' + (300 + i) + ' }')],
  ]) {
    const times = []
    for (let i = 1; i <= samples + 3; i++) {
      const sample = await edit(file, change(i), { quiet: true })
      if (i > 3) times.push(sample)
    }
    const percentile = (key, q) => times.map(t => t[key]).sort((a, b) => a - b)[Math.ceil(samples * q) - 1]
    if (process.env.REND_TIMINGS) console.table(times)
    summary[file] = { samples, median: percentile('ms', .5), p95: percentile('ms', .95), max: percentile('ms', 1),
      buildP95: percentile('build', .95), presentP95: percentile('present', .95) }
    console.log(file, summary[file])
    await edit(file, originals.get(file), { quiet: true })
  }
  console.log('save to presentation (ms)', JSON.stringify(summary))
}

async function measureCadence() {
  await play('reset')
  await play('resume')
  const result = await measurePace({
    page, seconds: pace, log: native && here('.rend/preview/objects/pace.log'),
    pause: async () => assert.ok((await api('pause')).ok),
  })
  await play('reset')
  console.log(JSON.stringify({ pace: { browser: options.browser + ' ' + browser.version(), hosts: names, ...result } }))
}

try {
  await launch()
  await playtest()
  await devices()
  await restoreContext()
  await runningEdit()
  if (samples) await benchmark()
  if (pace) await measureCadence()
  assert.deepEqual(errors, [])
  console.log('PASS — native and web preview checks for', names.join(', '))
} catch (error) {
  console.error('browser diagnostics', errors)
  console.error((await read('.rend/preview/server.log').catch(() => '')).slice(-1400))
  throw error
} finally {
  await browser?.close()
  await cli('dev', '--stop').catch(() => {})
  await rm(scratch, { recursive: true, force: true })
}
