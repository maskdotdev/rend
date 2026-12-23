// Moves both clients and the server between the original hunt and a branch of
// its checkpoint, or moves none of them. Runs inside the preview's serial queue.
// The server stages a switch, both screens prove theirs, then the server commits.
// A return after an edit goes through the build that drew the original's frames.

const PLAYERS = ["native", "web"]
const OPS = ["worlds", "checkpoint", "branch", "return"]

// Checkpoint words, in the order of src/state.blood.
const SCHEMA = 0, TICK = 1, BAG = 2, GROUND = 3, HELD = 4, POINTER = 5, PENDING = 8, SUSPENDED = 10,
  STATUS = 11, BOLAS = 19, SERIAL = 21, RECEIPT = 22, HERO = 23, PHASE = 28
const FRACTARA_SCHEMA = 3
const ONLINE = 1
// Each hero's number while the teammate is here too.
const ROWAN = 4, BRIAR = 5

// What a seat must get back if the server refuses to commit.
const BOOKS = ["receipt", "serial", "pickup", "error", "history", "world", "lane"]
const PROOF_FIELDS = { phase: "string", kills: "number", receipts: "number", digest: "string", stunUntil: "number", hp: "number",
  rows: "number", tables: "number", atMs: "number" }
const TOTALS = ["bag", "ground", "kills", "bolas"]

const detail = error => String(error?.message ?? error)
const both = make => Object.fromEntries(PLAYERS.map(name => [name, make(name)]))

const sameMoment = (a, b) => a.paused === b.paused && a.state.length === b.state.length &&
  a.state.every((word, i) => word === b.state[i])
const sameFrame = (a, b) => a.revision === b.revision && a.hash === b.hash && a.draws === b.draws && sameMoment(a, b)
const framesOf = saved => both(name => saved[name].frame)

/** Waits for both seats even if one fails, because a client takes one request at a time. */
async function each(pair, work) {
  const outcomes = await Promise.allSettled(PLAYERS.map(async name => work(pair[name], name)))
  const results = {}, failures = []
  outcomes.forEach(({ status, value, reason }, i) => {
    if (status === "fulfilled") results[PLAYERS[i]] = value
    else failures.push({ seat: pair[PLAYERS[i]], name: PLAYERS[i], message: detail(reason) })
  })
  return { results, failures }
}

const describe = failures => failures.map(({ name, message }) => `${name}: ${message}`).join(" ")

function findPair(seats) {
  const open = [...seats.values()].filter(({ client }) => !client.closed)
  for (const name of PLAYERS) {
    if (!open.some(({ client }) => client.name === name)) throw Error(`Open the ${name} client first.`)
  }
  // Another view of the world would be left behind by a switch.
  if (open.length !== PLAYERS.length) throw Error("Close the extra clients first. A world has one native and one web seat.")
  return both(name => open.find(({ client }) => client.name === name))
}

function seatFault(seat, { state, revision }, active) {
  if (seat.client.closed) return "disconnected"
  if (seat.stalled) return "missed a server update. Reconnect first"
  if (revision !== active) return "shows another revision"
  if (state[SCHEMA] !== FRACTARA_SCHEMA) return "has an unsupported state schema"
  if (state[STATUS] !== ONLINE) return "is not online"
  if (state[PENDING]) return "is waiting for the server"
  if (state[HELD] || state[POINTER]) return "has a held press"
  if (state[SUSPENDED]) return "is suspended"
  if (state[RECEIPT] !== seat.receipt) return "has not shown every server update yet"
  return null
}

function checkHeld(pair, frames, active) {
  for (const name of PLAYERS) {
    const fault = seatFault(pair[name], frames[name], active)
    if (fault) throw Error(`${name} ${fault}.`)
  }
  const { native, web } = pair
  if (!native.world || native.world !== web.world) throw Error("The clients are in different worlds.")
  const heroes = PLAYERS.map(name => frames[name].state[HERO])
  if (!heroes.includes(ROWAN) || !heroes.includes(BRIAR)) throw Error("Both heroes must be in the hunt together.")
}

/** Nothing outside this switch may have touched either seat since `frames` were shown. */
function checkStill(pair, before, frames) {
  for (const name of PLAYERS) {
    const seat = pair[name], { books } = before[name]
    if (seat.client.closed) throw Error(`${name} disconnected.`)
    if (seat.stalled || BOOKS.some(field => seat[field] !== books[field])) throw Error(`${name} received an update meanwhile. Try again.`)
    if (!sameFrame(seat.client.latest, frames[name])) throw Error(`${name} changed meanwhile. Try again.`)
  }
}

