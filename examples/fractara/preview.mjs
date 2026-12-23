// Run the optional game driver out of process. The clients know only the
// handles and absolute values their Blood game records in a checkpoint.
import { sharedResets } from "./resets.mjs"
import { spawn } from "node:child_process"
import { access } from "node:fs/promises"
import { join, resolve } from "node:path"
import { homedir } from "node:os"
import { createInterface } from "node:readline"
import { IDLE } from "../../tools/preview/actions.mjs"
import { History } from "../../tools/preview/history.mjs"

async function requireFile(path, advice) {
  try { await access(path) } catch { throw Error(advice + " Missing " + path) }
}

export async function prepare({ root, enqueue, load, duo = false }) {
  const game = join(root, "examples/fractara")
  const work = join(root, ".rend/fractara")
  const source = resolve(process.env.FRACTARA_ROOT || join(homedir(), "code/games/fractara"))
  const bin = resolve(process.env.FRACTARA_PLAYTEST_POSTGRES_BIN || join(root, ".rend/deps/pg16/bin"))
  await requireFile(join(source, "packages/client/tests/playtest/geodata.ts"), "Set FRACTARA_ROOT to a prepared local Fractara checkout.")
  await requireFile(join(bin, "initdb"), "Set FRACTARA_PLAYTEST_POSTGRES_BIN to the PostgreSQL 16 bin directory.")
  await requireFile(join(game, "node_modules/@napi-rs/canvas/package.json"), "Run npm ci --prefix examples/fractara.")
  const { pack } = await import("./art.mjs")
  const branches = duo && (await import("./branches.mjs")).branches
  await pack(source)
  const driver = spawn("bun", ["--no-env-file", join(game, "server/worker.ts"), source, bin, join(work, "cache"), ...(duo ? ["duo"] : [])], {
    cwd: root, stdio: ["pipe", "pipe", "inherit"],
    // The upstream fixture uses a whitelist too. Never pass live account or DB settings.
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "USER", "LANG", "GOPATH", "GOCACHE", "GOMODCACHE", "REND_FRACTARA_STOCK"]
      .filter(k => process.env[k]).map(k => [k, process.env[k]])),
  })
  // Resolves to an error message, or null after a clean exit. It never rejects,
  // because the fixture may end long before anyone waits for it.
  const stopped = new Promise(resolve => {
    driver.once("close", (code, signal) => {
      resolve(code === 0 ? null : `Fractara fixture stopped with ${signal || "status " + code}. Check the preview log.`)
    })
    // Without a process there is nothing to clean up, and "close" may not follow.
    driver.once("error", () => { if (driver.pid === undefined) resolve(null) })
  })
  const seats = new Map()
  const pending = new Map()
  let next = 0, closing = false, failure = null

  function post(request) {
    if (!closing && !failure) driver.stdin.write(JSON.stringify(request) + "\n")
  }

  const reset = duo && sharedResets(enqueue, post)

  function fact(seat, { tag, value, aux, expiresAtMs }) {
    const lane = seat.lane
    const x = ++seat.receipt * 256 + tag
    const call = { ...IDLE, op: 8, x, y: value, pointer: aux }
    if (tag === 10 && value > 0) seat.pickup = call
    if (tag === 1) seat.pickup = null
    enqueue(async () => {
      if (seat.client.closed || seat.lane !== lane) return
      // Either player can start a fresh hunt. The first complete snapshot
      // also recovers a partner who missed an earlier fact.
      if (tag === 1) {
        seat.stalled = false
        seat.error = null
      }
      if (seat.stalled) return
      if (tag === 8 && Number.isFinite(expiresAtMs)) {
        call.pointer = Math.max(0, Math.ceil((expiresAtMs - Date.now()) * 0.06))
      }
      await seat.client.request("call", call)
    }).catch(error => {
      if (!seat.client.closed && !closing && seat.lane === lane) {
        seat.error = error.message
        seat.stalled = true
        console.error(seat.client.name, "could not apply gateway update", error.message)
      }
    })
  }

  function fail(error) {
    if (failure || closing) return
    console.error("Fractara fixture:", error)
    failure = error
    for (const seat of seats.values()) fact(seat, { tag: 11, value: 1, aux: 0 })
    for (const finish of pending.values()) finish(null, failure || "Preview closed.")
  }

  driver.on("error", e => fail(e.message))
  driver.on("exit", code => fail("Fixture stopped with status " + code))
  driver.stdin.on("error", e => fail(e.message))
  createInterface({ input: driver.stdout }).on("line", line => {
    let reply
    try { reply = JSON.parse(line) } catch { return fail("Unexpected fixture output") }
    if (reply.fatal) return fail(reply.fatal)
    const seat = seats.get(reply.key)
    if (reply.id) pending.get(reply.id)?.(reply.result, reply.error)
    if (!seat) return
    if (reply.error) {
      seat.error = reply.error
      if (!reply.id) fact(seat, { tag: 11, value: 1, aux: 0 })
    }
    if (reply.notice) {
      if (reply.world) seat.world = reply.world
      fact(seat, reply.notice)
    }
  })

  function ask(message) {
    const world = message.op === "world"
    return new Promise((resolve, reject) => {
      if (failure || closing) {
        if (world) reject(Error(failure || "Preview closed."))
        else resolve(null)
        return
      }
      const id = ++next
      const finish = (result, error) => {
        clearTimeout(timer)
        pending.delete(id)
        if (world && error) reject(Error(error))
        else resolve(result)
      }
      const timer = setTimeout(() => finish(null, "Local fixture timed out."), world ? 180000 : 3000)
      pending.set(id, finish)
      post({ ...message, id })
    })
  }

  async function inspect(seat) {
    const { client } = seat
    const report = await ask({ op: "inspect", key: client.key })
    const s = client.latest.state
    const names = [null, report?.ids?.hero, report?.ids?.mob, report?.ids?.loot]
    return {
      ...report, name: client.name, status: s[11], phase: s[28], panel: s[6],
      selected: s[7] && s[7] === s[23] ? report?.ids.hero ?? null : names[s[7]] ?? null, pending: s[8], bag: s[2], ground: s[3],
      tick: s[1], hp: s[14], stun: s[16], bolas: s[19], tall: !!s[31],
      error: failure || seat.error || report?.error || null,
    }
  }

  return {
    ...(branches && branches({
      seats, load,
      request: (action, views) => ask({ op: "world", action, views }),
    })),

    attach(client) {
      const { key } = client
      const seat = { client, receipt: 0, serial: 0, error: null, history: new History(),
                     world: null, lane: 0, restoring: false, stalled: false }
      seats.set(key, seat)
      client.onClose = () => {
        seats.delete(key)
        post({ key, op: "close" })
      }
      // Called only after the host has accepted a new frame. A pending request
      // survives animation, a lost input receipt, or reloading the same game.
      client.onFrame = (frame, call, inputs) => {
        const { state } = frame
        if (state[0] !== 3 || seat.restoring) return
        seat.history.accept(frame, call, inputs)
        if (!seat.started) {
          seat.started = true
          // An EventSource reconnect may keep the previous page's checkpoint.
          // Continue its counters and never resend its last request to a new world.
          seat.receipt = state[22]
          seat.serial = state[21]
          if (failure) fact(seat, { tag: 11, value: 1, aux: 0 })
          else post({ key, op: "start", name: client.name, serial: seat.serial })
        }
        const pending = state[8], serial = state[21]
        if (!pending || serial <= seat.serial) return
        seat.serial = serial
        seat.error = null
        if (pending >= 4) seat.stalled = false
        if (failure) fact(seat, { tag: 11, value: 1, aux: 0 })
        else if (duo && pending === 5) reset(seat, serial)
        else post({ key, op: "act", pending, target: state[9], serial, world: seat.world })
      }
    },

    async save({ frames, manifest, dir, bag, fromReset }) {
      const { saveCase } = await import("../../tools/preview/case-file.mjs")
      return Promise.all(frames.map(async frame => {
        const seat = [...seats.values()].find(s => s.client.name === frame.name)
        if (!seat || !seat.client.latest) throw Error(frame.name + " closed before the case was saved.")
        const report = await inspect(seat)
        // The device may have acted while we read the database. Compare the
        // entire presentation again before associating a total with the PNG.
        const saved = seat.history.save(frame)
        const { tape } = saved
        if (fromReset) {
          // A fresh agent run owns one hunt. Leave the longer live history
          // intact for anyone investigating what led up to that reset.
          const serial = fromReset[frame.name]
          const start = tape.steps.findIndex(({ after, calls }) =>
            after.state[21] === serial && after.state[8] === 5 && calls.some(call => call[1] === 4))
          if (start < 0) throw Error(frame.name + " lost the start of this hunt. Run again with --fresh.")
          if (start) tape.initial = tape.steps[start - 1].after
          tape.steps = tape.steps.slice(start)
          if (report.requests) report.requests = report.requests.filter(r => r.serial >= serial)
          saved.boundary = "reset"
        }
        const { boundary } = saved
        if (report.stored && !frame.state[8] && frame.state[11] === 1) {
          tape.expect = { bag: report.stored.bag, ground: report.stored.ground }
        }
        if (bag !== undefined) tape.expect.bag = bag
        const file = await saveCase({ dir, manifest, image: frame.file, tape, report: { ...report, boundary } })
        return { name: frame.name, file, image: frame.file, boundary, steps: tape.steps.length,
                 bag: frame.state[2], ground: frame.state[3], expect: tape.expect }
      }))
    },

    async inspect(target, redeliver) {
      const selected = [...seats.values()].filter(({ client }) =>
        !client.closed && client.latest && (target === "all" || client.name.startsWith(target)))
      if (!selected.length) throw Error("No matching client. Check ./rend live status.")
      if (redeliver && selected.some(s => !s.pickup)) throw Error("Pick up the Rift Motes first.")
      // The preview doesn't stream idle frames. Ask for the current checkpoint
      // so that timers and the server inspection refer to the same observation.
      await Promise.all(selected.map(s => s.client.request("call", redeliver ? s.pickup : IDLE)))
      return { ok: true, encounters: await Promise.all(selected.map(inspect)) }
    },

    // The fixture removes its database after stdin ends. Wait for it to exit.
    async close() {
      if (!closing) {
        closing = true
        for (const finish of pending.values()) finish(null, failure || "Preview closed.")
        driver.stdin.end()
      }
      const error = await stopped
      if (error) throw Error(error)
    },
  }
}
