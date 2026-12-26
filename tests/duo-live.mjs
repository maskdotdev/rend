// Drive the real desktop window and browser against a shared local gateway.
// Capture the checkpoint *before* the kill. Prove the unplayed prefix first,
// then give the same turn to the other player and inspect both databases.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replayCase } from '../tools/preview/case-file.mjs'
import { readBag } from './encounter-digits.mjs'

const players = ['native', 'web']
const byName = list => Object.fromEntries(list.map(entry => [entry.name, entry]))
const read = file => readFile(file, 'utf8')
const sameRecords = ({ receipts, digest, kills, owner, seats }) => ({ receipts, digest, kills, owner, seats })

function accepted(seat, command, expected) {
  const action = seat.requests.at(-1)
  assert.equal(action.command, command)
  assert.equal(action.status, 'accepted')
  assert.ok(expected?.length > 10)
  for (const field of ['selectedId', 'sentId', 'serverId']) assert.equal(action[field], expected, field)
  return action
}

function checkHunt({ native, web }, phase) {
  assert.ok(native.world && native.world === web.world)
  assert.notEqual(native.ids.hero, web.ids.hero)
  assert.ok(native.ids.mob && native.ids.mob === web.ids.mob)
  for (const c of [native, web]) {
    assert.ok(c.partner && c.online && !c.pending)
    assert.equal(c.error, null)
    assert.equal(c.phase, phase)
    assert.deepEqual(c.stored, { kills: +(phase >= 2), ground: c.ground, bag: c.bag })
  }
}