/** Everything needed to show this moment again and to go on from it. */
function capture(pair, frames) {
  return both(name => {
    const { state, revision, paused, hash, draws } = frames[name]
    const books = Object.fromEntries(BOOKS.map(field => [field, pair[name][field]]))
    return { frame: { state: state.slice(), revision, paused, hash, draws }, books }
  })
}

const keepHistories = saved => both(name => {
  const { frame, books } = saved[name]
  return { frame, books: { ...books, history: books.history.copy() } }
})

const viewsOf = (pair, frames) => both(name => {
  const { state } = frames[name]
  return {
    world: pair[name].world, serial: state[SERIAL], bag: state[BAG], ground: state[GROUND],
    bolas: state[BOLAS], phase: state[PHASE], hero: state[HERO],
  }
})

/** Copies only the known fields, so nothing private can pass through by accident. */
function readProof(raw) {
  if (raw === null || raw === undefined) return null
  if (typeof raw.id !== "string" || !raw.id) throw Error("The server described a world without an id.")
  const proof = { id: raw.id }
  for (const [field, type] of Object.entries(PROOF_FIELDS)) if (typeof raw[field] === type) proof[field] = raw[field]
  if (raw.owner !== undefined) proof.owner = PLAYERS.includes(raw.owner) ? raw.owner : null
  if (raw.seats) {
    proof.seats = both(name => Object.fromEntries(TOTALS
      .filter(field => typeof raw.seats[name]?.[field] === "number").map(field => [field, raw.seats[name][field]])))
  }
  return proof
}

function readWorlds(raw) {
  const worlds = {
    active: raw?.active, original: readProof(raw?.original),
    branch: readProof(raw?.branch), checkpoint: readProof(raw?.checkpoint),
  }
  if (!["original", "branch"].includes(worlds.active) || !worlds.original || !worlds[worlds.active]) {
    throw Error("The server sent an invalid description of its worlds.")
  }
  for (const field of ["matched", "prefixMatched", "originalUnchanged"]) if (typeof raw[field] === "boolean") worlds[field] = raw[field]
  if (["idle", "starting", "ready"].includes(raw.standby)) worlds.standby = raw.standby
  return worlds
}

const activeId = worlds => worlds[worlds.active].id

/**
 * `seats` maps client keys to seats. `request` asks the server, see `readWorlds` for its reply.
 * `load` hot reloads one client to a build. The client keeps its state, or refuses the build.
 */
