// Delivery routes for every shell and platform, from synthetic manifests.
// Usage: node --test tests/ota-routes.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { changeReport, formatReport } from '../tools/ota/routes.mjs'

const TARGETS = ['macOS', 'Linux', 'Windows', 'Web', 'iOS', 'Android', 'Xbox', 'PS4', 'Switch']
const CONSOLES = ['Xbox', 'PS4', 'Switch']
const file = (digit, size = 100) => ({ sha256: digit.repeat(64), size })
const base = () => ({
  format: 1, title: 'wispwake', channel: 'internal', sequence: 1, expires: 1_800_000_000_000, action: 'update',
  shell: { min: 1, max: 2 }, abi: 2, protocol: 1, save: 1, capabilities: ['material', 'sprites', 'wasm'],
  files: { game: file('a'), lake: file('b'), atlas: file('c'), material: file('d') },
})
const next = (fields = {}, files = {}) => ({ ...base(), sequence: 2, ...fields, files: { ...base().files, ...files } })
const profile = (fields = {}) => ({
  title: 'wispwake', channel: 'internal', shell: 1, abi: 2, protocol: 1, save: 1,
  capabilities: ['material', 'sprites', 'wasm'], ...fields,
})
const routes = report => Object.fromEntries(report.targets.map(({ target, route }) => [target, route]))
const every = route => Object.fromEntries(TARGETS.map(target => [target, route]))
const reasons = report => [...report.targets, ...report.shells].map(({ reason }) => reason)

test('a new install carries every file and counts as logic', () => {
  const report = changeReport(null, base())
  assert.deepEqual(report.changes, ['game', 'lake', 'atlas', 'material'])
  assert.equal(report.kind, 'logic')
  assert.deepEqual(routes(report), every('platform-update'))
  for (const reason of reasons(report)) assert.match(reason, /^This update is a new install with game logic\./)
})

test('any game difference is logic, whatever else changed', () => {
  for (const [files, changes] of [
    [{ game: file('e') }, ['game']],
    [{ game: file('a', 101) }, ['game']],
    [{ material: file('f'), game: file('e'), lake: file('9') }, ['game', 'lake', 'material']],
  ]) {
    const report = changeReport(base(), next({}, files))
    assert.deepEqual(report.changes, changes)
    assert.equal(report.kind, 'logic')
    assert.deepEqual(routes(report), every('platform-update'))
    for (const reason of reasons(report)) assert.match(reason, /^This update changes game logic\./)
  }
})

test('assets need review, or a platform release on consoles', () => {
  for (const role of ['lake', 'atlas', 'material']) {
    const report = changeReport(base(), next({}, { [role]: file('e') }))
    assert.deepEqual(report.changes, [role])
    assert.equal(report.kind, 'assets')
    for (const [target, route] of Object.entries(routes(report))) {
      assert.equal(route, CONSOLES.includes(target) ? 'platform-update' : 'review', target)
    }
    for (const reason of reasons(report)) assert.ok(reason.startsWith(`This update changes only ${role}.`), reason)
  }
  const all = changeReport(base(), next({}, { lake: file('1'), atlas: file('2'), material: file('3') }))
  assert.match(all.targets[0].reason, /changes only lake, atlas and material\./)
})

test('a new head for the same files is metadata', () => {
  const report = changeReport(base(), next({ expires: 1_900_000_000_000 }))
  assert.deepEqual(report.changes, [])
  assert.equal(report.kind, 'metadata')
  assert.deepEqual(routes(report), every('review'))
  for (const reason of reasons(report)) assert.match(reason, /^This update changes no files\./)
})

