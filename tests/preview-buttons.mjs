// The browser's held buttons: every press and release reaches the game, in order.
import assert from "node:assert/strict"
import { test } from "node:test"
import { LEFT, RIGHT, ACTION, createButtons } from "../platform/web/buttons.mjs"

function setup() {
  const sent = []
  const buttons = createButtons({
    keys: { Space: ACTION, KeyZ: ACTION, ArrowLeft: LEFT },
    change: (mask) => sent.push(mask),
  })
  const key = (code, repeat = false) => ({ code, repeat, preventDefault() {} })
  return { sent, buttons, key }
}

test("a held key is sent once and released once", () => {
  const { sent, buttons, key } = setup()
  assert(buttons.keydown(key("Space")))
  assert(buttons.keydown(key("Space", true)), "a repeat still belongs to the game")
  assert(!buttons.keydown(key("KeyQ")))
  buttons.keyup(key("KeyQ"))
  buttons.keyup(key("Space"))
  buttons.keyup(key("Space"))
  assert.deepEqual(sent, [ACTION, 0])
})

test("two buttons can be held together", () => {
  const { sent, buttons, key } = setup()
  buttons.keydown(key("ArrowLeft"))
  buttons.down("pointer1", ACTION)
  buttons.keyup(key("ArrowLeft"))
  buttons.up("pointer1")
  assert.deepEqual(sent, [LEFT, LEFT | ACTION, ACTION, 0])
})

test("a second source on the same button is a new press, and either one keeps it down", () => {
  const { sent, buttons, key } = setup()
  buttons.keydown(key("Space"))
  buttons.keydown(key("KeyZ"))
  buttons.keyup(key("Space"))
  assert.equal(buttons.mask, ACTION)
  buttons.keyup(key("KeyZ"))
  assert.deepEqual(sent, [ACTION, 0, ACTION, 0])
})

test("clearing forgets fingers that are still down", () => {
  const { sent, buttons } = setup()
  buttons.down("pointer1", RIGHT)
  buttons.clear()
  buttons.up("pointer1")
  buttons.down("pointer2", RIGHT)
  buttons.clear(true)
  assert.equal(buttons.mask, 0)
  assert.deepEqual(sent, [RIGHT, 0, RIGHT])
})
