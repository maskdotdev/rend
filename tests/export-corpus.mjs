// Checks that the export corpus passes on real modules and notices broken ones.
// Usage: SUNSKIP_WASM=<path> WISPWAKE_WASM=<path> node --test tests/export-corpus.mjs
import { strict as assert } from "node:assert"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { createGameSync } from "../platform/web/game.mjs"
import { playCorpus } from "../tools/export/corpus.mjs"

const HEADER = 40
const [CANCEL, NEW_GAME] = [3, 4]
const EXPECTED = {
  sunskip: { score: 2, best: 2, marks: { cleared: [158, 1], retried: [268, 0], improved: [254, 2] } },
  wispwake: { score: 500, best: 5, marks: { won: [60, 500], missed: [60, 500] } },
}
// A rule broken the same way in both entries. Each edits the output, given the input.
const BROKEN_RULES = {
  sunskip: [
    ["a restart forgets the best score", /best is 0, expected 1/, (input, output) => {
      if (input[2] === NEW_GAME) output[3] = 0
    }],
    ["a crab is worth two", /score is 2, expected 1/, (input, output) => {
      if (output[2] === 1 && input[10] === 0) output[2] = output[3] = 2
    }],
  ],
  wispwake: [
    ["time passes behind help", /tick is 20, expected 12/, (input, output) => {
      if (input[14] === 1) output[1] += input[1]
    }],
    ["a miss forgets the best streak", /best is 0, expected 5/, (input, output) => {
      if (output[3] === 0) output[14] = 0
    }],
  ],
}
const STUCK_PRESS = ["a cancelled press stays held", /\(cancel at .+\): held is 1, expected 0/, (input, output) => {
  if (input[2] === CANCEL) output.set(input.subarray(12, 14), 4) // held and pointer
}]

// Small repeatable random numbers, below `limit`.
let seed = 6
const pick = (limit) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return Math.floor((seed / 2 ** 32) * limit)
}

test("unknown games, run counts and modules are refused", () => {
  assert.throws(() => playCorpus("toString", new Uint8Array()), /No corpus for 'toString'. Expected sunskip or wispwake/)
  for (const runs of [0, 1.5, "2", NaN]) {
    assert.throws(() => playCorpus("sunskip", new Uint8Array(), { runs }), /runs must be a positive integer/)
  }
  assert.throws(() => playCorpus("sunskip", new Uint8Array(8)), /^Error: sunskip corpus, launch: /)
})

for (const [name, { score, best, marks }] of Object.entries(EXPECTED)) {
  const variable = `${name.toUpperCase()}_WASM`
  const path = process.env[variable]
  const check = (title, body) => test(`${name}: ${title}`, { skip: !path && `set ${variable}` }, (t) => {
    const bytes = readFileSync(path)
    // Every instance shares this prototype, so a test can break the entries of a real module.
    const entries = Object.getPrototypeOf(createGameSync(bytes))
    const alter = (entry, change) => {
      const real = entries[entry]
      let calls = 0
      t.mock.method(entries, entry, function (input) {
        const output = real.call(this, input)
        change(output, ++calls, input)
        return output
      })
    }
    body(bytes, alter, t)
  })

  check("the play succeeds and repeats exactly", (bytes) => {
    const result = playCorpus(name, bytes)
    assert.deepEqual([result.score, result.best, result.relaunches, result.refusals], [score, best, 1, 3])
    assert.deepEqual(
      Object.fromEntries(Object.entries(result.marks).map(([key, mark]) => [key, [mark.tick, mark.score]])), marks)
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
    assert.deepEqual(playCorpus(name, bytes, { runs: 4 }), { ...result, runs: 4 })
  })

  check("only the first run draws", (bytes, alter) => {
    const calls = { frame: 0, step: 0 }
    for (const entry of ["frame", "step"]) alter(entry, () => { calls[entry]++ })
    const { actions } = playCorpus(name, bytes, { runs: 3 })
    assert.deepEqual(calls, { frame: actions, step: actions * 3 })
  })

  check("one wrong bit from rend_step is noticed in any word and any run", (bytes, alter, t) => {
    const { actions } = playCorpus(name, bytes)
    for (let i = 0; i < 200; i++) {
      const [word, bit, call] = [i % HEADER, pick(32), 1 + pick(actions * 2)]
      alter("step", (output, at) => { if (at === call) output[word] = (output[word] ^ (1 << bit)) >>> 0 })
      const place = call > actions ? `run 2, action ${call - actions}:` : `action ${call} \\(.*\\):`
      assert.throws(() => playCorpus(name, bytes, { runs: 2 }),
        new RegExp(`${name} corpus, ${place} rend_step returned \\d+ in word ${word},`), `word ${word}, call ${call}`)
      t.mock.restoreAll()
    }
  })

  check("one changed draw changes the hash and nothing else", (bytes, alter) => {
    const { hash, ...rest } = playCorpus(name, bytes)
    alter("frame", (output, at) => { if (at === 2) output[HEADER + 9] ^= 1 })
    const { hash: changed, ...others } = playCorpus(name, bytes)
    assert.notEqual(changed, hash)
    assert.deepEqual(others, rest)
  })

  for (const [title, message, breakRule] of [...BROKEN_RULES[name], STUCK_PRESS]) {
    check(`fails when ${title}`, (bytes, alter) => {
      for (const entry of ["frame", "step"]) alter(entry, (output, _, input) => breakRule(input, output))
      assert.throws(() => playCorpus(name, bytes), message)
    })
  }
}
