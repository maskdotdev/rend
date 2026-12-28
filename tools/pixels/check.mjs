// ./rend check GAME. Looks for the ways a game can be broken and says nothing about whether it is good.
//
// Whole batches run in the native worker, with the game's own policies and the simple players of press.mjs. A
// sample of those runs is played again in Wasm by probe.mjs, which also draws it. Recordings of a game that hears messages
// are played with those at other moments. Each finding blocks. Anything that could not be checked is listed as such, so a
// clear result only speaks for what it names.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join, relative } from "node:path"
import { Worker } from "node:worker_threads"
import { called } from "../export/project.mjs"
import { artwork, root, wasm } from "./build.mjs"
import { developer } from "./camera.mjs"
import { flashes } from "./flash.mjs"
import { pace, policyNumber, STRIDE } from "./press.mjs"
import { spread } from "./sheet.mjs"
import { playTrials, trials } from "./worker.mjs"
import { layouts, locate } from "./world.mjs"

const MANY = 200, FEW = 8 // runs of each player. A slow one plays only as many as fit
const PATIENCE = 700 // milliseconds for the runs after the first few
const LONG = 36000, HOLDING = 14400, WATCHED = 7200 // ticks
const PROFILING = 6000 // milliseconds of processor time for one player under all profiles, which decides how many seeds fit
const FRAMES = 1800 // drawn in a row, half a minute
const CALM = 16 // ticks between two random presses in a drawn run. Faster than a hand, any menu flickers
const RARE = 0.05 // how often play without thought may win
const PAIRS = [24, 64] // seeds that one player plays under every profile
const SHAKES = 24 // times that a recording is played with its messages moved

const titles = {
  end: "It can end",
  win: "It can be won and lost",
  idle: "Play without thought does not win",
  same: "It is the same everywhere",
  odds: "The odds are honest",
  flash: "It does not flash dangerously",
  trap: "It never stops working",
  order: "It takes its messages at any moment",
}
const meaning = "Passing means no check found it broken. It does not mean the game is good."

const percent = value => `${+(100 * value).toFixed(1)}%`
const plural = (n, one, many = one + "s") => `${n.toLocaleString("en")} ${n === 1 ? one : many}`
const list = seeds => seeds.slice(0, 5).join(", ") + (seeds.length > 5 ? ` and ${seeds.length - 5} more` : "")

/** The 95% range of a rate, after Wilson. */
export function range(wins, runs) {
  const z = 1.96, rate = wins / runs, scale = 1 + z * z / runs
  const middle = (rate + z * z / (2 * runs)) / scale, half = z * Math.sqrt(rate * (1 - rate) / runs + z * z / (4 * runs * runs)) / scale
  return [Math.max(0, middle - half), Math.min(1, middle + half)]
}

const minutes = ticks => plural(ticks / 3600, "minute")

const count = ({ rows }) => {
  const of = outcome => rows.filter(row => row.outcome === outcome).length
  return { runs: rows.length, wins: of("win"), losses: of("loss"), unfinished: of("unfinished") }
}

/** Threads that each keep one Wasm machine. A job goes to the one with the least left to play. */
function crew(project, visual, judged) {
  const lanes = Array.from({ length: Math.min(4, availableParallelism()) }, () => ({ left: 0, last: Promise.resolve() }))
  return {
    run(job) {
      const lane = lanes.reduce((a, b) => b.left < a.left ? b : a)
      lane.worker ??= new Worker(new URL("probe.mjs", import.meta.url), { workerData: { project, visual, judged } })
      lane.left += job.limit
      const result = lane.last.then(() => new Promise((done, failed) => {
        lane.worker.once("message", done).once("error", failed).postMessage(job)
      })).then(result => {
        lane.worker.removeAllListeners("error")
        lane.left -= job.limit
        if (result.broken) throw Error(result.broken)
        return result
      })
      lane.last = result.catch(() => {})
      return result
    },
    close: () => Promise.all(lanes.map(({ worker }) => worker?.terminate())),
  }
}

