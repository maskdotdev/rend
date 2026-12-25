import { availableParallelism } from "node:os"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync,
  statSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { native, out, trials, web } from "./build.mjs"
import { explore } from "./explore.mjs"
import { rescue } from "./rescue.mjs"
import { machine, openTape, play, policies } from "./world.mjs"

const onMac = process.platform === "darwin"
const usage = `Fractara · Riftfall
  ./rend riftfall [native|web] [--seed N]          Start a game
  ./rend riftfall demo [--target web|native|both]  Watch the duelist and take over
  ./rend riftfall demo --save GAME.html            Export a playable offline demo
  ./rend riftfall build [--target both] [--out DIR]
  ./rend riftfall playtest [--seed N] [--policy scout] [--trials N] [--jobs N] [--ticks N] [--save FILE]
  ./rend riftfall replay FILE [--rematch] [--target headless|native|web|both] [--save GAME.html]
  ./rend riftfall rescue FILE [--ticks 300]        Find escapes in the final eight ticks
  ./rend riftfall explore FILE [--draft 1] [--policy scout] [--save BEST.rfr]
  ./rend riftfall fork FILE --draft 1 --card 2 [--policy kite] [--save BRANCH.rfr]

Use WASD or arrows, hold Z to swing, X to dash and C for Lantern Nova.
Enter confirms, 1–3 pick cards, Escape pauses. M toggles sound, F toggles
fullscreen and V saves a replay. A seeded launch leaves your profile alone.
Policies include idle, scout, rush, kite, duelist (counters), breach (1,000 enemies) and eclipse
(a disposable profile with the shadow challenge unlocked). A single playtest
can save an input tape. Replay verifies every tape before opening a window.
Use --rematch on a loss to open Last Light. 1 replays, 2 rewinds and 3 tries the last dodge.
Explore plays every card path from a draft, up to 81 futures for a single run.`

const flags = Object.fromEntries(["seed", "target", "out", "trials", "jobs", "policy", "ticks", "save",
  "draft", "card"].map(name => [name, { type: "string" }]))
const report = data => console.log(JSON.stringify(data))
function number(value, name, min = 1, max = 0xffffffff) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw Error("--" + name + " must be a whole number from " + min + " to " + max)
  }
  return Number(value)
}

function write(file, bytes) {
  writeFileSync(file, bytes, { flag: "wx" })
  return resolve(file)
}

function bytes(path) {
  const item = statSync(path)
  return item.isDirectory() ? readdirSync(path).reduce((n, name) => n + bytes(join(path, name)), 0) : item.size
}

async function build(target, destination) {
  const files = {}
  if (target !== "web") files.native = await native()
  if (target !== "native") files.web = await web()
  const result = {}
  if (destination) {
    if (existsSync(destination)) throw Error("Choose a new output directory to protect existing files.")
    mkdirSync(destination, { recursive: true })
  }
  for (const [kind, file] of Object.entries(files)) {
    const path = destination ? resolve(destination, basename(file)) : file
    if (destination) cpSync(file, path, { recursive: true, errorOnExist: true, force: false })
    result[kind] = { path, bytes: bytes(path) }
  }
  report(result)
}

async function start(target, { seed, demo, replay } = {}) {
  const app = target !== "web" && await native()
  if (target !== "native") {
    let file = await web({ demo, tape: replay?.bytes, rematch: replay?.rematch })
    if (!demo && !replay && seed === undefined) {
      // Keep localStorage on a stable file URL as the source changes.
      const stable = join(out, "Riftfall.html")
      const staged = stable + "." + process.pid
      writeFileSync(staged, readFileSync(file), { flag: "wx" })
      renameSync(staged, stable)
      file = stable
    }
    const url = pathToFileURL(file)
    if (seed !== undefined) url.searchParams.set("seed", String(seed))
    execFileSync(onMac ? "open" : "xdg-open", [url.href])
    console.log(url.href)
  }
  if (app) {
    const args = [...(demo ? ["--demo"] : []), ...(seed !== undefined ? ["--seed", String(seed)] : []),
      ...(replay ? [replay.rematch ? "--rematch" : "--replay", resolve(replay.file)] : [])]
    execFileSync("open", ["-n", app, "--args", ...args])
    console.log(app)
  }
}

async function batch({ seed, count, jobs, policy, ticks, save }) {
  const exe = await trials()
  const result = execFileSync(exe, [seed, count, jobs, policy, ticks].map(String), {
    encoding: "utf8", maxBuffer: 16 << 20,
  }).trimEnd().split("\n")
  const [tag, threads, frames, wall, cpu] = result.pop().split(" ")
  if (tag !== "time" || result.length !== count) throw Error("Incomplete batch.")
  let wins = 0, losses = 0, kills = 0, peakEnemies = 0, perfectDodges = 0
  let firstWin, firstLoss, hash, longest = 0
  for (const line of result) {
    const [id, mode, , inputs, , , slain, , peak, , parries, digest] = line.split(" ").map(Number)
    perfectDodges += parries
    if (mode === 5) { wins++; firstWin ??= id }
    if (mode === 4) { losses++; firstLoss ??= id }
    peakEnemies = Math.max(peakEnemies, peak)
    kills += slain
    longest = Math.max(longest, inputs)
    hash = digest
  }
  const answer = { seed, policy: policies[policy], runs: count, jobs: Number(threads), wins, losses,
    unfinished: count - wins - losses, firstWin, firstLoss, kills, peakEnemies, perfectDodges, longest,
    inputs: Number(frames), wallMs: wall / 1e6, cpuMs: cpu / 1e6, inputsPerSecond: Math.round(frames * 1e9 / wall) }
  if (count === 1) {
    answer.hash = hash
    if (save) {
      const run = play(await machine(), { seed, policy, limit: ticks })
      if (run.hash !== hash || run.inputs !== longest) throw Error("Native and Wasm simulation disagree. No replay written.")
      answer.saved = write(save, run.bytes)
      answer.drafts = run.drafts
    }
  }
  report(answer)
}

