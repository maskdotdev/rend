// Signs and activates real builds of the game renderers with ./rend ota game, then breaks their code and
// their art and expects the installed game to survive. Everything happens in a scratch copy of this checkout
// under a scratch id, so no real game, key, save or preference is involved. Opt-in, because it builds each
// game five times and runs real clients. A Mac run opens small windows and needs an unlocked screen.
//
//   node tests/pixels/updates-real.mjs [--target web|macos] [--browser chromium|webkit] [--game quiver|riftfall|clash|sunskip|foxfire]
//
//   node tests/pixels/updates-real.mjs --game riftfall --renderer quads --target macos
//
// Prints the folder with evidence.json and, on the web, a picture of each release. A failed run keeps its copy.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { openBrowser, openInstallation, readKey, trial, trialApp } from '../../tools/pixels/updates.mjs'

const SAVE = 219 // Riftfall reads this as 219 shards in the bank
const STOPS = '\n    if s[AGE] > 8 { return 0 }'
const LAST_SHEET = ',\n    { "file": "symbols.webp", "width": 56, "height": 56, "smooth": true, "scaled": [30, 30] }'

// Each edit is a file, the text to replace, its replacement and, for a broken one, why the trial must fail.
const GAMES = {
  sunskip: {
    save: 4,
    code: ['src/sunskip.blood', '192, 40, 64, 23', '192, 40, 32, 23'],
    art: ['../../engine/shaders/sprites.frag', 'oColor = vColor;', 'oColor = vColor * vec4(1.0, 0.5, 0.7, 1.0);'],
    brokenCode: ['session.blood', '    let op: u32 =', '    if s[1] > 8 { return 0 }\n    let op: u32 =', /rend_advance returned 0/],
    brokenArt: ['../../engine/shaders/sprites.frag', 'uniform sampler2D uAtlas;', '#error broken sprite shader', /shader|compile|stage.frag/i],
  },
  clash: {
    save: 2,
    code: ['src/scene.blood', '551, 426, 34', '450, 310, 130'],
    art: ['../../engine/shaders/stage.frag', 'color * uMaterial.z', 'color * 0.5 * uMaterial.z'],
    brokenCode: ['src/session.blood', '    let op: u32 =', '    if s[1] > 8 { return 0 }\n    let op: u32 =', /rend_advance returned 0/],
    brokenArt: ['../../engine/shaders/stage.frag', 'uniform sampler2D uLake;', '#error broken stage shader', /shader|compile|stage.frag/i],
  },
  foxfire: { // a typed world. Its run waits for a press, so only a picture can fail a trial
    save: 4200,
    code: ['src/trail.blood', '{ woods(w, mut c) }', '{ woods(w, mut c)\n        c.solid(rend.Area { x: 0, y: 0, w: 200, h: 200 }, 0xff0000ff) }'],
    art: ['forest.frag', 'else oColor=shape(vLocal);', 'else oColor=shape(vLocal);\n    oColor.g *= .4;'],
    brokenCode: ['src/trail.blood', '{ woods(w, mut c)', '{ if w.seed != 7 { return }\n        woods(w, mut c)', /rend_draw returned 0/],
    brokenArt: ['forest.frag', 'vec4 lantern(vec2 uv){', '#error broken forest shader\nvec4 lantern(vec2 uv){', /shader|compile|stage.frag/i],
  },
  quiver: { // draws its art in Blood and has no save
    save: null,
    code: ['src/quiver.blood', 'const RING: i32 = 13', 'const RING: i32 = 16'],
    art: ['src/view.blood', 'const NIGHT: u32 = 0x1d1a45', 'const NIGHT: u32 = 0x45201a'],
    brokenCode: ['src/quiver.blood', '(keys != 0 && keys != SPACE) { return 0 }',
      '(keys != 0 && keys != SPACE) { return 0 }' + STOPS, /rend_advance returned 0/],
    brokenArt: ['src/view.blood', '    hud(s, mut pixels)\n',
      '    hud(s, mut pixels)\n    rend.rect(mut pixels, WIDTH, 0, 0, 320, 180, rend.pixels.color(INK), 255)\n', /drew nothing/],
  },
  riftfall: { // has packed art and a save
    save: SAVE,
    code: ['src/menus.blood', 'const MENU_GOLD: u32 = 0xebb762', 'const MENU_GOLD: u32 = 0x62b7eb'],
    art: ['art.mjs', '["cover.mrl"]', '["moon.mrl"]'],
    brokenCode: ['src/run.blood', '!state_valid(s) { return 0 }', '!state_valid(s) { return 0 }' + STOPS, /rend_advance returned 0/],
    brokenArt: ['assets/classic.json', LAST_SHEET, '', /rend_prepare returned 0/],
  },
}

