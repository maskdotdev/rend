import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { History } from '../tools/preview/history.mjs'
import { Target } from '../tools/preview/targets.mjs'

test('two fast web inputs reach the recorder in presentation order while a response is still in flight', async t => {
  let socket, send
  const sent = []
  const blocked = Promise.withResolvers()
  const host = `export const start = globalThis.fakeHost`
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      if (name === './host.mjs') return { url: 'data:text/javascript,' + encodeURIComponent(host), shortCircuit: true }
      return next(name, ctx)
    },
  })
  const mocks = {
    window: { addEventListener() {} }, document: { querySelector: () => ({}) },
    EventSource: class { constructor() { socket = this } },
    fakeHost(_stage, report) {
      send = report
      return { load: async () => ({ id: 1 }), call: async () => ({ id: 2 }) }
    },
    async fetch(url, { body }) {
      const message = JSON.parse(body)
      sent.push([url, message.serial, message.id, message.input?.[1]])
      if (message.serial === 2) await blocked.promise
      return { arrayBuffer() {} }
    },
  }
  for (const [key, value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key])
  }
  t.after(() => hooks.deregister())
  await import('../platform/web/app.mjs')
  const event = message => socket.onmessage({ data: JSON.stringify(message) })
  event({ type: 'hello', key: 'page' })
  event({ type: 'load' })
  await turn()
  const touch = { id: 0, input: [0, 1, 188, 355, 65536, 1] }
  send(touch)
  touch.input[1] = 2
  send(touch)
  event({ type: 'call' })
  await turn()
  assert.deepEqual(sent, [['/ack/page', 1, 1, undefined], ['/ack/page', 2, 0, 1]])
  blocked.resolve()
  await turn()
  assert.deepEqual(sent.slice(2), [['/ack/page', 3, 0, 2], ['/ack/page', 4, 2, undefined]])
})

test('a missing web press starts a fresh checkpoint, even if it arrives after release', async () => {
  const history = new History()
  const target = new Target('web', () => {}, () => {})
  target.onFrame = history.accept.bind(history)
  const revision = '0123456789abcdef'
  const frame = { revision, id: 0, type: 'frame', paused: true, state: Array(32).fill(0).with(0, 3),
    draws: 20, hash: 42, activated: 0, command: 0 }
  const loaded = target.request('load', { revision })
  target.receive({ ...frame, serial: 1, id: 1 })
  await loaded
  const released = { ...frame, serial: 3, input: [0, 2, 188, 355, 1, 1], state: frame.state.with(6, 1) }
  target.receive(released)
  target.receive({ ...frame, serial: 2, input: [0, 1, 188, 355, 1, 1] })
  target.receive({ ...frame, serial: 4, input: [0, 10, 27, 0, 0, 1] })
  const { tape, boundary } = history.save(target.latest)
  assert.equal(boundary, 'unknown input')
  assert.deepEqual(tape.initial.state, released.state)
  assert.equal(tape.steps.length, 1)
  assert.equal(tape.steps[0].calls[0][1], 10)
})