export function branches({ seats, request, load }) {
  let checkpoint = null // { id, world, seats }, the server's image and what both clients showed then
  let parked = null // { world, branch, build, seats }, the original while a branch is active

  const ask = async (action, views) => readWorlds(await (views ? request(action, views) : request(action)))

  /** Frames drawn by `work` are not play. The seats neither record them nor send their requests. */
  async function redraw(pair, work) {
    for (const name of PLAYERS) pair[name].restoring = true
    try {
      return await each(pair, work)
    } finally {
      for (const name of PLAYERS) pair[name].restoring = false
    }
  }

  /** Draws a saved frame on a held client. Only an exact copy counts. */
  async function show(client, frame) {
    const { state, revision, paused } = frame
    const shown = await client.request("restore", { state: state.slice(), revision, paused })
    if (!sameFrame(shown, frame)) throw Error("The restored frame differs from the saved one.")
    return shown
  }

  /** Hot reloads a client that shows `frame`. The build may draw it differently, but not change it. */
  async function carry(client, build, frame, refusal) {
    try {
      const shown = await load(client, build)
      if (!sameMoment(shown, frame)) throw Error("The reload changed the state.")
      return shown
    } catch (error) {
      throw Error(`${refusal} ${detail(error)}`, { cause: error })
    }
  }

  // A route moves both screens to the target. It can also bring them back from anywhere on the way.

  const directRoute = (pair, before, target) => ({
    go: () => redraw(pair, ({ client }, name) => show(client, target.seats[name].frame)),
    back: () => redraw(pair, ({ client }, name) => show(client, before[name].frame)),
  })

  /** Restores each frame only in the build that drew it. Ordinary hot reloads do the rest. */
  function rebuiltRoute(pair, before, target, current) {
    const original = target.build
    const arrived = {} // the branch as each client showed it in the original build
    return {
      go: () => redraw(pair, async ({ client }, name) => {
        const { frame } = target.seats[name]
        arrived[name] = await carry(client, original, before[name].frame, "The original build cannot show this branch.")
        await show(client, frame)
        return carry(client, current, frame, "The edited build cannot continue the original hunt. Undo the edit, then return.")
      }),
      back: () => redraw(pair, async ({ client }, name) => {
        if (arrived[name]) {
          await load(client, original)
          await show(client, arrived[name])
        }
        if (!sameFrame(await load(client, current), before[name].frame)) throw Error("The branch looks different now.")
      }),
    }
  }

  function chooseTarget(op, world, { revision }) {
    if (op === "return") {
      if (!parked) throw Error("No branch is active.")
      return parked
    }
    if (!checkpoint) throw Error("Save a checkpoint first.")
    if (checkpoint.world !== world) throw Error("The checkpoint is from an earlier hunt. Save a new one.")
    if (PLAYERS.some(name => checkpoint.seats[name].frame.revision !== revision)) {
      throw Error("The game was rebuilt since this checkpoint. Go back to that build, or save a new checkpoint.")
    }
    return checkpoint
  }

  function checkProposal(op, worlds, world, saved) {
    if (worlds.originalUnchanged !== true) throw Error("The original world changed on the server.")
    if (worlds.original.id !== saved.world) throw Error("The server has a different original world.")
    if (worlds.active !== (op === "branch" ? "branch" : "original") || activeId(worlds) === world) {
      throw Error("The server prepared the wrong world.")
    }
    if (op !== "branch") return
    if (worlds.matched !== true || worlds.prefixMatched !== true) throw Error("The branch does not match its checkpoint.")
    if (worlds.checkpoint?.id !== saved.id) throw Error("The server has a different checkpoint. Save a new one.")
  }

  function install(pair, saved, world) {
    for (const name of PLAYERS) {
      const { frame: { state }, books } = saved[name]
      Object.assign(pair[name], {
        receipt: state[RECEIPT], serial: state[SERIAL], world, lane: pair[name].lane + 1,
        pickup: books.pickup, error: books.error, history: books.history.copy(),
      })
    }
  }

  /** Returns what went wrong on the way back. A seat that cannot be trusted waits for a reconnect. */
  async function undo(pair, before, { back, committing }) {
    const problems = []
    const distrust = (seat, message) => {
      seat.stalled = true
      seat.error = message
      problems.push(message)
    }
    if (committing) {
      for (const name of PLAYERS) {
        const seat = pair[name], { books } = before[name]
        // Updates numbered for the new world will be ignored, but they belonged to this one.
        const missed = seat.lane !== books.lane && seat.receipt !== committing[name].frame.state[RECEIPT]
        Object.assign(seat, books)
        if (missed) distrust(seat, `${name} missed a server update during the switch. Reconnect to refresh it.`)
      }
    }
    if (back) {
      const { failures } = await back()
      for (const { seat, name, message } of failures) {
        if (!seat.client.closed) distrust(seat, `${name} could not go back to its frame. ${message}`)
      }
    }
    try {
      await request("abort")
    } catch (error) {
      problems.push(`The server could not abort. ${detail(error)}`)
    }
    // Before a commit the server never left this world. A lost reply to one proves nothing.
    if (committing) {
      const id = await ask("worlds").then(activeId, () => null)
      if (id !== before.native.books.world) {
        for (const name of PLAYERS) distrust(pair[name], `${name} may not match the server's world. Restart the preview.`)
      }
    }
    return problems
  }

  async function change(op, pair, frames, build) {
    const { world } = pair.native
    const saved = chooseTarget(op, world, build)
    const before = capture(pair, frames)
    const rebuilt = op === "return" && saved.build.revision !== build.revision
    const route = rebuilt ? rebuiltRoute(pair, before, saved, build) : directRoute(pair, before, saved)
    const progress = { back: null, committing: null }
    let proposed, committed, shown
    try {
      proposed = await ask(op, viewsOf(pair, frames))
      checkProposal(op, proposed, world, saved)
      checkStill(pair, before, framesOf(before))
      progress.back = route.back
      const { results, failures } = await route.go()
      if (failures.length) throw Error(describe(failures))
      shown = results
      checkStill(pair, before, shown)
      // The new world can send updates along with the reply to the commit. They
      // must find its counters in place, so no await may come before the request.
      progress.committing = saved.seats
      install(pair, saved.seats, activeId(proposed))
      committed = await ask("commit")
      if (committed.active !== proposed.active || activeId(committed) !== activeId(proposed)) {
        throw Error("The server committed a different world.")
      }
    } catch (error) {
      const problems = await undo(pair, before, progress)
      throw Error([detail(error), ...problems].join(" "), { cause: error })
    }
    parked = op === "branch" ? { world, branch: activeId(proposed), build, seats: before } : null
    const { matched, originalUnchanged } = proposed
    return {
      worlds: { matched, originalUnchanged, ...committed }, shown,
      detour: rebuilt ? explainDetour(saved, build) : {},
    }
  }

  /** Both screens end in another build than the one that proved the original, so report that proof too. */
  function explainDetour({ build: original, seats: saved }, current) {
    return {
      note: `Restored the exact original frames in build ${original.revision}, then hot reloaded build ${current.revision}.`,
      restored: both(name => {
        const { revision, state, draws, hash } = saved[name].frame
        return { revision, tick: state[TICK], draws, hash }
      }),
    }
  }

  async function save(pair, frames) {
    const before = capture(pair, frames)
    // Copied first, so a failure here cannot leave the server with a newer image.
    const copies = keepHistories(before)
    const { world } = pair.native
    const worlds = await ask("checkpoint", viewsOf(pair, frames))
    if (worlds.active !== "original" || worlds.original.id !== world || !worlds.checkpoint) {
      throw Error("The server saved a different world.")
    }
    checkStill(pair, before, framesOf(before))
    checkpoint = { id: worlds.checkpoint.id, world, seats: copies }
    parked = null // it belonged to an earlier hunt, if any
    return { worlds, shown: framesOf(before) }
  }

  /** Hashes and counters only. The frames themselves stay here. */
  function evidence(pair, frames, previous) {
    return both(name => {
      const frame = frames[name]
      if (!frame) return null
      return {
        world: pair[name].world, revision: frame.revision, tick: frame.state[TICK], paused: frame.paused,
        draws: frame.draws, hash: frame.hash,
        previousHash: previous?.[name].hash ?? null,
        checkpointHash: checkpoint?.seats[name].frame.hash ?? null,
      }
    })
  }

  async function transact(op, build) {
    const pair = findPair(seats)
    let result, failure
    try {
      const { results: frames, failures } = await each(pair, ({ client }) => client.request("hold", { held: true }))
      if (failures.length) throw Error(describe(failures))
      checkHeld(pair, frames, build.revision)
      if (op !== "return" && parked?.branch === pair.native.world) throw Error("Return to the original first.")
      const { worlds, shown, detour } = op === "checkpoint" ? await save(pair, frames) : await change(op, pair, frames, build)
      result = { worlds, seats: evidence(pair, shown, frames), ...detour }
    } catch (error) {
      failure = error
    }
    // A hold that failed here may still have taken effect there, so release both.
    const { failures: stuck } = await each(pair, ({ client }) => client.request("hold", { held: false }))
    if (failure) {
      const open = stuck.filter(({ seat }) => !seat.client.closed)
      if (!open.length) throw failure
      throw Error(`${detail(failure)} Could not release ${describe(open)}`, { cause: failure })
    }
    if (stuck.length) throw Error(`The ${op} is complete, but a client could not resume. ${describe(stuck)}`)
    return result
  }

  async function look() {
    const worlds = await ask("worlds")
    const open = [...seats.values()].filter(({ client }) => !client.closed && client.latest)
    const pair = both(name => open.find(({ client }) => client.name === name))
    return { worlds, seats: evidence(pair, both(name => pair[name]?.client.latest)) }
  }

  return {
    /** `build` is the preview's active one. A rejection says so if the switch still took effect. */
    async world(op, build) {
      if (!OPS.includes(op)) throw Error("Unknown world command.")
      const start = performance.now()
      const result = op === "worlds" ? await look() : await transact(op, build)
      const oldBuild = result.worlds.checkpoint && checkpoint?.seats.native.frame.revision !== build.revision
      return { ok: true, ...result, ...(oldBuild && { checkpointNeedsUpdate: true }), ms: Math.round(performance.now() - start) }
    },

    /** Builds whose files a later return still needs. */
    neededBuilds: () => parked ? [parked.build] : [],
  }
}
