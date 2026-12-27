// Local commands for a disposable ./rend dev GAME session. The operator writes to
// a private directory. Players can only receive bounded game inputs and reply with
// their own recordings and pictures. A page never gets a pathname on the host.
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { findGame } from "../export/project.mjs"
import { change, number } from "./input.mjs"
import { verifyTape } from "./agent.mjs"
import { fromModule } from "./machine.mjs"
import { encodePng } from "../lib/png.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const base = join(root, ".rend/pixels")
const usage = `Usage: ./rend live GAME COMMAND [options]

Control the players opened by ./rend dev GAME. Use --paused at startup for tick zero.
  status, inspect    report seed, input count, hash, pause and window suspension
  pause, resume      stop or start the simulation clock
  step [N]           apply --keys and --point for 1 to 600 ticks while paused
  checkpoint         keep the current input sequence for a local branch
  branch, return     replay the checkpoint or restore the untouched original
  worlds             show the current position and the two restore points
  reset              restart with the preview seed and clear local branches
  record --save FILE save a recording verified from its starting seed
  capture            save a paused picture of each player
  verify             capture and check each player's recording by replaying it
  --target NAME      web, macos or both (default: the preview's targets)
  --keys KEYS        a mask, none, or bindings such as KeyA+Space
  --point X,Y        a point in game pixels
  --out FOLDER       directory for pictures (default: .rend/qa/runs)
  --pid PID          select one of several previews of this game
  --json             print one JSON result (the default)

For a shared world use ./rend live GAME --server COMMAND, or --duo for two seats.
A local branch has no server effects.`
const operations = ["status", "inspect", "pause", "resume", "step", "checkpoint", "branch", "return", "worlds",
  "reset", "record", "capture", "verify"]
const put = (file, value) => {
  writeFileSync(file + ".tmp", JSON.stringify(value), { flag: "wx" })
  renameSync(file + ".tmp", file)
}
const read = path => JSON.parse(readFileSync(path, "utf8"))
const need = (ok, why) => { if (!ok) throw Error(why) }
const limit = 90_000