const { values: options } = parseArgs({ options: {
  renderer: { type: 'string' }, target: { type: 'string', default: 'web' }, browser: { type: 'string', default: 'chromium' }, game: { type: 'string' },
} })
const { target, browser: engine } = options
assert.ok(['web', 'macos'].includes(target), '--target is web or macos')
assert.ok(['chromium', 'webkit'].includes(engine), '--browser is chromium or webkit')
assert.ok(!options.game || Object.hasOwn(GAMES, options.game), `--game is ${Object.keys(GAMES).join(' or ')}`)
if (options.renderer) {
  assert.ok(options.game === 'riftfall' && ['quads', 'pixels'].includes(options.renderer), 'Use --game riftfall --renderer quads|pixels')
}
const web = target === 'web'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url))
const browser = web ? await openBrowser(engine) : null // before any slow work
const launch = web ? trial(browser) : trialApp

process.env.BLOOD = (await exec(join(root, 'rend'), ['blood-path'])).stdout.trim()
const linker = join(root, '.rend/llvm/bin/wasm-ld')
if (!process.env.BLOOD_WASM_LD && existsSync(linker)) process.env.BLOOD_WASM_LD = linker

const runs = join(root, '.rend/qa/runs')
await mkdir(runs, { recursive: true })
const folder = await mkdtemp(join(runs, 'updates-'))
const tree = join(folder, 'tree')
await mkdir(tree)
for (const name of await readdir(root)) {
  if (['.git', '.rend', 'docs'].includes(name)) continue
  await cp(join(root, name), join(tree, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
}

async function edit(name, [file, from, to]) {
  const path = join(tree, 'examples', name, file)
  const text = await readFile(path, 'utf8')
  assert.equal(text.split(from).length, 2, `${file} no longer has one ${JSON.stringify(from)}`)
  await writeFile(path, text.replace(from, () => to))
  return () => writeFile(path, text)
}

/// Plays a seeded session on a clock of our own, so equal builds give equal pictures.
async function picture(path, name, label) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.addInitScript(() => {
      let next, now = 100
      window.requestAnimationFrame = callback => { next = callback; return 1 }
      window.advance = frames => { while (frames--) next(now += 1000 / 60) }
    })
    await page.goto(pathToFileURL(path).href + '?seed=7&test')
    await page.waitForFunction(() => window.rendTest, undefined, { polling: 30 })
    const url = await page.evaluate(() => {
      window.advance(61)
      return document.querySelector('canvas').toDataURL()
    })
    const png = Buffer.from(url.split(',')[1], 'base64')
    await writeFile(join(folder, `${name}-${label}.png`), png)
    return png
  } finally {
    await context.close()
  }
}