export async function check(project, { seed = 1, full = false, files = [], folder = join(".rend/check", project.name) } = {}) {
  const slow = full ? 10 : 1, span = full ? WATCHED : FRAMES
  const started = performance.now(), { name, policies, typed } = project, game = called(project)
  const checks = Object.fromEntries(Object.entries(titles).filter(([id]) => id !== "order" || project.messages?.queue).map(([id, title]) => [id, { id, title, status: "", tried: [], findings: [], notes: [], unchecked: [] }]))
  const { end, win, idle, same, odds, flash, trap, order } = checks
  let rules
  const finish = () => {
    for (const check of Object.values(checks)) check.status = check.findings.length ? "broken" : check.tried.length ? "clear" : "not checked"
    const all = Object.values(checks)
    return { format: 1, game: name, rules, seed, passed: all.every(({ findings }) => !findings.length), meaning, checks: all, ms: Math.round(performance.now() - started) }
  }
  const find = (check, problem, sure, ...commands) => check.findings.push({ problem, sure, commands })
  // Many runs can show one fault. The first explains it and the rest are counted.
  const seen = new Map()
  const once = (kind, ...finding) => {
    if (seen.has(kind)) seen.get(kind).more = (seen.get(kind).more ?? 0) + 1
    else { find(...finding); seen.set(kind, finding[0].findings.at(-1)) }
  }

  let field = word => `Word ${word}`
  try {
    const module = await wasm(project, true)
    if (typed) {
      const world = layouts(readFileSync(join(dirname(module), "game.h"), "utf8")).get(name + "_World")
      if (world) field = word => "World." + locate(world, 4 * word).field
    }
  } catch (error) {
    // The build itself refuses a typed world that depends on old memory. Any other error is not about the game's rules.
    if (!typed || !error.message.startsWith(project.home + ": ")) throw error
    find(same, error.message.slice(project.home.length + 2), "certain", `./rend playtest ${game}${policies.length ? ` --policy ${policies[0]}` : ""}`)
    for (const check of Object.values(checks)) if (check !== same) check.unchecked.push("The game does not build until its world is fixed.")
    return finish()
  }
  let visual = true, judged = true
  await artwork(project).catch(error => {
    visual = judged = false
    flash.unchecked.push(`Its art could not be made, so nothing was drawn. ${error.message.split("\n")[0]}`)
  })
  // A game still returns its packets when nothing here can turn them into pixels.
  if (visual && project.presentation) await developer(project, { xs: [0], ys: [0] }).catch(error => {
    judged = false
    flash.unchecked.push(`Its picture could not be drawn. ${error.message.split("\n")[0]}`)
  })

  mkdirSync(join(root, folder), { recursive: true })
  const keep = (what, bytes) => {
    const file = join(folder, `${what.replaceAll("+", "")}.${project.tape.extension}`)
    writeFileSync(join(root, file), bytes)
    return file
  }
  const replay = file => `./rend replay ${game} ${file}`
  const threads = crew(project, visual, judged), jobs = [], played = []
  const refused = new Set()
  let ticks = 0, frames = 0, compared = 0

  /** A command that shows this run. Players without a name of their own need a recording. */
  async function show(what, { policy, ticks, profile }, seed) {
    if (!policy.startsWith("+") && profile === undefined) return `./rend playtest ${game} --policy ${policy} --seed ${seed} --ticks ${ticks}`
    const { bytes } = await threads.run({ policy, seed, profile, limit: ticks })
    return replay(keep(`${what}-${policy}-${seed}`, bytes))
  }

  /** Plays consecutive seeds in the native worker. A trap or a refusal becomes a finding and gives null. */
  async function play(policy, { runs = MANY, ticks: limit = LONG, profile, patience = PATIENCE } = {}) {
    const settings = { policy, ticks: limit, profile, rows: true }, few = patience === Infinity ? runs : Math.min(FEW, runs), more = runs - few
    try {
      const first = await playTrials(project, { ...settings, seed, count: few }), rows = first.rows
      ticks += first.inputs
      rules = first.rules
      const fit = Math.min(more, Math.floor(slow * patience * few * 1e6 / Math.max(first.wallNs, 1)))
      if (fit) {
        const rest = await playTrials(project, { ...settings, seed: seed + few, count: fit })
        ticks += rest.inputs
        rows.push(...rest.rows)
      }
      const run = { ...settings, rows, cost: first.cpuNs / 1e6 / few }
      played.push(run)
      return run
    } catch (error) {
      if (error.seed === undefined) throw error
      const run = { policy, ticks: limit, profile }, shown = await threads.run({ ...run, seed: error.seed, limit })
      if (shown.refused && profile !== undefined) {
        refused.add(profile)
        return null
      }
      // The compiler's name for the function helps nobody. The file and line stay.
      const problem = error.message.replace(/^trials: /, "").replace(/ in \S+ at /, " at ")
      const native = [relative(root, await trials(project)), error.seed, 1, 1, policyNumber(policies, policy), limit, ...profile === undefined ? [] : ["--profile", profile]].join(" ")
      once("stop " + (error.trap ?? "refused"), trap, `${problem}.${shown.error ? "" : " Only the native build stops."}`, "certain",
        shown.error ? replay(keep(`stopped-${policy}-${error.seed}`, shown.bytes)) : native)
      return null
    }
  }

  /** Repeats one native run in Wasm, or plays one there when there is no native worker. `part` says where in the run to
   *  start drawing, from 0 for its beginning to 1 for its end. */
  function probe(run, row, part) {
    const job = (async () => {
      const limit = Math.min(run.ticks, WATCHED), draw = part !== undefined, at = row.seed
      if (row.inputs > limit) [row] = (await playTrials(project, { policy: run.policy, ticks: limit, seed: at, count: 1, rows: true })).rows
      const order = { policy: run.policy, seed: at, limit }
      const { bytes, ...result } = await threads.run({ ...order, draw: draw && visual && { from: Math.round(part * Math.max(0, (row.inputs ?? limit) - span)), count: span } })
      return () => judge(run, row, order, draw, bytes, result)
    })()
    job.catch(() => {}) // reported when all of them are collected
    jobs.push(job)
  }

  async function judge(run, row, { seed: at, limit }, draw, bytes, result) {
    frames += result.frames ?? 0
    const what = `${run.policy}-${at}`, who = `${run.policy} on seed ${at}`
    if (result.flash) {
      const { kind, from, to, share, x, y, bytes } = result.flash
      once(kind, flash, `${who} flashes too fast. From input ${from} to ${to}, ${percent(share)} of the area around ${x}, ${y} made more than three ${kind === "red" ? "red flashes" : "flashes"} in a second. A quarter is allowed.`,
        "certain by the WCAG 2.3.1 limits, on a screen 1024 pixels wide",
        `${replay(keep("flash-" + what, bytes))} --at ${spread(to - from, 12).map(tick => from + tick)} --sheet FILE.png`)
    }
    if (result.error) {
      once("stopped", trap, `The Wasm module stopped at input ${result.tick}, playing${draw ? " or drawing" : ""} ${who}. ${result.error}.`, "certain", ...bytes ? [replay(keep("stopped-" + what, bytes))] : [])
      return
    }
    if (result.moved) {
      const { word, input, rests, bytes } = result.moved
      once("moved", end, `A step still changes the world after the run is over. ${field(word)} changed with keys ${input[0]}, after ${who} ended with a ${result.outcome}. ` +
        (rests ? "One more step changed nothing else." : "It kept changing."), "certain",
        `${replay(keep("after-" + what, bytes))} --at ${result.inputs}`)
    } else if (typed && result.outcome !== "unfinished") end.frozen = (end.frozen ?? 0) + 1
    if (result.differs) {
      once("again", same, `Playing ${who} again in the same process ended in another world, so something of an earlier run is left.`, "certain", replay(keep("again-" + what, bytes)))
      return
    }
    const facts = ({ outcome, inputs, metrics, hash }) => JSON.stringify([outcome, inputs, hash, metrics])
    if (row.hash !== undefined && facts(row) !== facts(result)) {
      // A worker that has played nothing else tells a leak from a real difference.
      const alone = (await playTrials(project, { policy: run.policy, ticks: limit, seed: at, count: 1, rows: true })).rows[0]
      if (facts(alone) === facts(result)) once("leak", same, `${who} ends in another world when other seeds were played first.`, "certain", replay(keep("same-" + what, bytes)))
      else once("differs", same, `${who} differs between the native build (${alone.outcome} after ${alone.inputs}) and Wasm (${result.outcome} after ${result.inputs}).`, "certain",
        replay(keep("same-" + what, bytes)), ...run.policy.startsWith("+") ? [] : [`./rend playtest ${game} --policy ${run.policy} --seed ${at} --ticks ${limit} --trials 1`])
      return
    }
    compared++
  }

  try {
    if (policies.length) await native()
    else {
      for (const check of [end, win, idle, odds]) check.unchecked.push("The game lists no policies, so nothing says when a run is won or lost.")
      same.unchecked.push("Without policies there is no native worker to compare with.")
      for (let n = 0; n < 6; n++) probe({ policy: "+random", ticks: WATCHED }, { seed: seed + n }, pace(seed + n) >= CALM ? 0 : undefined)
      for (const policy of ["+sweep", "+hold0"]) probe({ policy, ticks: WATCHED }, { seed }, 0)
    }
    if (order) await shaken()
    for (const finish of await Promise.all(jobs)) await finish() // in the order they were asked for
  } finally {
    await Promise.allSettled(jobs)
    await threads.close()
  }

  if (typed) {
    if (end.frozen) end.tried.push(`${plural(end.frozen, "finished run")} stayed as they were for 60 more ticks.`)
    delete end.frozen
  } else end.unchecked.push("Steps after the end were not judged, since a game of this kind restarts inside its own world.")
  if (judged && frames) {
    flash.tried.push(`${plural(frames, "frame")} drawn, up to ${span} in a row from different parts of a run, judged against WCAG 2.3.1.`)
    const { xs, ys } = flashes(project).spots
    if (project.presentation?.quads) flash.tried.push("Its quads were drawn on the CPU, which every graphics card is compared with.")
    else if (project.presentation) flash.tried.push(`Its shaders ran without a browser on the ${(xs.length * ys.length).toLocaleString("en")} pixels of ${project.width} x ${project.height} that the measurement reads. Each has the color it has in the whole picture.`)
  } else if (judged) flash.unchecked.push("No run could be drawn.")
  if (compared) same.tried.push(policies.length
    ? `${plural(compared, "run")} ended in the same world in the native build, in Wasm and when replayed in used memory.`
    : `${plural(compared, "run")} ended in the same world when replayed in used memory.`)
  if (ticks || frames) trap.tried.push([ticks && `${plural(ticks, "native tick")} played.`, frames && `${plural(frames, "frame")} drawn in Wasm.`].filter(Boolean).join(" "))
  return finish()

  /** What a server says comes sooner, later, twice or never. No player here says anything, so this needs recordings. */
  async function shaken() {
    if (!files.length) return order.unchecked.push(`Only a recording has messages. Add one or more: ./rend check ${game} FILE`)
    const times = SHAKES * slow, whole = []
    let drawn = 0
    // One that stopped has said enough, so each goes a few rounds at a time.
    await Promise.all(files.map(async ({ name, bytes }, at) => {
      for (let round = 0; round < times;) {
        const seeds = Array.from({ length: Math.min(4, times - round) }, (_, i) => seed + round + i)
        const results = await Promise.all(seeds.map(seed => threads.run({ bytes, seed, limit: WATCHED })))
        for (const { frames } of results) drawn += frames
        if (!results[0].error && !results[0].moved) return order.unchecked.push(`${name} has no message of the game's own.`)
        const wrong = results.findIndex(({ error }) => error)
        if (wrong >= 0) {
          const { error, tick, bytes } = results[wrong]
          return find(order, `With the messages of ${name} at other moments the game stopped at input ${tick}. ${error}.`, "certain", ...bytes ? [replay(keep(`moved-${at + 1}-${seeds[wrong]}`, bytes))] : [])
        }
        round += seeds.length
      }
      whole.push(name)
    }))
    if (whole.length) order.tried.push(`${plural(whole.length, "recording")} played ${times} times${whole.length > 1 ? " each" : ""}, with messages up to a second later, twice or never${drawn ? `, and ${plural(drawn, "frame")} drawn` : ""}.`)
  }

  async function native() {
    const bots = [], stumbling = []
    for (const policy of policies) {
      const run = await play(policy)
      if (!run) continue
      bots.push(run)
      const pick = outcome => run.rows.find(row => row.outcome === outcome)
      const rows = [...new Set([pick("loss"), pick("win"), ...run.rows].filter(Boolean))].slice(0, 2)
      // Each policy shows another part of a run.
      rows.forEach((row, i) => probe(run, row, i ? undefined : policies.indexOf(policy) / Math.max(1, policies.length - 1)))
    }
    const nothing = await play("+hold0", { runs: 100 })
    if (nothing) probe(nothing, nothing.rows[0], 0)
    const random = await play("+random", { ticks: WATCHED })
    if (random) {
      probe(random, random.rows[0])
      for (const row of random.rows.filter(({ seed }) => pace(seed) >= CALM).slice(0, 3)) probe(random, row, 1)
    }
    for (const policy of policies) {
      const run = await play("+stumble-" + policy, { runs: 100, ticks: WATCHED / 2, patience: PATIENCE / 2 })
      if (!run) continue
      stumbling.push(run)
      probe(run, run.rows[0])
    }
    await sweep()
    await ends(bots, nothing)
    await thoughtless(nothing, random)
    await winnable(bots)
    await profiles([...bots, ...stumbling, ...random ? [random] : []])
  }

  async function sweep() {
    let bits = 0
    for (let bit = 0; bit < 31; bit++) bits += project.keys >>> bit & 1
    const all = 2 ** bits, run = await play("+sweep", { runs: Math.min(4096, Math.max(100, all / STRIDE)), ticks: bits > 12 ? STRIDE : WATCHED, patience: 4 * PATIENCE })
    if (!run) return trap.unchecked.push("The sweep over every combination of keys did not finish.")
    probe(run, run.rows[0])
    let tried = 0
    if (bits > 20) for (const { inputs } of run.rows) tried += Math.min(inputs, STRIDE) // no two seeds share these
    else {
      const seen = new Uint8Array(all)
      for (const { seed, inputs } of run.rows) for (let tick = 0; tick < Math.min(inputs, all); tick++) seen[(Math.imul(seed, STRIDE) + tick >>> 0) % all] = 1
      tried = seen.reduce((sum, one) => sum + one, 0)
    }
    trap.tried.push(`${tried.toLocaleString("en")} of ${all.toLocaleString("en")} key combinations, with the pointer at every edge and corner.`)
    if (tried < all) trap.unchecked.push(`The other ${(all - tried).toLocaleString("en")} combinations were not pressed on purpose.${full ? "" : " Add --full to play ten times as long."}`)
  }

  async function ends(bots, nothing) {
    const long = `${minutes(LONG)} of play`
    if (bots.length) {
      // A slow policy plays fewer seeds. What only another one played says nothing about it.
      const ended = new Map(), all = Math.min(...bots.map(({ rows }) => rows.length))
      for (const { rows } of bots) for (const { seed, outcome } of rows.slice(0, all)) ended.set(seed, ended.get(seed) || outcome !== "unfinished")
      const stuck = [...ended].filter(([, done]) => !done).map(([seed]) => seed)
      if (stuck.length) {
        find(end, `No policy finishes ${stuck.length === ended.size ? `any of ${plural(ended.size, "seed")}` : `seed ${list(stuck)}, though others end`}.`, `certain for ${long}`,
          await show("stuck", bots.find(({ rows }) => rows.some(({ seed }) => seed === stuck[0])), stuck[0]))
      }
      end.tried.push(`${bots.map(run => `${run.policy} ended ${count(run).runs - count(run).unfinished} of ${count(run).runs}`).join(", ")} runs within ${long}.`)
    }
    if (!nothing) return end.unchecked.push("A run without any input stopped working.")
    const { runs, unfinished } = count(nothing)
    end.tried.push(`Without any input ${runs - unfinished} of ${runs} runs ended.`)
    if (unfinished && project.waits) end.notes.push(`export.json says why it waits. "${project.waits}"`)
    else if (unfinished) {
      find(end, `${unfinished} of ${plural(runs, "run")} never end when nobody presses anything. If the game means to wait, say why with "waits" in export.json.`, `certain for ${long}`,
        await show("nothing", nothing, nothing.rows.find(({ outcome }) => outcome === "unfinished").seed))
    }
  }

  async function thoughtless(nothing, random) {
    const names = new Map(Object.entries({ ...project.bindings, ...project.controls }).filter(([, mask]) => mask).reverse().map(([key, mask]) => [mask, key]))
    const held = []
    for (let bit = 0; bit < 31; bit++) {
      const mask = project.keys & 1 << bit
      if (mask) held.push([`Holding ${names.get(mask) ?? "key mask " + mask}`, await play("+hold" + mask, { runs: 100, ticks: HOLDING })])
    }
    const quiet = []
    for (const [what, run] of [["Doing nothing", nothing], ...held, ["Pressing at random", random]]) {
      if (!run) { idle.unchecked.push(`${what} stopped the game.`); continue }
      const { runs, wins, unfinished } = count(run), [least, most] = range(wins, runs)
      const never = unfinished ? `, ${unfinished} still running after ${minutes(run.ticks)}` : ""
      if (least > RARE) {
        find(idle, `${what} wins ${wins} of ${runs} runs.`, `95% sure the real rate is from ${percent(least)} to ${percent(most)}. Up to ${percent(RARE)} is allowed`,
          await show("thoughtless", run, run.rows.find(({ outcome }) => outcome === "win").seed))
      } else if (what.startsWith("Holding") && !wins) quiet.push({ name: what.slice(8), runs, unfinished })
      else idle.tried.push(`${what} won ${wins} of ${runs}${never}. The real rate is probably below ${percent(most)}.`)
    }
    if (!quiet.length) return
    const sizes = quiet.map(({ runs }) => runs), least = Math.min(...sizes), most = Math.max(...sizes), late = quiet.reduce((sum, { unfinished }) => sum + unfinished, 0)
    idle.tried.push(`Holding one input never won in ${least === most ? most : `${least} to ${most}`} runs each of ${quiet.map(({ name }) => name).join(", ")}.` +
      (late ? ` ${late} runs were still going after ${minutes(HOLDING)}.` : ""))
  }

  async function winnable(bots) {
    const total = played.reduce((sum, run) => { for (const [key, n] of Object.entries(count(run))) sum[key] += n; return sum }, { runs: 0, wins: 0, losses: 0, unfinished: 0 })
    if (total.runs === total.unfinished) return win.unchecked.push("No run ended at all.")
    const best = bots[0] ?? played[0], wins = `${plural(total.wins, "win")} and ${plural(total.losses, "loss", "losses")} in ${plural(total.runs, "run")}`
    if (!total.wins) find(win, `Not shown to be winnable. Nobody won any of ${plural(total.runs, "run")}.`, "not proof, since a better player may win", await show("unwon", best, best.rows[0].seed))
    if (!total.losses) find(win, `Not shown to be losable. Nobody lost any of ${plural(total.runs, "run")}.`, "not proof, since a worse player may lose", await show("unlost", best, best.rows[0].seed))
    win.tried.push(`${wins}. ${bots.map(run => `${run.policy} won ${count(run).wins} of ${count(run).runs}`).join(", ")}.`)
    const won = new Map(), all = Math.min(...bots.map(({ rows }) => rows.length)) // seeds that every policy played
    for (const { rows } of bots) for (const { seed, outcome } of rows.slice(0, all)) won.set(seed, won.get(seed) || outcome === "win")
    const lost = [...won].filter(([, any]) => !any).map(([seed]) => seed)
    if (lost.length && lost.length < won.size) win.notes.push(`No policy won seed ${list(lost)}, though they won ${won.size - lost.length} of the ${won.size} that all of them played. That may be luck or an unfair start. Try one with ${await show("unwon", bots[0], lost[0])}`)
  }

  async function profiles(runs) {
    const mask = project.tape.profile, declared = Object.keys(project.odds).reduce((all, bits) => all | bits, 0)
    if (typed) odds.tried.push("The build played four seconds of every policy in memory filled with ones and with zeros, and no old byte reached the world.")
    else odds.unchecked.push("What a game of this kind carries into its next run inside its own world was not judged.")
    odds.unchecked.push("The host picks the seeds, so this cannot tell whether it picks them fairly.")
    if (!mask) return odds.tried.push("The only profile is 0, so reset learns nothing about earlier runs.")
    const values = new Set()
    if (mask < 16) for (let value = 1; value <= mask; value++) values.add(value)
    else {
      // A profile is an unsigned word, including its top bit. JS bitwise
      // operators otherwise send a negative decimal to the native worker.
      for (let bit = 0; bit < 32; bit++) if (mask >>> bit & 1) values.add(2 ** bit)
      for (const value of [...values]) values.add(mask - value)
      values.add(mask)
    }
    const doubt = run => { const { wins, runs } = count(run); return Math.abs(wins / runs - 0.5) }
    // Rules that change the odds show best where a player wins about half of the time.
    const fit = ({ cost }) => Math.floor(slow * PROFILING / values.size / Math.max(cost, 0.01))
    const ready = runs.filter(run => fit(run) >= PAIRS[0]).sort((a, b) => doubt(a) - doubt(b)), mixed = ready.filter(run => doubt(run) < 0.5)
    const players = (mixed.length ? mixed : ready.length ? ready : runs.sort((a, b) => a.cost - b.cost)).slice(0, 2)
      .map(run => ({ policy: run.policy, runs: Math.max(PAIRS[0], Math.min(PAIRS[1], fit(run))) }))
    if (!players.length) return odds.unchecked.push("No policy finished a batch to compare with.")
    const results = new Map()
    const under = async value => {
      if (!results.has(value)) {
        const rows = []
        for (const { policy, runs } of players) {
          const run = await play(policy, { runs, ticks: LONG, profile: value, patience: Infinity })
          if (!run) return results.set(value, null).get(value)
          rows.push(...run.rows.map(row => ({ ...row, policy })))
        }
        results.set(value, rows)
      }
      return results.get(value)
    }
    const against = (rows, base) => {
      const flipped = rows.filter((row, i) => row.outcome !== base[i].outcome)
      return { flipped, wins: [base, rows].map(side => side.filter(({ outcome }) => outcome === "win").length),
        longer: rows.filter((row, i) => row.inputs !== base[i].inputs).length }
    }
    const usual = await under(0), secret = [], known = []
    if (!usual) return odds.unchecked.push("A run stopped working under profile 0.")
    let still = 0
    for (const value of values) {
      const visible = (value & declared) >>> 0
      const rows = await under(value), base = await under(visible)
      if (!rows || !base) continue
      const all = against(rows, usual), hidden = against(rows, base)
      if (hidden.flipped.length) secret.push({ value, base: visible, ...hidden })
      else if (all.flipped.length) known.push({ value, ...all })
      else if (all.longer) known.push({ value, ...all })
      else still++
    }
    if (refused.size) odds.unchecked.push(`reset refuses ${plural(refused.size, "profile")} within tape.profile, such as ${list([...refused])}. A player with one would get an error in place of a run.`)
    if (new Set(usual.map(({ outcome }) => outcome)).size < 2) odds.unchecked.push("These players always end the same way, so a small change could hide.")
    const n = usual.length, shown = ({ value, wins, flipped, longer }) =>
      `Profile ${value} changed ${flipped.length} of ${n} results, from ${wins[0]} to ${wins[1]} wins, and the length of ${longer} runs.`
    odds.tried.push(`${players.map(({ policy, runs }) => `${policy} played ${plural(runs, "seed")}`).join(" and ")} under ${values.size + 1 - refused.size} of ${(mask + 1).toLocaleString("en")} profiles, always the same seeds.`)
    if (still) odds.tried.push(`${plural(still, "profile")} changed no result and no length.`)
    for (const [bits, about] of Object.entries(project.odds)) odds.notes.push(`export.json describes bits ${bits}. "${about}"`)
    known.sort((a, b) => b.flipped.length - a.flipped.length)
    for (const one of known.slice(0, 8)) odds.notes.push(shown(one))
    if (known.length > 8) odds.notes.push(`${known.length - 8} more changed no more than that.`)
    odds.profiles = [...known, ...secret].map(({ value, wins, flipped, longer }) => ({ value, wins, changed: flipped.length, longer, of: n }))
    if (!secret.length) return
    const bits = ({ value }) => value.toString(2).replaceAll("0", "").length
    secret.sort((a, b) => bits(a) - bits(b) || b.flipped.length - a.flipped.length) // the plainest first
    const [{ value, base, flipped: [row], wins, flipped }] = secret, others = secret.slice(1).map(({ value }) => value)
    const recordings = []
    for (const profile of [base, value]) recordings.push(await show(`profile-${profile}`, { policy: row.policy, ticks: LONG, profile }, row.seed))
    find(odds, `Profile ${value} changes the odds and export.json does not say so. Against profile ${base} it changed ${flipped.length} of ${n} results, from ${wins[0]} to ${wins[1]} wins.` +
      (others.length ? ` So do ${list(others)}.` : "") + ' Describe the bits under "odds".', "certain, since seeds and players were the same", ...recordings)
  }
}

/** The report for a person. */
export function explain({ game, passed, checks, ms }) {
  const broken = checks.filter(({ status }) => status === "broken").length
  const lines = [passed ? `${game}: not found broken. That does not mean it is good.` : `${game}: BROKEN. ${plural(broken, "check")} found a problem.`, ""]
  for (const { title, status, findings, tried, notes, unchecked } of checks) {
    lines.push(`${status === "broken" ? "BROKEN" : status === "clear" ? "ok" : "not checked"} · ${title}`)
    for (const { problem, sure, commands, more } of findings) lines.push(`  ! ${problem}${more ? ` ${plural(more, "other run")} did the same.` : ""}`, `    How sure: ${sure}.`, ...commands.map(command => `    ${command}`))
    for (const text of [...tried, ...notes]) lines.push(`  ${text}`)
    for (const text of unchecked) lines.push(`  Not checked: ${text}`)
  }
  return [...lines, "", `${(ms / 1000).toFixed(1)} s`].join("\n")
}
