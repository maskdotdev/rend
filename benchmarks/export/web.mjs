// Plays exported single-file web games in a real browser and measures their frame pacing.
// Usage: node benchmarks/export/web.mjs [GAME.html ...] [options] > pace.json
//   --browser LIST    chromium, webkit or both (default chromium,webkit)
//   --seconds N       play time for each game and browser, 1 to 600 (default 30)
//   --viewport WxH@S  CSS pixels and device scale (default 1920x1080@1)
//   --control         sample animation callbacks on an empty page for five seconds after each run
//   --cpu             also read the renderer process's CPU time, Chromium only
//   --headless        run without a visible window. Check the renderer in the report.
// Plays both games from ./rend export by default. JSON goes to stdout, a summary to stderr. Slow frames are
// results. Exits 1 only if a run failed or was invalid. NODE_PATH may locate an existing Playwright installation.
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, loadavg, release } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const NOTE = 'RAF timestamps and WebGL draw submissions cannot prove physical presentation. The compositor or ' +
  'display may still drop, delay or repeat a frame. Browsers also round these clocks, WebKit to about 1 ms.'
const LATE_MS = 25 // one and a half frames at 60 Hz
const PRESS_EVERY_MS = 500, PRESS_MS = 60 // the first divides a second, so play lasts about the seconds asked for
const START_LIMIT_MS = 20000
const root = fileURLToPath(new URL('../..', import.meta.url))
const round = value => Number(value.toFixed(3))

/// Every time from `start` to `stop`, in ms. A stall at either end is no interval, so see leadMs and tailMs.
export function pacing(times, start, stop) {
  const kept = times.filter(time => time >= start && time <= stop)
  const intervals = kept.slice(1).map((time, i) => round(time - kept[i]))
  const sorted = intervals.toSorted((a, b) => a - b)
  const percentile = q => sorted[Math.ceil(sorted.length * q) - 1] ?? null
  const late = intervals.filter(ms => ms > LATE_MS).length
  return { count: kept.length, perSecond: round(kept.length * 1000 / (stop - start)),
    p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99), maxMs: percentile(1),
    over25: late, over25Percent: intervals.length ? round(100 * late / intervals.length) : null,
    leadMs: kept.length ? round(kept[0] - start) : null, tailMs: kept.length ? round(stop - kept.at(-1)) : null,
    intervalsMs: intervals }
}

/// The exported page's own description says which controls it has.
export function readGame(file) {
  const html = readFileSync(file, 'utf8')
  const config = html.match(/<script id="game" type="application\/json">(.*?)<\/script>/s)?.[1]
  if (!config) throw Error(`${file} is not a web page from ./rend export`)
  const { id, version, arcade } = JSON.parse(config)
  const sha256 = createHash('sha256').update(html).digest('hex')
  return { file, id, version, sha256, keys: arcade ? ['Space'] : ['KeyA', 'KeyD'] }
}

// Runs in the page before the game's own scripts.
function probe() {
  const request = window.requestAnimationFrame.bind(window)
  const { prototype } = WebGL2RenderingContext, draw = prototype.drawArraysInstanced
  const pace = window.rendPace = { raf: [], loop: [], other: [], inputs: [], hidden: document.hidden, lost: false }
  let looping = false
  window.requestAnimationFrame = callback => request(now => {
    looping = true
    try { callback(now) } finally { looping = false }
  })
  prototype.drawArraysInstanced = function (...args) {
    draw.apply(this, args)
    const now = performance.now()
    pace[looping ? 'loop' : 'other'].push(now)
    if (pace.gl) return
    Object.assign(pace, { gl: this, firstDrawMs: now })
    // The next frame composites this draw. By the one after, the browser has probably submitted it.
    request(() => request(() => { pace.visibleMs = performance.now() }))
  }
  request(function sample(now) { pace.raf.push(now); request(sample) })
  addEventListener('keydown', () => pace.inputs.push(performance.now()), true)
  addEventListener('webglcontextlost', () => { pace.lost = true }, true)
  document.addEventListener('visibilitychange', () => { pace.hidden ||= document.hidden })
}