async function check(name, steps) {
  const game = GAMES[name], { save } = game
  const dir = join(tree, '.rend/updates', name)
  const installed = join(dir, 'installed', target)

  /// Runs the public command. A refused release exits 1 and still says why.
  async function rend(command, ...args) {
    const work = exec(join(tree, 'rend'), ['ota', 'game', command, name, ...args, '--json'], { cwd: tree, maxBuffer: 1 << 26 })
    const { stdout, code = 0 } = await work.catch(error => {
      if (error.code !== 1 || !error.stdout) throw error
      return error
    })
    const answer = JSON.parse(stdout)
    assert.ok(answer.ok, answer.error)
    steps.push({ command: [command, ...args].join(' '), exit: code, ...answer })
    return { exit: code, ...answer }
  }
  const activate = () => rend('activate', '--target', target, ...(web ? ['--browser', engine] : []))
  const sign = async sequence => assert.equal((await rend('sign', '--targets', target)).sequence, sequence)
  async function installation(work) {
    const open = await openInstallation({
      dir: installed, key: await readKey(join(dir, 'publisher')), name, target, contract: null,
    })
    try { return await work(open) } finally { await open.close() }
  }

  async function works(sequence, outcome, label, kept = save) {
    const result = await activate()
    assert.deepEqual([result.exit, result.outcome, result.sequence, result.save], [0, outcome, sequence, kept])
    assert.match(result.presented, /^[0-9a-f]{64}$/)
    assert.ok(result.path.startsWith(join(installed, 'releases')))
    return web ? picture(result.path, name, label) : null
  }

  /// Signs a broken build, sees it refused twice, and starts the game that was there before.
  async function breaks(change, sequence, current) {
    const restore = await edit(name, change)
    await sign(sequence)
    await restore()
    const failed = await activate()
    assert.deepEqual([failed.exit, failed.outcome, failed.sequence, failed.highWater, failed.save],
      [1, 'rolled-back', current, sequence, save])
    assert.match(failed.reason, change[3])
    assert.deepEqual([(await activate()).outcome, steps.at(-1).exit], ['blocked', 1])
    const started = await installation(open => open.start(launch))
    assert.deepEqual([started.outcome, started.sequence, started.save], ['started', current, save])
    steps.push({ command: 'start', ...started })
    return web ? picture(started.path, name, `after-${sequence}`) : null
  }

  const project = join(tree, 'examples', name, 'export.json')
  const recipe = JSON.parse(await readFile(project, 'utf8'))
  if (options.renderer) recipe.renderer = options.renderer
  if (name === 'riftfall' && recipe.renderer === 'quads') {
    // Change the page actually drawn by the title, then damage the table of prepared sprites.
    game.art = ['export.json', '"assets/chambers/0.webp"', '"assets/chambers/4.webp"']
    game.brokenArt = ['quads.mjs', 'header[20] = 0x32714652', 'header[20] = 0', /rend_prepare returned 0/]
  }
  await writeFile(project, JSON.stringify({ ...recipe, id: recipe.id + '.scratch' }, null, 2))

  await rend('create')
  await sign(1)
  const first = await works(1, 'installed', 1, null)
  if (save !== null) await installation(open => open.save(save))

  await edit(name, game.code)
  await sign(2)
  const second = await works(2, 'updated', 2)
  await edit(name, game.art)
  await sign(3)
  const third = await works(3, 'updated', 3)
  if (web) {
    assert.ok(!first.equals(second), 'the code edit is not on screen')
    assert.ok(!second.equals(third), 'the art edit is not on screen')
  }

  for (const [change, sequence] of [[game.brokenCode, 4], [game.brokenArt, 5]]) {
    const after = await breaks(change, sequence, 3)
    if (web) assert.ok(after.equals(third), 'a broken release changed the installed game')
  }

  assert.equal((await rend('rollback', '1')).sequence, 6)
  const back = await works(6, 'withdrawn', 6)
  if (web) assert.ok(back.equals(first), 'the rollback does not show release 1')
  const { installed: now } = await rend('status', '--target', target)
  assert.deepEqual([now.sequence, now.highWater, now.save], [6, 6, save])
}

/// The trial hook must be in the updater build and nowhere in the exported one.
async function checkHook(name) {
  const code = `
    import { readGame } from './tools/export/project.mjs'
    import { native } from './tools/pixels/build.mjs'
    const project = readGame(${JSON.stringify(name)})
    console.log(JSON.stringify([project.title, await native(project), await native(project, { updates: true })]))`
  const { stdout } = await exec(process.execPath, ['--input-type=module', '--eval', code], { cwd: tree, maxBuffer: 1 << 26 })
  const [title, exported, updater] = JSON.parse(stdout)
  const hooked = async app => (await readFile(join(app, 'Contents/MacOS', title))).includes('REND_TRIAL')
  assert.deepEqual([await hooked(exported), await hooked(updater)], [false, true])
}

const evidence = { target, renderer: options.renderer, browser: browser && `${engine} ${browser.version()}`, node: process.version, passed: false, games: {} }
try {
  for (const name of options.game ? [options.game] : Object.keys(GAMES)) {
    await check(name, evidence.games[name] = []) // kept as it goes, for a run that fails
    if (!web) await checkHook(name)
    console.log(`${name}: six releases on ${target}, two of them broken and refused`)
  }
  evidence.passed = true
  await rm(tree, { recursive: true, force: true })
} finally {
  await browser?.close()
  await writeFile(join(folder, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n')
  console.log(folder)
}