test('a withdrawal is classified by its content', () => {
  const logic = changeReport(next({}, { game: file('e') }), next({ sequence: 3, action: 'withdraw' }))
  assert.equal(logic.kind, 'logic')
  assert.deepEqual(routes(logic), every('platform-update'))
  for (const reason of reasons(logic)) assert.match(reason, /^This withdrawal changes game logic\./)

  const art = changeReport(next({}, { lake: file('e') }), next({ sequence: 3, action: 'withdraw' }))
  assert.equal(art.kind, 'assets')
  assert.match(art.targets[0].reason, /^This withdrawal changes only lake\./)

  const fresh = changeReport(null, next({ action: 'withdraw' }))
  assert.equal(fresh.kind, 'logic')
  assert.match(fresh.targets[0].reason, /^This withdrawal is a new install with game logic\./)
})

test('names all nine release targets in order and never offers them a download', () => {
  for (const after of [next(), next({}, { game: file('e') }), next({}, { lake: file('e') }), next({ capabilities: ['lights'] })]) {
    const { targets } = changeReport(base(), after)
    assert.deepEqual(targets.map(({ target }) => target), TARGETS)
    for (const { target, route, reason } of targets) {
      assert.ok(['review', 'platform-update', 'shell-update'].includes(route), target)
      assert.ok(reason.includes(target), reason)
    }
  }
})

test('two default shells take the update and the old one explains why not', () => {
  for (const after of [next(), next({}, { game: file('e') }), next({}, { atlas: file('e') })]) {
    const { shells } = changeReport(base(), after)
    assert.deepEqual(shells.map(({ name, route }) => [name, route]), [['native', 'ota'], ['web', 'ota'], ['old', 'shell-update']])
    assert.match(shells[0].reason, /Shell 1 meets every requirement\. Internal testing only\.$/)
    assert.match(shells[1].reason, /Shell 2 meets every requirement\./)
    assert.match(shells[2].reason, /This shell cannot take it: no wasm\. Install a compatible shell first\.$/)
  }
})

test('a manifest cannot hide a required capability to make an old shell look eligible', () => {
  const report = changeReport(base(), next({ capabilities: ['material', 'sprites'] }))
  for (const shell of report.shells) {
    assert.equal(shell.route, 'shell-update')
    assert.match(shell.reason, /does not declare wasm/)
  }
})

test('a missing feature needs a new shell everywhere', () => {
  const after = next({ capabilities: ['lights', 'material', 'sprites', 'wasm'] }, { game: file('e') })
  const report = changeReport(base(), after)
  assert.deepEqual(routes(report), every('shell-update'))
  assert.equal(report.targets[4].reason,
    'This update changes game logic. Current shells cannot take it: no lights. Ship a compatible shell for iOS first.')
  assert.deepEqual(report.shells.map(({ route }) => route), ['shell-update', 'shell-update', 'shell-update'])
  assert.match(report.shells[2].reason, /no lights or wasm\./)
})

test('a local shell with extra features does not speak for released platforms', () => {
  const after = next({ capabilities: ['lights', 'material', 'sprites', 'wasm'] })
  const lit = profile({ name: 'lit', capabilities: ['lights', 'material', 'sprites', 'wasm'] })
  const report = changeReport(base(), after, [lit])
  assert.deepEqual(report.shells.map(({ name, route }) => [name, route]), [['lit', 'ota']])
  assert.deepEqual(routes(report), every('shell-update'))
})

test('checks every constraint of a supplied shell', () => {
  for (const [fields, reason] of [
    [{ title: 'other' }, 'title other instead of wispwake'],
    [{ channel: 'beta' }, 'channel beta instead of internal'],
    [{ shell: 0 }, 'shell 0 instead of 1 to 2'],
    [{ shell: 3 }, 'shell 3 instead of 1 to 2'],
    [{ abi: 1 }, 'game ABI 1 instead of 2'],
    [{ protocol: 2 }, 'protocol 2 instead of 1'],
    [{ save: 2 }, 'save format 2 instead of 1'],
    [{ capabilities: ['sprites'] }, 'no material or wasm'],
    [{ abi: 3, save: 2, capabilities: ['material', 'wasm'] }, 'game ABI 3 instead of 2, save format 2 instead of 1, no sprites'],
  ]) {
    const [shell] = changeReport(base(), next(), [profile(fields)]).shells
    assert.equal(shell.route, 'shell-update', reason)
    assert.ok(shell.reason.includes(`cannot take it: ${reason}. `), shell.reason)
  }
  assert.equal(changeReport(base(), next(), [profile({ shell: 2 })]).shells[0].route, 'ota')
})