async function main() {
  const { positionals: args, values: o } = parseArgs({
    allowPositionals: true, options: { ...flags, rematch: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  })
  if (o.help || args[0] === "help") return console.log(usage)
  const command = args[0] ?? (onMac ? "native" : "web")
  const allowed = { native: ["seed"], web: ["seed"], build: ["target", "out"], demo: ["target", "seed", "save"],
    playtest: ["seed", "trials", "jobs", "ticks", "policy", "save"], replay: ["target", "save", "rematch"],
    rescue: ["ticks"], explore: ["draft", "save", "ticks", "policy"], fork: ["draft", "card", "save", "ticks", "policy"] }
  if (!Object.hasOwn(allowed, command)) throw Error("Unknown command. Try ./rend riftfall --help")
  for (const name of Object.keys(o)) if (!allowed[command].includes(name)) throw Error("Unexpected --" + name)
  const needsFile = ["replay", "fork", "explore", "rescue"].includes(command)
  if (args.length !== (needsFile ? 2 : 1) && args.length !== 0) throw Error("Check the arguments with ./rend riftfall --help")
  const target = o.target ?? (command === "replay" && !o.rematch ? "headless" : command === "build" && onMac ? "both" : onMac ? "native" : "web")
  if (!["web", "native", "both"].includes(target) && !(command === "replay" && target === "headless")) throw Error("Invalid --target")
  const seed = o.seed === undefined ? undefined : number(o.seed, "seed", 0)
  if (command === "build") return build(target, o.out)
  if (command === "native" || command === "web") return start(command, { seed })
  if (command === "demo") {
    if (o.save) {
      if (o.seed || o.target) throw Error("Use --save alone for an offline demo.")
      return report({ saved: write(o.save, readFileSync(await web({ demo: true }))) })
    }
    return start(target, { demo: true, seed })
  }
  const policy = policies.indexOf(o.policy ?? "scout")
  if (policy < 0) throw Error("Unknown policy. Choose " + policies.join(", "))
  const ticks = command === "rescue" ? number(o.ticks ?? "300", "ticks", 8, 3600)
    : number(o.ticks ?? "14400", "ticks", 1, 36000)
  if (command === "playtest") {
    const count = number(o.trials ?? "1", "trials", 1, 100000)
    const jobs = number(o.jobs ?? String(Math.min(count, 8, availableParallelism())), "jobs", 1, Math.min(64, count))
    if (o.save && count !== 1) throw Error("Save a single run by seed.")
    if ((seed ?? 1) + count - 1 > 0xffffffff) throw Error("Seed range overflows u32.")
    return batch({ seed: seed ?? 1, count, jobs, policy, ticks, save: o.save })
  }
  const file = args[1]
  if (statSync(file).size > 24 + 216000 * 8) throw Error("Replay file is too long.")
  const data = readFileSync(file), replay = openTape(data), world = await machine(false, command === "rescue")
  if (command === "rescue") {
    const start = performance.now()
    const result = rescue(world, replay, ticks)
    return report({ ...result, searchMs: Math.round((performance.now() - start) * 1000) / 1000 })
  }
  const { bytes: original, ...verified } = play(world, { replay })
  if (command === "explore") {
    const fork = number(o.draft ?? "1", "draft", 1, 4)
    const begin = performance.now()
    const { bytes, ...result } = explore(world, replay, { fork, policy, limit: ticks })
    const searchMs = Math.round((performance.now() - begin) * 1000) / 1000
    const best = play(world, { replay: openTape(bytes) })
    if (best.hash !== result.best.hash || result.origin.hash !== verified.drafts[fork - 1]?.hash ||
      best.drafts[fork - 1]?.hash !== result.origin.hash) throw Error("Could not reproduce best path.")
    return report({ ...result, parent: verified.hash, searchMs, saved: o.save && write(o.save, bytes) })
  }
  if (command === "fork") {
    const fork = number(o.draft, "draft", 1, 4), card = number(o.card, "card", 1, 3)
    const { bytes: branch, ...summary } = play(world, { replay, fork, card, policy, limit: ticks })
    const prefix = verified.drafts[fork - 1]
    if (!prefix || prefix.hash !== summary.drafts[fork - 1]?.hash) throw Error("The prefix changed.")
    return report({ ...summary, parent: verified.hash, prefix, card, saved: o.save && write(o.save, branch) })
  }
  if (o.rematch && verified.mode !== "loss") throw Error("Last Light requires a replay that ends in defeat.")
  if (o.rematch && o.target === "headless") throw Error("Choose web or native for interactive practice.")
  if (o.save && o.target) throw Error("Use --save alone to export a playable HTML replay.")
  if (o.save) verified.saved = write(o.save, readFileSync(await web({ tape: original, rematch: o.rematch })))
  report({ ...verified, verified: true })
  if (target !== "headless" && !o.save) await start(target, { replay: { file, bytes: original, rematch: o.rematch } })
}

main().catch(error => { console.error("riftfall: " + error.message); process.exitCode = 1 })
