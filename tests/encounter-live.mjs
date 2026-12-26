// Exercise the actual clients, the isolated Fractara gateway and the database in one run.
// Only the mutation below touches any source, in the harness's private copy.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { replayCase } from '../tools/preview/case-file.mjs'
import { withEncounter } from './encounter-host.mjs'
import { readBag } from './encounter-digits.mjs'

const { values: options } = parseArgs({ options: {
  duo: { type: 'boolean' }, resets: { type: 'string' }, browser: { type: 'string', default: 'chromium' },
  pace: { type: 'string' }, evidence: { type: 'string' },
} })
assert.ok(['chromium', 'webkit'].includes(options.browser))
if (options.resets !== undefined) {
  options.resets = Number(options.resets)
  assert.ok(options.duo && Number.isInteger(options.resets) && options.resets > 0,
    'Use --duo --resets N for N pairs of prepared and back-to-back hunts')
}
if (options.pace !== undefined) {
  options.pace = Number(options.pace)
  assert.ok(Number.isInteger(options.pace) && options.pace >= 1 && options.pace <= 15, 'Use --pace 1 to 15, within a stun')
}

const read = file => readFile(file, 'utf8')
const mob = c => c.ids.mob
const bagOpen = c => c.panel === 4
const selected = c => c.panel === 2 && c.selected === mob(c)
const chooser = c => c.panel === 1 && !c.selected
const map = c => c.panel === 0 && !c.selected
const received = (c, which) => !c.pending && c.status === 1 && c.requests.at(-1)?.command === which

function accepted(c, command, id) {
  const request = c.requests.at(-1)
  assert.equal(request.command, command)
  assert.equal(request.status, 'accepted')
  assert.ok(id && id.length > 10, 'Missing authoritative id for ' + command)
  for (const k of ['selectedId', 'sentId', 'serverId']) assert.equal(request[k], id, k)
  return request
}

function inventory(c, kills, ground, bag) {
  assert.deepEqual(c.stored, { kills, ground, bag }, c.name + ' database')
  assert.deepEqual([c.ground, c.bag], [ground, bag], c.name + ' checkpoint')
}

if (options.duo) {
  const { playDuo } = await import('./duo-live.mjs')
  await withEncounter(options, hosts => playDuo(hosts, options.resets))
} else await withEncounter(options, playSolo)