export async function playDuo({ api, cli, page, until, here, edit, refresh, measure, keep, evidence }, resets = 0) {
  const report = { screenshots: {}, cases: {}, counts: {} }
  const atlas = here('.rend/fractara/assets/atlas.png')
  const live = (...args) => cli('live', 'fractara', '--duo', ...args)
  const touches = async (x, y) => {
    await api('down', { target: 'native', x, y })
    await api('up', { target: 'native', x, y })
  }

  async function see(phase, isReady = () => true) {
    const result = await until('encounter', ({ encounters }) => {
      assert.deepEqual(encounters.map(c => c.name).sort(), players)
      for (const c of encounters) if (c.status === 2) assert.fail(c.name + ' lost its connection. ' + c.error)
      return encounters.every(c => c.phase === phase && c.partner && c.online && !c.pending &&
        c.stored?.bag === c.bag && c.stored?.ground === c.ground && c.stored?.kills === +(phase >= 2)) &&
        isReady(byName(encounters))
    }, 'both clients in phase ' + phase)
    const pair = byName(result.encounters)
    checkHunt(pair, phase)
    return pair
  }

  async function capture(label, owner) {
    const { frames } = await api('capture')
    const pair = byName(frames)
    report.screenshots[label] = {}
    for (const name of players) {
      const { file, state } = pair[name]
      assert.equal(state[23], name === 'native' ? 4 : 5)
      assert.equal(!!state[31], name === 'web')
      report.screenshots[label][name] = await keep(file, label + '-' + name + '.png')
      if (name === owner) {
        const count = await readBag(file, atlas, name === 'web')
        assert.equal(count, state[2], name + ' visible Rift Motes')
        report.counts[label] = count
      } else if (owner) {
        assert.deepEqual([state[2], state[3], state[13]], [0, 0, 0])
      }
    }
    return pair
  }

  async function save(label, pair) {
    const { cases } = await live('save')
    assert.equal(cases.length, 2)
    report.cases[label] = {}
    for (const item of cases) {
      const { name } = item
      const recorded = JSON.parse(await read(item.file))
      assert.equal(recorded.report.world, pair[name].world)
      const teammate = pair[name === 'native' ? 'web' : 'native']
      assert.ok(!JSON.stringify(recorded.report).includes(teammate.ids.hero), 'leaked partner id')
      assert.deepEqual(recorded.report.requests, pair[name].requests)
      assert.equal(recorded.report.boundary, 'join', 'kept the input prefix')
      assert.ok(recorded.tape.steps.some(s => s.calls.some(([, op]) => op === 1)), 'missing original touch')
      // Replay the exported copy and verify the screenshot the reader sees.
      const file = await keep(item.file, report.screenshots[label][name] + '.rendcase')
      report.cases[label][name] = { file, path: evidence ? join(evidence, file) : item.file }
    }
  }

  const initial = await see(0)
  const opening = await capture('opening')
  await touches(495, 242)
  await page.touchscreen.tap(247, 355)
  await see(0, pair => players.every(p => pair[p].selected === pair[p].ids.mob))
  // The README saves before throwing. An injured spawn can regenerate
  // mid-copy, even when both players are idle and their clocks are held.
  const ready = await live('checkpoint')
  const { phase, hp } = ready.worlds.checkpoint
  assert.equal(phase, 'ready')
  assert.ok(hp > 0)
  for (const name of players) {
    const [current, maximum] = opening[name].state.slice(14, 16)
    assert.deepEqual([current, maximum], [hp, hp], name + ' starts with a fully healed Skitterer')
  }
  report.ready = { hp, ms: ready.ms }
  console.log('Ready checkpoint saved at full health in', ready.ms, 'ms')
  await live('play', 'native:B')
  const prefix = await see(1)
  assert.deepEqual([prefix.native.bolas, prefix.web.bolas], [2, 3])
  assert.ok(accepted(prefix.native, 'throw', prefix.native.ids.mob).stunMs > 0)
  assert.deepEqual(prefix.web.requests, [])
  for (let i = 0; i < 3; i++) await api('step', { ticks: 8 })
  const cut = await capture('stun')
  const saved = report.checkpoint = await live('checkpoint')
  const image = saved.worlds.checkpoint
  assert.equal(image.phase, 'stunned')
  assert.ok(image.rows > 0 && image.tables > 0 && image.receipts > 0)
  assert.deepEqual(sameRecords(image), sameRecords(saved.worlds.original))
  for (const name of players) assert.equal(cut[name].hash, saved.seats[name].hash)

  async function win(label, owner) {
    const partner = owner === 'native' ? 'web' : 'native'
    if (owner === 'web') await page.touchscreen.tap(279, 718)
    else await touches(849, 328)
    const defeat = await see(2, pair => pair[owner].ground > 0)
    const hit = accepted(defeat[owner], 'attack', defeat[owner].ids.mob)
    assert.ok(hit.killed && hit.quantity >= 20 && hit.quantity <= 30)
    assert.equal(defeat[owner].ground, hit.quantity)
    assert.equal(defeat[partner].ids.loot, null)
    assert.equal(defeat[partner].ground, 0)
    assert.deepEqual(defeat[partner].requests, prefix[partner].requests)
    const loot = defeat[owner].ids.loot
    if (owner === 'web') {
      await page.touchscreen.tap(247, 355)
      await see(2, pair => pair.web.selected === loot)
      await page.touchscreen.tap(195, 718)
    } else await live('play', 'native:P')
    const result = await see(3)
    assert.equal(accepted(result[owner], 'pickup', loot).quantity, hit.quantity)
    assert.equal(result[owner].bag, hit.quantity)
    assert.equal(result[partner].bag, 0)
    const active = (await api('worlds')).worlds[label]
    assert.equal(active.owner, owner)
    for (const name of players) assert.equal(active.seats[name].bag, result[name].bag)
    return { active, result }
  }

  const original = await win('original', 'web')
  // Do the minimum work on Fractara's real stun clock. The original
  // client histories are still available for export when we return.
  const originalScreen = await capture('original', 'web')
  const restore = report.restore = await live('branch')
  assert.ok(restore.worlds.matched && restore.worlds.originalUnchanged)
  assert.notEqual(restore.worlds.branch.id, initial.web.world)
  assert.deepEqual(sameRecords(restore.worlds.branch), sameRecords(image))
  const before = await see(1)
  const restored = byName((await api('inspect')).frames)
  for (const name of players) {
    assert.deepEqual(before[name].requests, prefix[name].requests)
    assert.deepEqual(before[name].ids, prefix[name].ids)
    assert.equal(before[name].world, restore.worlds.branch.id)
    assert.equal(restore.seats[name].hash, saved.seats[name].hash)
    assert.deepEqual(restored[name].state, cut[name].state)
  }
  console.log('Both clients restored a matching prefix across', image.tables, 'tables in', restore.ms, 'ms')

  await capture('restored')
  const branch = await win('branch', 'native')
  await api('redeliver', { target: 'native' })
  await capture('branch', 'native')
  await save('branch', branch.result)
  const changed = report.changed = await live('worlds')
  assert.ok(changed.worlds.prefixMatched && !changed.worlds.matched && changed.worlds.originalUnchanged)
  assert.deepEqual(sameRecords(changed.worlds.original), sameRecords(original.active))
  assert.deepEqual(sameRecords(changed.worlds.branch), sameRecords(branch.active))
  assert.deepEqual(sameRecords(changed.worlds.checkpoint), sameRecords(image))
  assert.notEqual(changed.worlds.branch.digest, changed.worlds.original.digest)
  const returned = report.returned = await live('return')
  assert.ok(returned.worlds.originalUnchanged && !returned.worlds.branch)
  assert.deepEqual(sameRecords(returned.worlds.original), sameRecords(original.active))
  const back = await capture('returned', 'web')
  await api('redeliver', { target: 'web' })
  assert.deepEqual(sameRecords((await api('worlds')).worlds.original), sameRecords(original.active))
  await save('original', original.result)
  for (const name of players) {
    assert.deepEqual(back[name].state, originalScreen[name].state)
    assert.equal(returned.seats[name].hash, originalScreen[name].hash)
  }
  console.log('Rift Motes read from the screenshots', report.counts)

  // Repeat after returning to the original. Every seat must get a new
  // connection, the same two actors and a new world with unspent inventory.
  const fresh = await live('play', 'T', 'web:B', 'native:A', 'native:P', '--fresh')
  const next = byName(fresh.encounters)
  checkHunt(next, 3)
  assert.notEqual(next.web.world, initial.web.world)
  assert.equal(next.native.bolas, 3)
  assert.equal(next.web.bolas, 2)
  assert.ok(next.native.bag > 0 && next.web.bag === 0)
  assert.equal((await live('worlds')).worlds.checkpoint, null)
  report.standby = returned.worlds.standby
  report.freshMs = fresh.setupMs
  report.playMs = fresh.ms
  console.log('Fresh shared hunt ready in', fresh.setupMs, 'ms and played in', fresh.ms, 'ms')

  // A durable cut with loot already in the bag must survive the real
  // gateway's late-join path, which no longer sees the kill or the drop.
  const paid = (await live('checkpoint')).worlds.checkpoint
  assert.equal(paid.phase, 'collected')
  const again = await live('branch')
  assert.ok(again.worlds.prefixMatched && again.worlds.originalUnchanged)
  assert.deepEqual(sameRecords(again.worlds.branch), sameRecords(paid))
  await live('play', 'web:C')
  const rejoined = await see(3)
  assert.equal(rejoined.web.connections, next.web.connections + 1)
  assert.equal(rejoined.native.connections, next.native.connections)
  assert.equal(rejoined.native.bag, next.native.bag)
  assert.equal(rejoined.web.bag, 0)
  await refresh()
  const replaced = await see(3, pair => pair.web.connections === 1 && pair.web.requests.length === 0)
  assert.equal(replaced.web.ids.hero, next.web.ids.hero)
  assert.equal(replaced.web.world, again.worlds.branch.id)
  assert.equal(replaced.web.bag, 0)
  assert.equal(replaced.native.bag, next.native.bag)
  const hud = 'examples/fractara/src/hud.blood'
  const source = await read(here(hud))
  const changedText = source.replace('Rift Motes collected', 'Rift Motes secured')
  assert.notEqual(changedText, source)
  report.reloadMs = await edit(hud, changedText)
  const left = await live('return')
  assert.equal(left.worlds.originalUnchanged, true)
  assert.deepEqual(sameRecords(left.worlds.original), sameRecords(paid))
  for (const name of players) {
    assert.equal(left.restored[name].hash, again.seats[name].previousHash)
    assert.equal(left.restored[name].revision, again.seats[name].revision)
    assert.notEqual(left.seats[name].revision, left.restored[name].revision)
  }
  assert.equal(left.checkpointNeedsUpdate, true)
  report.rejoin = { phase: paid.phase, owner: paid.owner, digest: paid.digest, restored: left.restored, note: left.note }
  await assert.rejects(api('branch'), /game was rebuilt/)
  const reloaded = await see(3)
  for (const name of players) {
    assert.equal(reloaded[name].world, next[name].world)
    assert.deepEqual(reloaded[name].requests, next[name].requests)
  }
  await live('play', 'T', 'native:B', '--fresh')
  await see(1)
  if (measure) {
    await api('resume')
    report.pace = await measure()
    console.log('Shared stun', report.pace.native.fps, 'native swaps/s,', report.pace.web.fps, 'WebGL draws/s')
  }

  // Both clients submit the same attack before either gets a reply. One
  // gesture must lose, without sending a second kill or stranding either UI.
  const simultaneous = await api('key', { key: 'A' })
  assert.deepEqual(simultaneous.frames.map(f => f.state[8]), [2, 2])
  const raced = await see(2, pair => players.every(name => pair[name].requests.at(-1)?.command === 'attack'))
  const winner = raced.native.ground ? 'native' : 'web'
  const loser = winner === 'native' ? 'web' : 'native'
  const quantity = accepted(raced[winner], 'attack', raced[winner].ids.mob).quantity
  const refused = raced[loser].requests.at(-1)
  assert.equal(refused.status, 'rejected')
  assert.equal(refused.sentId, null)
  assert.equal(raced[loser].ground, 0)
  await live('play', winner + ':P')
  const credited = await see(3)
  assert.equal(credited[winner].bag, quantity)
  assert.equal(credited[loser].bag, 0)
  const final = (await api('worlds')).worlds.original
  assert.equal(final.owner, winner)
  assert.equal(final.kills, 1)
  report.race = { winner, quantity, kills: final.kills }

  if (resets) {
    const ids = new Set([initial.web.world, next.web.world])
    report.resets = []
    for (let i = 0; i < resets; i++) {
      const start = performance.now()
      await until('worlds', result => result.worlds.standby === 'ready', 'both spare connections', 60000)
      const waitedMs = Math.round(performance.now() - start)
      // Switch roles every hunt. Request the second hunt as soon as the first
      // ends so that a pre-opened world cannot hide the cost of creating one.
      for (const [thrower, owner] of [['native', 'web'], ['web', 'native']]) {
        const prepared = owner === 'web'
        const began = performance.now()
        const session = await live('play', 'T', thrower + ':B', owner + ':A', owner + ':P', '--fresh')
        const wallMs = Math.round(performance.now() - began)
        const hunt = byName(session.encounters)
        checkHunt(hunt, 3)
        assert.ok(!ids.has(hunt.web.world), 'reused an earlier hunt')
        ids.add(hunt.web.world)
        assert.equal(hunt[thrower].bolas, 2)
        assert.equal(hunt[thrower].bag, 0)
        assert.equal(hunt[owner].bolas, 3)
        assert.ok(hunt[owner].bag > 0)
        report.resets.push({ prepared, owner, waitedMs: prepared ? waitedMs : 0,
          setupMs: session.setupMs, playMs: session.ms, wallMs })
        console.log(prepared ? 'Prepared' : 'Back-to-back', i + 1, 'ready in', session.setupMs, 'ms, CLI finished in', wallMs, 'ms')
      }
    }
  }

  // Do CPU-heavy offline replays last so server wall time cannot expire the saved stun.
  for (const group of Object.values(report.cases)) for (const entry of Object.values(group)) {
    const result = await replayCase(entry.path, { runs: 10000 })
    assert.ok(result.ok && result.matched && result.passed, entry.file)
    assert.equal(result.case.image, 'verified', entry.file)
    delete entry.path
    Object.assign(entry, { steps: result.steps, ...result.benchmark })
    console.log(entry.file, result.steps, 'steps ×', entry.runs, 'in', entry.totalMs.toFixed(1), 'ms')
  }
  return report
}