// Runs in the page after play.
function collect() {
  const stop = performance.now(), { gl, ...pace } = window.rendPace, status = document.querySelector('#status')
  const name = gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER
  return { ...pace, stop, failure: status.hidden ? null : status.textContent,
    webgl: { renderer: gl.getParameter(name), version: gl.getParameter(gl.VERSION) },
    viewport: { css: [innerWidth, innerHeight], scale: devicePixelRatio, framebuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight] } }
}

// Polls from here, because the exported page's CSP can block the eval behind waitForFunction.
async function waitForFrame(page) {
  for (const limit = performance.now() + START_LIMIT_MS; performance.now() < limit; await delay(50)) {
    if (await page.evaluate(() => window.rendPace?.visibleMs)) return
  }
  const status = await page.evaluate(() => document.querySelector('#status')?.textContent)
  throw Error(`no frame in ${START_LIMIT_MS / 1000} s, the page says: ${status}`)
}

// A browser or its host can cap requestAnimationFrame even without a single draw.
// A new page in the same context has the same viewport and no game or probe scripts.
async function controlPacing(page) {
  const context = page.context()
  await page.close()
  const blank = await context.newPage()
  const { times, start, stop } = await blank.evaluate(async () => {
    const times = [], start = performance.now()
    let id = requestAnimationFrame(function sample(now) {
      times.push(now)
      id = requestAnimationFrame(sample)
    })
    await new Promise(resolve => setTimeout(resolve, 5000))
    cancelAnimationFrame(id)
    return { times, start, stop: performance.now() }
  })
  return pacing(times, start, stop)
}

async function play(driver, game, { seconds, viewport: [width, height, deviceScaleFactor], headless, cpu, control }, problems) {
  const chromium = driver.name() === 'chromium', loadBefore = loadavg()[0]
  const gpu = process.platform === 'darwin' ? { channel: 'chromium' } : { args: ['--enable-unsafe-swiftshader'] }
  const browser = await driver.launch(headless && chromium ? { headless, ...gpu } : { headless })
  try {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor })
    const page = await context.newPage()
    page.on('pageerror', error => problems.push(error.message))
    page.on('console', message => { if (message.type() === 'error') problems.push(message.text()) })
    await page.addInitScript(probe)
    await page.goto(pathToFileURL(game.file).href)
    await waitForFrame(page)
    const session = cpu && chromium ? await page.context().newCDPSession(page) : null
    await session?.send('Performance.enable')
    const readCpu = async () => session && Object.fromEntries( // seconds so far, without the GPU process
      (await session.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]))
    const before = await readCpu()
    const start = await page.evaluate(() => performance.now()), began = performance.now()
    const presses = seconds * 1000 / PRESS_EVERY_MS
    for (let i = 0; i < presses; i++) {
      await page.keyboard.press(game.keys[i % game.keys.length], { delay: PRESS_MS })
      await delay(Math.max(0, began + (i + 1) * PRESS_EVERY_MS - performance.now()))
    }
    const pace = await page.evaluate(collect), { inputs, stop } = pace
    const after = await readCpu()
    if (pace.hidden) problems.push('the page was hidden, which stops its frames')
    if (pace.lost) problems.push('the WebGL context was lost')
    if (pace.failure) problems.push(pace.failure)
    if (inputs.length !== presses) problems.push(`${inputs.length} of ${presses} key presses reached the page`)
    const raf = pacing(pace.raf, start, stop), draws = pacing(pace.loop, start, stop)
    if (!draws.count) problems.push('no draws from the game loop during play')
    const load = [loadBefore, loadavg()[0]].map(round)
    const emptyPage = control ? await controlPacing(page) : undefined
    if (emptyPage?.count === 0) problems.push('no animation callbacks on the empty page')
    // A figure this browser lacks is NaN here and null in the JSON.
    const share = name => round(100 * (after[name] - before[name]) / (after.Timestamp - before.Timestamp))
    return { version: browser.version(), headless, webgl: pace.webgl, viewport: pace.viewport, playedMs: round(stop - start),
      startup: { firstDrawMs: round(pace.firstDrawMs), visibleMs: round(pace.visibleMs) }, // since navigation, in a new browser
      raf, draws, emptyPage,
      extraDraws: pace.other.filter(time => time >= start && time <= stop).length, // key presses redraw at once
      input: { keys: game.keys, everyMs: PRESS_EVERY_MS, holdMs: PRESS_MS, sent: presses, atMs: inputs.map(time => round(time - start)) },
      cpu: session && { mainThreadPercent: share('ThreadTime'), rendererProcessPercent: share('ProcessTime') },
      load }
  } finally { await browser.close() }
}

