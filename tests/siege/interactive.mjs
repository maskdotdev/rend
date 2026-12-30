// An external agent speaking only the documented protocol. Time the round trip, including both
// JSON codecs and the pipes. No sleep, private state or synthetic replies.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { roster } from "../../tools/siege/rosters.mjs"

function percentiles(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = p => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(4))
  return { n: sorted.length, p50_ms: at(.50), p95_ms: at(.95), p99_ms: at(.99) }
}

export async function interactive(saveTo, legion = false) {
  const began = performance.now()
  const { folder, guards, count } = roster(legion)
  const child = spawn("./rend", ["siege", "session", ...(legion ? ["--" + folder] : [])], { stdio: ["pipe", "pipe", "inherit"] })
  const finished = once(child, "exit")
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function ask(op, args = {}, samples) {
    const start = performance.now()
    child.stdin.write(JSON.stringify({ op, ...args }) + "\n")
    const { value, done } = await replies.next()
    assert.ok(!done, "session ended before answering " + op)
    const result = JSON.parse(value)
    samples?.push(performance.now() - start)
    assert.ok(result.ok, result.message)
    assert.equal(result.op, op)
    return result
  }

  try {
    const opening = await ask("observe")
    const first = performance.now() - began
    assert.deepEqual(opening.living, { guards, beasts: count - guards })
    if (legion) {
      const { fighters } = await ask("observe", { fighters: true })
      assert.equal(fighters.length, count)
      const positions = new Set()
      for (let i = 0; i < fighters.length; i++) {
        const [id, team, role, x, y, hp] = fighters[i]
        assert.equal(i, id)
        assert.equal(team, i < guards ? "guard" : "beast")
        assert.ok(role && hp > 0 && x >= 180 && x <= 1510 && y >= 144 && y <= 714)
        positions.add(y * 1536 + x)
      }
      assert.equal(positions.size, count)
    }
    const base = await ask("advance", { ticks: 600 })
    const mark = { name: "line" }
    await ask("mark", mark)
    const [x, y] = base.crowds.beasts.reduce((a, b) => a[2] > b[2] ? a : b)
    // Try one identical branch with both reply shapes on every roster.
    const fire = { action: "fire", x, y }
    const full = [await ask("restore", mark), await ask("cast", fire), await ask("advance", { ticks: 1 })]
    const scores = [await ask("restore", { ...mark, survey: false }), await ask("cast", { ...fire, survey: false }),
      await ask("advance", { ticks: 1, survey: false })]
    assert.deepEqual(scores, full.map(({ living, crowds, ...rest }) => rest))
    const { op, advanced, ...expected } = full[2]
    assert.deepEqual(await ask("observe"), { op: "observe", ...expected })

    const restore = [], cast = [], advance = [], observe = []
    // Try different fire placements from the same decision, with five warmups.
    for (let i = -5; i < 200; ++i) {
      const at = await ask("restore", mark, i < 0 ? null : restore)
      assert.equal(at.tick, 600)
      assert.equal(at.casts, 0)
      await ask("cast", { action: "fire", x: x + i % 20 - 10, y: y + Math.trunc(i / 20) }, i < 0 ? null : cast)
      const after = await ask("advance", { ticks: 1 }, i < 0 ? null : advance)
      assert.equal(after.tick, 601)
      assert.equal(after.casts, 1)
      assert.equal((await ask("observe", {}, i < 0 ? null : observe)).kills, after.kills)
    }
    const saved = await ask("save", { path: saveTo })
    child.stdin.end()
    const [code] = await finished
    assert.equal(code, 0)
    return {
      first_reply_ms: Number(first.toFixed(2)), restore: percentiles(restore), cast: percentiles(cast),
      advance_one: percentiles(advance), observe: percentiles(observe), digest: saved.digest,
    }
  } finally {
    if (child.exitCode === null) child.kill()
  }
}
