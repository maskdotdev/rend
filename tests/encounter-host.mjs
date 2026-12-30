// Keep the operator's active preview, game sources, artifacts and database isolated from this run.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { instrument, measurePace } from '../benchmarks/preview/pace.mjs'
import { gameProfile } from '../tools/preview/game-profile.mjs'
import { encounterReport } from './encounter-report.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const exec = promisify(execFile)
const game = 'examples/fractara'
const require = createRequire(import.meta.url)
const read = file => readFile(file, 'utf8')
const linker = join(root, '.rend/llvm/bin/wasm-ld')

export async function withEncounter({ browser: name, pace, evidence, duo = false }, run) {
  const start = performance.now()
  const playwright = require(require.resolve('playwright', { paths: [join(root, '.rend/qa'), root] }))
  const dependencies = join(root, 'tools/art/node_modules')
  assert.ok(existsSync(dependencies), 'Run npm ci --prefix tools/art')
  const env = { ...process.env, BLOOD: (await exec(join(root, 'rend'), ['blood-path'])).stdout.trim() }
  if (!env.BLOOD_WASM_LD && existsSync(linker)) env.BLOOD_WASM_LD = linker
  env.FRACTARA_ROOT = resolve(env.FRACTARA_ROOT || join(homedir(), 'code/games/fractara'))
  env.FRACTARA_PLAYTEST_POSTGRES_BIN = resolve(env.FRACTARA_PLAYTEST_POSTGRES_BIN || join(root, '.rend/deps/pg16/bin'))
  const scratch = await mkdtemp(join(tmpdir(), 'rend-encounter-'))
  const here = path => join(scratch, path)
  env.TMPDIR = here('tmp')
  const cache = here('.rend/fractara/cache')
  const remaining = async (dir, prefix) => existsSync(dir) ? (await readdir(dir)).filter(f => f.startsWith(prefix)) : []
  const clusters = () => remaining(env.TMPDIR, 'rend-fractara-pg-')
  const binaries = () => remaining(cache, 'fractara-bin-')
  const errors = []
  let browser, url, token, out, summary, shutdown

  async function cli(...args) {
    const { stdout } = await exec(here('rend'), [...args, '--json'], { env, cwd: scratch, timeout: 300000 })
    return JSON.parse(stdout)
  }

  async function api(op, fields = {}) {
    const response = await fetch(url + '/api', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ op, target: 'all', ...fields }), signal: AbortSignal.timeout(60000),
    })
    const data = await response.json()
    assert.ok(data.ok, op + ' — ' + data.error)
    return data
  }

  async function until(op, condition, label, timeout = 20000) {
    const limit = performance.now() + timeout
    let last
    do {
      last = await api(op)
      if (condition(last)) return last
      await delay(75)
    } while (performance.now() < limit)
    assert.fail(label + ' timed out. ' + JSON.stringify(last))
  }

  async function edit(path, source) {
    const { revision } = await api('status')
    const began = performance.now()
    await writeFile(here(path), source)
    const current = await until('status', s => s.error || (revision !== s.revision &&
      s.clients.length === 2 && s.clients.every(c => s.revision === c.revision)), 'hot reload')
    assert.equal(current.error, null)
    return Math.round(performance.now() - began)
  }

  async function keep(file, as = basename(file)) {
    if (out) await copyFile(file, join(out, as))
    return as
  }

  try {
    await mkdir(env.TMPDIR)
    if (evidence) {
      await mkdir(resolve(evidence), { recursive: true })
      out = await mkdtemp(join(resolve(evidence), duo ? 'duo-' : 'fractara-'))
      console.log('Evidence', out)
    }
    for (const path of ['rend', 'package.lock', 'tools/preview', 'tools/art', 'tools/pixels', 'tools/lib', 'tools/export', 'platform/web', 'platform/desktop', 'engine', game]) {
      await cp(join(root, path), here(path), { recursive: true, filter: src => basename(src) !== 'node_modules' })
    }
    // The art program needs its own packages beside the game's.
    await writeFile(here('workspace.blood'), gameProfile('fractara').workspace.replace(']', ', "examples/fractara/art", "tools/art/easel", "tools/export/projects"]'))
    if (pace) await instrument(scratch)
    // Only share validated compiler outputs, never a running process, a session
    // or a database. The cache publishes by atomic rename on one filesystem.
    const built = join(root, '.rend/qa/fractara-builds')
    await Promise.all([mkdir(built, { recursive: true }), mkdir(cache, { recursive: true })])
    if ((await stat(built)).dev === (await stat(cache)).dev) {
      await symlink(built, join(cache, 'fractara-builds'))
    }
    const up = await cli('dev', 'fractara', duo ? '--duo' : '--server', '--no-open', '--paused')
    assert.equal(up.game, 'fractara')
    assert.equal(!!up.duo, duo)
    const checked = await cli('live', 'fractara', '--server', 'status')
    assert.equal(checked.game, 'fractara')
    if (!duo) await assert.rejects(cli('live', 'fractara', '--duo', 'checkpoint'), /Expected fractara in duo mode/)
    url = up.url
    token = JSON.parse(await read(here('.rend/preview/session.json'))).token
    const args = name === 'chromium' && process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : []
    browser = await playwright[name].launch({ args })
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true })
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(url)
    await page.evaluate(() => { window.originalCanvas = document.querySelector('canvas') })
    const ready = await until('status', s => s.error || s.clients.length === 2, 'native and web connection')
    assert.equal(ready.error, null)
    const bothOnline = ({ encounters }) => encounters.length === 2 && encounters.every(c => c.error || (c.status === 1 && (!duo || c.partner === true)))
    const sameCanvas = async () => assert.ok(await page.evaluate(() => originalCanvas && originalCanvas === document.querySelector('canvas')))
    async function refresh() {
      await sameCanvas()
      await page.reload()
      await page.evaluate(() => { window.originalCanvas = document.querySelector('canvas') })
      await until('encounter', bothOnline, 'browser rejoin')
    }
    const { encounters } = await until('encounter', bothOnline, 'fresh fixture', 240000)
    for (const c of encounters) assert.equal(c.error, null)
    const bins = await binaries()
    assert.ok((await clusters()).length && bins.length, 'Expected a private world under ' + scratch)
    // An unrecognized upstream revision also selects the stock build.
    const serverBuild = bins.some(name => existsSync(join(cache, name, 'overlay.json'))) ? 'preview' : 'stock'
    if (env.REND_FRACTARA_STOCK === '1') assert.equal(serverBuild, 'stock')
    const setupMs = Math.round(performance.now() - start)
    console.log('Two clients ready in', setupMs, 'ms')
    const measure = () => measurePace({ page, seconds: pace, log: here('.rend/preview/objects/pace.log'), pause: () => api('pause') })
    const report = await run({ page, api, cli, until, keep, evidence: out, here, edit, refresh, measure: pace && measure })
    await sameCanvas()
    assert.deepEqual(errors, [])
    const revision = cwd => exec('git', ['rev-parse', 'HEAD'], { cwd }).then(r => r.stdout.trim(), () => null)
    summary = { serverBuild, browser: name + ' ' + browser.version(), rend: await revision(root),
      fractara: await revision(env.FRACTARA_ROOT), setupMs, ...report }
  } catch (error) {
    console.error('Browser errors', errors)
    console.error((await read(here('.rend/preview/server.log')).catch(() => '')).slice(-1300))
    throw error
  } finally {
    shutdown = performance.now()
    await browser?.close().catch(() => {})
    if (existsSync(here('.rend/preview/session.json'))) await cli('dev', '--server', '--stop')
    // Deleting the cwd while the worker is still running can strand PostgreSQL.
    assert.ok(!existsSync(here('.rend/preview/owner')), 'Preview still running. Preserved ' + scratch)
    assert.deepEqual([...(await clusters()), ...(await binaries())], [], 'World still in use. Preserved ' + scratch)
    await rm(scratch, { recursive: true, force: true })
  }
  if (out) {
    summary.shutdownMs = Math.round(performance.now() - shutdown)
    await writeFile(join(out, 'report.json'), JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 })
    const render = duo ? (await import('./duo-report.mjs')).duoReport : encounterReport
    await writeFile(join(out, 'index.html'), render(summary), { mode: 0o600 })
    console.log('Report', join(out, 'index.html'))
  }
}