function readOptions() {
  const text = value => ({ type: 'string', default: value }), flag = { type: 'boolean', default: false }
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    browser: text('chromium,webkit'), seconds: text('30'), viewport: text('1920x1080@1'), cpu: flag, headless: flag, control: flag } })
  const browsers = [...new Set(values.browser.split(','))], seconds = Number(values.seconds)
  if (!browsers.every(name => ['chromium', 'webkit'].includes(name))) throw Error('--browser takes chromium, webkit or both with a comma')
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw Error('--seconds takes 1 to 600 whole seconds')
  const viewport = values.viewport.match(/^([1-9]\d{1,3})x([1-9]\d{1,3})(?:@([1-4](?:\.\d+)?))?$/)?.slice(1).map(n => Number(n ?? 1))
  if (!viewport) throw Error('--viewport takes a size such as 960x540@2')
  const files = positionals.length ? positionals : ['sunskip', 'wispwake'].map(name => join(root, `.rend/exports/${name}/v1/web/index.html`))
  return { ...values, browsers, seconds, viewport, games: files.map(file => readGame(resolve(file))) }
}

async function main() {
  const options = readOptions(), require = createRequire(import.meta.url), runs = []
  let playwright
  try { playwright = require.resolve('playwright', { paths: [join(root, '.rend/qa'), root] }) } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    throw Error('Install the browser driver.\n  npm install --prefix .rend/qa playwright\n' +
      `  .rend/qa/node_modules/.bin/playwright install ${options.browsers.join(' ')}`)
  }
  for (const game of options.games) for (const browser of options.browsers) {
    console.error(`${game.id} in ${browser} for ${options.seconds} s. Keep its window uncovered.`)
    const problems = [], run = await play(require(playwright)[browser], game, options, problems).catch(error => { problems.push(error.message) })
    runs.push({ game, browser, ...run, problems })
    const show = p => `${p.perSecond}/s, p50 ${p.p50Ms}, p95 ${p.p95Ms}, p99 ${p.p99Ms}, max ${p.maxMs} ms, ${p.over25Percent}% over ${LATE_MS} ms`
    if (run) console.error(`  ${run.webgl.renderer}, ${run.viewport.framebuffer.join('x')}, first frame about ${run.startup.visibleMs} ms\n` +
      `  RAF   ${show(run.raf)}\n  draws ${show(run.draws)}`)
    if (run?.emptyPage) console.error(`  empty ${show(run.emptyPage)}`)
    for (const problem of problems) console.error('  INVALID: ' + problem)
  }
  const host = { os: `${process.platform} ${release()} ${process.arch}`, cpu: cpus()[0]?.model, node: process.version }
  console.log(JSON.stringify({ format: 'rend.export-pace.1', note: NOTE, at: new Date().toISOString(), host, runs }))
  if (runs.some(run => run.problems.length)) process.exitCode = 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  await main().catch(error => { console.error('export pace: ' + error.message); process.exitCode = 1 })
}