test('a package beyond every current shell needs a new one on each platform', () => {
  for (const [fields, reason] of [
    [{ shell: { min: 3, max: 3 } }, 'shell 2 instead of 3'],
    [{ abi: 3 }, 'game ABI 2 instead of 3'],
    [{ protocol: 2 }, 'protocol 1 instead of 2'],
    [{ save: 2 }, 'save format 1 instead of 2'],
  ]) {
    const report = changeReport(base(), next(fields))
    assert.deepEqual(routes(report), every('shell-update'))
    assert.ok(report.targets[0].reason.includes(reason), report.targets[0].reason)
  }
  // Either current shell is enough, so a range with only one of them is fine.
  for (const only of [1, 2]) {
    const report = changeReport(base(), next({ shell: { min: only, max: only } }))
    assert.deepEqual(routes(report), every('review'))
    assert.deepEqual(report.shells.map(({ route }) => route === 'ota'), [only === 1, only === 2, false])
  }
})

test('only the internal channel can go over the air', () => {
  const [shell] = changeReport(null, next({ channel: 'public' }), [profile({ channel: 'public' })]).shells
  assert.equal(shell.route, 'shell-update')
  assert.match(shell.reason, /channel public is not open for updates/)
})

test('refuses a head that installed shells would call stale', () => {
  assert.throws(() => changeReport(next({ sequence: 3 }), next()), /Sequence 2 must be newer than 3\. Installed shells would refuse this update\./)
  assert.throws(() => changeReport(next(), next({}, { game: file('e') })), /Sequence 2 must be newer than 2/)
  assert.throws(() => changeReport(next(), next({ action: 'withdraw' })), /refuse this withdraw/)
  assert.equal(changeReport(next(), next()).kind, 'metadata')
})

test('names the broken field of a local shell', () => {
  const report = shell => () => changeReport(null, base(), [profile(), shell])
  assert.throws(report(profile({ name: 'lab', abi: undefined })), /Shell lab needs a whole number for abi\./)
  assert.throws(report(profile({ shell: '1' })), /Shell profile-2 needs a whole number for shell\./)
  assert.throws(report(profile({ title: undefined })), /Shell profile-2 has no title\./)
  assert.throws(report(profile({ capabilities: undefined })), /Shell profile-2 has no capabilities list\./)
})

test('is plain JSON and leaves its input alone', () => {
  const freeze = value => { Object.values(value).forEach(part => typeof part === 'object' && freeze(part)); return Object.freeze(value) }
  const report = changeReport(freeze(base()), freeze(next({}, { lake: file('e') })), freeze([profile(), profile({ shell: 2 })]))
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report)
  assert.deepEqual(Object.keys(report), ['changes', 'kind', 'targets', 'shells'])
  assert.deepEqual(report.shells.map(({ name }) => name), ['profile-1', 'profile-2'])
})

test('prints each route with its reason below it', () => {
  const report = changeReport(base(), next({}, { game: file('e'), lake: file('f') }))
  const text = formatReport(report), lines = text.split('\n')
  assert.deepEqual(lines.slice(0, 6), ['Change: logic', 'Files: game, lake', '', 'Local shells', '  native: ota',
    '    This update changes game logic. Shell 1 meets every requirement. Internal testing only.'])
  for (const { target, route, reason } of report.targets) {
    assert.equal(lines[lines.indexOf(`  ${target}: ${route}`) + 1], '    ' + reason)
  }
  assert.ok(!/undefined|\[object|\t| $/m.test(text))

  const quiet = formatReport(changeReport(base(), next(), []))
  assert.match(quiet, /^Change: metadata\nFiles: none\n\nRelease targets\n/)
})