// The Mac exchanges files with its preview service. The browser picks up its
// next command alongside the revision. Late answers cannot complete another step.
export function controls({ name, home, web, current, nativeOpen, idle }) {
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, `.live-${name}.${process.pid}.`))
  const players = [...(home ? ["macos"] : []), ...(web ? ["web"] : [])]
  const state = new Map(players.map(player => [player, {}]))
  let request, response, active, busy = false, closed = false
  const tabs = new Map()
  const pinned = () => busy || [...state.values()].some(slot => slot.original)
  async function send(player, op, data = {}) {
    const message = { id: randomUUID(), revision: current().revision, op, ...data }
    const mac = player === "macos", start = Date.now()
    if (mac) {
      need(nativeOpen(), "The Mac preview was closed. Choose --target web.")
      rmSync(join(home, "answer"), { force: true })
      put(join(home, "command"), message)
    } else {
      request = message
      response = active = undefined
    }
    try {
      while (Date.now() - start < limit && !closed) {
        if (mac) {
          if (existsSync(join(home, "answer"))) {
            const result = read(join(home, "answer"))
            rmSync(join(home, "answer"), { force: true })
            if (result.id === message.id) return answer(result)
          }
        } else if (response) return answer(response)
        if (Date.now() - start > 6000 && !mac && !active) break
        await sleep(25)
      }
      throw Error(`${player} did not confirm ${op}. Keep the preview visible and inspect it before retrying.`)
    } finally {
      if (mac) rmSync(join(home, "command"), { force: true })
      else request = response = active = undefined
    }
    function answer(result) {
      need(!result.error, player + ": " + result.error)
      need(typeof result.paused === "boolean" && [result.seed, result.inputs, result.hash].every(n => Number.isInteger(n) &&
        n >= 0 && n <= 0xffffffff), player + " returned an invalid receipt")
      need(typeof result.revision === "string" && /^[0-9a-f]{12}$/.test(result.revision), "Missing player revision")
      return result
    }
  }

  // Keep input histories instead of reading arbitrary offsets in game memory.
  // A restore always starts from the seed, replays all inputs and checks the
  // final hash in the actual player. A hot edit cannot mix two sets of rules.
  async function execute({ command, target, count, keys, point }) {
    need(operations.includes(command), "Unknown live command")
    const selected = !target || target === "both" ? players : [target]
    need(selected.every(p => players.includes(p)) && (target !== "both" || players.length === 2),
      "Choose an open player: " + players.join(", "))
    const { project, revision, wasm } = current()
    const step = command === "step" && { count: number(count ?? "1", "ticks", 1, 600),
      input: change(project, [0, 0, 0], { keys, point }) }
    const clients = {}
    // Check every destination before changing a player.
    if (["branch", "return", "checkpoint"].includes(command)) {
      for (const player of selected) {
        const { checkpoint, original } = state.get(player)
        if (command === "return") need(original?.revision === revision, `${player} has no original for this revision`)
        else need(!original, `Return from the current ${player} branch first`)
        if (command === "branch") need(checkpoint?.revision === revision, `${player} needs a checkpoint from this revision`)
      }
    }
    const op = ["status", "worlds", "inspect"].includes(command) ? "status"
      : ["checkpoint", "branch", "record"].includes(command) ? "record"
      : command === "return" ? "pause" : command
    // Wait for all outstanding requests, even on refusal. No delayed reply
    // can complete another command. This is a readiness check, not a distributed
    // transaction. A window can still close between the check and the step.
    async function all(action, payload) {
      const replies = await Promise.allSettled(selected.map(player => send(player, action, payload?.(player))))
      const error = replies.find(reply => reply.status === "rejected")
      if (error) throw error.reason
      need(current().revision === revision, "The game changed during this command. Reset before continuing.")
      return new Map(selected.map((player, i) => [player, replies[i].value]))
    }
    if (op !== "status" && selected.length > 1) {
      for (const [player, status] of await all("status")) {
        need(status.revision === revision, player + " is still on an earlier revision. Wait for a reload or undo the edit.")
        if (step) {
          need(status.paused, player + ": Pause before stepping.")
          need(!status.practice, player + ": Leave practice before stepping a recording.")
        }
      }
    }
    let results = await all(op, () => step || {})
    if (op === "record" || op === "verify") {
      const world = await fromModule(project, wasm)
      for (const [player, result] of results) {
        const { seed, inputs, hash, tape } = result
        if (inputs === 0) {
          world.reset(seed, 0, undefined, result.first && Uint32Array.from(result.first))
          need(world.codec.worldHash(world.s) === hash, "The starting state has changed")
        } else {
          const run = world.codec.openTape(Buffer.from(tape, "base64"))
          need(run.length === inputs && run.seed === seed && verifyTape(world, run) === hash,
            player + " recording does not match its world")
        }
        result.verified = true
      }
    }
    if (command === "checkpoint") {
      for (const [player, result] of results) state.get(player).checkpoint = result
    }
    if (command === "branch" || command === "return") {
      const restore = player => state.get(player)[command === "branch" ? "checkpoint" : "original"]
      for (const [player, result] of results) need(restore(player).seed === result.seed, "The preview has a different seed")
      // Keep every original until *all* clients confirm return. Even when a
      // player disappears during restore, the other can still recover its run.
      if (command === "branch") for (const [player, result] of results) state.get(player).original = result
      results = await all("restore", player => ({ tape: restore(player).tape ?? "", first: restore(player).first, hash: restore(player).hash }))
      for (const [player, result] of results) {
        const saved = restore(player)
        need(result.hash === saved.hash && result.inputs === saved.inputs && result.seed === saved.seed,
          player + " could not confirm the restored state")
      }
      if (command === "return") for (const player of selected) delete state.get(player).original
    }
    for (const [player, result] of results) {
      const slot = state.get(player)
      if (command === "reset") { delete slot.checkpoint; delete slot.original }
      const position = saved => saved && { inputs: saved.inputs, hash: saved.hash, revision: saved.revision }
      const { id, image, tape, ...info } = result
      clients[player] = { ...info, branch: !!slot.original, checkpoint: position(slot.checkpoint), original: position(slot.original),
        ...(command === "record" && { tape }), ...(["capture", "verify"].includes(command) && { image }) }
    }
    return { game: name, command, revision, ...(project.recordedReplies && { replies: "recorded" }), clients }
  }

  // One writer at a time, including when two tools submit commands concurrently.
  const poll = setInterval(async () => {
    if (busy || closed) return
    const file = readdirSync(dir).find(name => /^[a-f0-9-]{36}\.ask$/.test(name))
    if (!file) return
    busy = true
    const path = join(dir, file)
    let result
    try {
      result = await execute(read(path))
    } catch (error) { result = { error: error.message } }
    try {
      if (!closed && existsSync(path)) {
        put(path + ".reply", result)
        rmSync(path, { force: true })
      }
    } finally {
      busy = false
      if (!pinned() && !closed) idle()
    }
  }, 60)
  return {
    pinned,
    command(tab) {
      if (!tab || !/^[a-f0-9-]{36}$/.test(tab)) return
      const now = Date.now()
      for (const [name, time] of tabs) if (now - time > 3000) tabs.delete(name)
      if (tabs.size < 32 || tabs.has(tab)) tabs.set(tab, now)
      if (!request || response || active) return
      if (tabs.size !== 1) {
        response = { error: "Several previews are open. Keep one tab, then wait three seconds." }
        return
      }
      active = tab
      return request
    },
    accept(tab, reply) {
      if (!active || tab !== active || reply.id !== request?.id || response) return false
      response = reply
      return true
    },
    close() {
      closed = true
      clearInterval(poll)
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function directory(name, pid, game) {
  const prefix = ".live-" + name + "."
  const matches = (existsSync(base) ? readdirSync(base) : []).filter(file => {
    if (!file.startsWith(prefix)) return false
    const value = file.slice(prefix.length).split(".")[0]
    if (!/^\d+$/.test(value) || (pid && pid !== value)) return false
    try { process.kill(Number(value), 0); return true } catch { return false }
  })
  need(matches.length, `No active preview for ${name}. Start ./rend dev ${game} --paused first.`)
  need(matches.length === 1, "Choose --pid from " + matches.map(file => file.slice(prefix.length).split(".")[0]).join(", "))
  return join(base, matches[0])
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes("--server") || args.includes("--duo")) {
    return (await import("./server.mjs")).dispatch("control", args)
  }
  const { values, positionals: [game, command, count, extra] } = parseArgs({ allowPositionals: true, options: {
    target: { type: "string" }, pid: { type: "string" }, keys: { type: "string" }, point: { type: "string" },
    save: { type: "string" }, out: { type: "string" }, help: { type: "boolean", short: "h" }, json: { type: "boolean" },
  } })
  if (values.help) return console.log(usage)
  need(game && operations.includes(command) && extra === undefined, usage)
  const { name } = findGame(game)
  const { pid, target, keys, point, save, out } = values
  need(command === "step" || [count, keys, point].every(v => v === undefined), "Inputs go with step")
  need(!out || ["verify", "capture"].includes(command), "Use --out with verify or capture")
  need(command === "record" ? !!save : save === undefined, "Use record --save FILE")
  if (save) need(!existsSync(save), "Choose an unused recording path")
  const path = join(directory(name, pid, game), randomUUID() + ".ask")
  const start = Date.now()
  put(path, { command, target, count, keys, point })
  try {
    while (!existsSync(path + ".reply")) {
      need(existsSync(path) || existsSync(path + ".reply"), "The preview closed")
      need(Date.now() - start < 4 * limit + 5000, "No preview response. Inspect before retrying.")
      await sleep(30)
    }
    const result = read(path + ".reply")
    if (result.error) throw Error(result.error)
    const reports = Object.values(result.clients)
    if (save) {
      need(reports[0].tape, "Play at least one input before saving a recording")
      need(reports.every(client => client.tape === reports[0].tape), "The recordings differ. Choose one --target.")
      writeFileSync(save, Buffer.from(reports[0].tape, "base64"), { flag: "wx" })
      result.saved = resolve(save)
    }
    const folder = resolve(out ?? join(root, ".rend/qa/runs"))
    for (const [target, client] of Object.entries(result.clients)) {
      delete client.tape
      if (!["capture", "verify"].includes(command)) continue
      const { width, height } = client, data = Buffer.from(client.image, "base64")
      need(data.length === width * height * 4, "Missing or incomplete picture")
      if (target === "macos") {
        for (let i = 0; i < data.length; i += 4) [data[i], data[i + 2]] = [data[i + 2], data[i]]
      }
      mkdirSync(folder, { recursive: true })
      client.image = join(folder, `${name}-${target}-${randomUUID()}.png`)
      writeFileSync(client.image, encodePng({ width, height, data }), { flag: "wx" })
    }
    console.log(JSON.stringify(result))
  } finally {
    rmSync(path, { force: true })
    rmSync(path + ".reply", { force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(error => { console.error("live: " + error.message); process.exitCode = 1 })
}