async function playSolo({ api, cli, page, until, here, edit, measure, keep }) {
  const report = { screenshots: {}, cases: {}, counts: {} }
  const atlas = here('.rend/fractara/assets/atlas.png')
  const quantities = new Map(), loot = new Map()
  const started = performance.now()
  const key = (key, target = 'all') => api('key', { target, key })
  async function tap([x, y], portrait) {
    await api('down', { x, y, target: 'native' })
    await api('up', { x, y, target: 'native' })
    if (portrait) await page.touchscreen.tap(...portrait)
  }
  async function wait(label, condition, target) {
    const { encounters } = await until('encounter', ({ encounters }) => {
      assert.deepEqual(encounters.map(c => c.name).sort(), ['native', 'web'])
      return encounters.every(c => {
        assert.equal(c.error, null, c.name + ' ' + label + ' ' + c.error)
        return target && c.name !== target || condition(c)
      })
    }, label, 45000)
    return target ? encounters.find(c => c.name === target) : encounters
  }
  async function capture(label, expected, target = 'all') {
    const { frames } = await api('capture', { target })
    assert.equal(frames.length, target === 'all' ? 2 : 1)
    report.screenshots[label] = {}
    for (const { file, name, state } of frames) {
      assert.equal(state[0], 3)
      assert.equal(!!state[31], name === 'web')
      report.screenshots[label][name] = await keep(file, label + '-' + name + '.png')
      if (expected) {
        const count = await readBag(file, atlas, name === 'web')
        assert.equal(count, expected(name), name + ' visible Motes at ' + label)
        report.counts[label] ??= {}
        report.counts[label][name] = count
      }
    }
  }
  async function select(both = true) {
    const target = both ? undefined : 'native'
    await tap([495, 242], both && [247, 355])
    await wait('single target', selected, target)
    await key('Esc', target)
    await wait('dismiss', map, target)
    await tap([423, 242], both && [188, 355])
    await wait('choose a target', chooser, target)
    if (both) await capture('chooser')
    await tap([849, 328], both && [279, 718])
    await wait('chosen Skitterer', selected, target)
  }

  for (const c of await wait('ready', c => c.status === 1 && map(c))) {
    assert.equal(c.bolas, 3)
    assert.equal(c.requests.length, 0)
    inventory(c, 0, 0, 0)
  }
  await capture('ready')
  await select()
  await key('B', 'native')
  await page.touchscreen.tap(110, 718)
  for (const c of await wait('stun', c => c.phase === 1 && received(c, 'throw'))) {
    assert.ok(selected(c) && c.hp > 0 && c.stun > 0)
    assert.ok(accepted(c, 'throw', mob(c)).stunMs > 0)
  }
  // Give the shader a few frames of motion even in a paused run.
  await api('step', { ticks: 8 })
  await api('step', { ticks: 8 })
  await capture('stunned')
  const beforePace = performance.now()
  if (measure) {
    await api('resume')
    report.pace = await measure()
    console.log('Stunned', report.pace.native.fps, 'native swaps/s,', report.pace.web.fps, 'WebGL draws/s')
  }
  const pacingMs = performance.now() - beforePace
  await tap([849, 328], [279, 718])
  for (const c of await wait('kill', c => c.phase === 2 && received(c, 'attack') && c.stored?.kills === 1)) {
    const hit = accepted(c, 'attack', mob(c))
    assert.equal(hit.killed, true)
    assert.equal(c.hp, 0)
    assert.ok(hit.quantity >= 20 && hit.quantity <= 30)
    quantities.set(c.name, hit.quantity)
    loot.set(c.name, c.ids.loot)
    inventory(c, 1, hit.quantity, 0)
  }
  report.drops = Object.fromEntries(quantities)
  const amount = name => quantities.get(name)
  await capture('dropped')
  await tap([495, 242], [247, 355])
  await wait('select loot', c => c.panel === 3 && c.selected === loot.get(c.name))
  await tap([765, 328], [195, 718])
  for (const c of await wait('pickup', c => c.phase === 3 && bagOpen(c) && received(c, 'pickup') && !c.stored?.ground)) {
    assert.equal(accepted(c, 'pickup', loot.get(c.name)).quantity, amount(c.name))
    inventory(c, 1, 0, amount(c.name))
  }
  await capture('pickup', amount)
  for (const c of (await api('redeliver')).encounters) {
    assert.equal(c.requests.length, 3)
    inventory(c, 1, 0, amount(c.name))
  }
  await capture('duplicate', amount)
  await tap([680, 328], [110, 718])
  await wait('rejoin', c => received(c, 'reconnect') && c.connections === 2 && map(c))
  await tap([894, 498], [324, 802])
  const finished = await wait('reopen Items', bagOpen)
  for (const c of finished) {
    assert.deepEqual(c.requests.map(r => r.command), ['throw', 'attack', 'pickup', 'reconnect'])
    assert.ok(c.requests.every(r => r.status === 'accepted'))
    inventory(c, 1, 0, amount(c.name))
  }
  await capture('reopened', amount)
  report.playMs = Math.round(performance.now() - started - pacingMs)
  report.encounters = finished
  console.log('Play and assertions', report.playMs, 'ms. Verified drops, duplicate receipts and rejoin', report.drops)

  async function save(label, target) {
    const [saved] = (await api('save', { target })).cases
    assert.equal(saved.name, target)
    const file = await keep(saved.file)
    await keep(saved.image)
    const result = await replayCase(saved.file, label === 'fault' ? {} : { runs: 10000 })
    assert.ok(result.ok && result.matched)
    report.cases[label] = { ...result, case: { ...result.case, file } }
    return { result, path: saved.file, document: JSON.parse(await read(saved.file)) }
  }
  const native = await save('native', 'native')
  const web = await save('web', 'web')
  for (const { result, document } of [native, web]) {
    assert.ok(result.passed)
    assert.equal(result.requests, 4)
    assert.equal(document.report.boundary, 'join')
    assert.ok(document.tape.steps.some(s => s.calls.some(([, op]) => op === 1)), 'record a real touch')
    console.log(document.report.name, result.steps, 'steps × 10000 simulations in', result.benchmark.totalMs.toFixed(2), 'ms')
  }

  // Seed a double credit for high-level characters on rejoin. This tests a realistic
  // failure that a small example character does not exercise. Never edit the checkout.
  const file = 'examples/fractara/src/logic.blood'
  const good = await read(here(file))
  const bad = good.replace('s.bag = motes', 's.bag = if s.level >= 20 { s.bag + motes } else { motes }')
  assert.notEqual(bad, good, 'fault injection site changed')
  report.injectMs = await edit(file, bad)
  await key('C', 'web')
  await wait('faulty rejoin', c => received(c, 'reconnect') && c.connections === 3 && map(c), 'web')
  await page.touchscreen.tap(324, 802)
  const wrong = await wait('bad count', bagOpen, 'web')
  assert.equal(wrong.stored.bag, amount('web'))
  assert.equal(wrong.bag, 2 * amount('web'))
  await capture('fault', name => 2 * amount(name), 'web')
  const failure = await save('fault', 'web')
  assert.equal(failure.result.passed, false)
  assert.deepEqual(failure.result.checks.find(c => c.name === 'bag'), {
    name: 'bag', actual: wrong.bag, expected: wrong.stored.bag,
  })
  report.repairMs = await edit(file, good)
  const module = here('.rend/preview/objects/' + web.document.manifest.game + '.wasm')
  const retry = await replayCase(failure.path, { retryModule: module })
  assert.ok(retry.ok && !retry.matched && retry.passed)
  assert.equal(retry.bag, amount('web'))
  report.fixed = { ...retry, case: { ...retry.case, file: report.cases.fault.case.file } }
  await key('C', 'web')
  await wait('repaired rejoin', c => received(c, 'reconnect') && c.connections === 4 && map(c), 'web')
  await page.touchscreen.tap(324, 802)
  inventory(await wait('fixed count', bagOpen, 'web'), 1, 0, amount('web'))
  await capture('fixed', amount, 'web')
  console.log('Captured and replayed double credit. Repair passed offline and after reconnect.')

  const steps = native.document.tape.steps
  const step = steps.findIndex(s => s.calls.some(([, op, code]) => op === 10 && code === 66))
  assert.ok(step >= 0, 'missing Throw Bolas')
  const branch = await replayCase(native.path, { change: { step, key: 67 } })
  const withheld = steps.slice(step + 1).flatMap(s => s.calls).filter(([, op]) => op === 8).length
  assert.ok(!branch.ok && branch.needsServer && withheld > 0)
  assert.deepEqual([branch.step, branch.withheld, branch.recorded.pending, branch.proposed.pending], [step, withheld, 1, 4])
  report.branch = { ...branch, case: { ...branch.case, file: report.cases.native.case.file } }

  const reset = performance.now()
  await api('reset', { target: 'native' })
  const fresh = await wait('fresh world', c => received(c, 'reset') && c.stored?.kills === 0, 'native')
  report.newWorldMs = Math.round(performance.now() - reset)
  inventory(fresh, 0, 0, 0)
  await select(false)
  await key('C', 'native')
  const changed = await wait('changed action', c => received(c, 'reconnect') && c.connections > fresh.connections, 'native')
  assert.equal(changed.requests.at(-1).status, 'accepted')
  assert.deepEqual(changed.requests.slice(-2).map(r => r.command), ['reset', 'reconnect'])
  assert.ok(changed.hp > 0 && !changed.stun && changed.phase === 0)
  inventory(changed, 0, 0, 0)
  report.fresh = changed
  console.log('Withheld', withheld, 'server inputs. Fresh world confirmed reconnect with no kill or drop.')

  // One command should be enough for a new agent, even after all the edits and hunts above.
  const session = await cli('live', 'fractara', '--server', 'play', 'T', 'B', 'A', 'P', 'C', 'I', '--fresh', '--save')
  assert.deepEqual(session.targets, ['native', 'web'])
  const hunts = {}
  for (const c of session.encounters) {
    assert.ok(bagOpen(c) && c.bag >= 20 && c.bag <= 30)
    inventory(c, 1, 0, c.bag)
    const item = session.cases.find(x => x.name === c.name)
    assert.equal(item.boundary, 'reset')
    const replay = await replayCase(item.file)
    assert.ok(replay.ok && replay.matched && replay.passed)
    assert.deepEqual(replay.case.requests.map(r => r.command), ['reset', 'throw', 'attack', 'pickup', 'reconnect'])
    assert.equal(await readBag(item.image, atlas, c.tall), c.bag)
    hunts[c.name] = { bag: c.bag, file: await keep(item.file), image: await keep(item.image) }
  }
  report.agent = { ms: session.ms, setupMs: session.setupMs, actions: session.actions, hunts }
  console.log('Six keys on both clients in', session.ms, 'ms after', session.setupMs, 'ms of setup')
  return report
}
console.log('PASS — Fractara on native and web')
