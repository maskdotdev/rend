// The desktop lines for the private hold and restore messages. tests/native-stage.c checks the host.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Target, desktopLine } from '../tools/preview/targets.mjs'

const revision = '0123456789abcdef'
const state = Array.from({ length: 32 }, (_, i) => i === 31 ? 0xffffffff : i)

test('hold and restore become strict desktop lines', () => {
  assert.equal(desktopLine({ type: 'hold', id: 4, held: true }), 'HOLD 4 1')
  assert.equal(desktopLine({ type: 'hold', id: 5, held: false }), 'HOLD 5 0')
  const line = desktopLine({ type: 'restore', id: 6, revision, paused: false, state })
  assert.equal(line, `RESTORE 6 ${revision} 0 ${state.join(' ')}`)
  assert.equal(line.split(' ').length, 36)
  assert.match(desktopLine({ type: 'restore', id: 7, revision, paused: true, state }), /^RESTORE 7 \w{16} 1 0 1 /)
})

test('a restore settles only on its own frame of the same revision', async () => {
  const lines = []
  const target = new Target('native', message => lines.push(desktopLine(message)), () => {})
  const frame = { type: 'frame', revision, paused: true, state, hash: 1, draws: 1, activated: 0, command: 0 }
  const restored = target.request('restore', { state, paused: true, revision })
  target.receive({ ...frame, id: 0, paused: false })
  target.receive({ ...frame, id: 1 })
  assert.deepEqual((await restored).state, state)
  assert.equal(target.latest.paused, true)

  const stale = target.request('restore', { state, paused: true, revision })
  target.receive({ ...frame, id: 2, revision: 'f'.repeat(16) })
  await assert.rejects(stale, /did not match/)
  const refused = target.request('hold', { held: false })
  target.receive({ type: 'rejected', id: 3, revision, error: 'no screen' })
  await assert.rejects(refused, /no screen/)
  assert.deepEqual(lines.map(line => line.split(' ', 2).join(' ')), ['RESTORE 1', 'RESTORE 2', 'HOLD 3'])
})
