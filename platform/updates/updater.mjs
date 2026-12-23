// Installs signed updates without risking the game that works.
//
// An update first runs as a trial, held, from the exact save of the game it replaces. The trial is
// recorded before it starts, so a crash at any point comes back to the old game with that save. Only
// a game that restores the save and draws it twice is confirmed. Operations are serialized except
// that a suspended source request lets the session save. Never carry state across that await or
// start another download until the first request has returned.
//
// An error with `fatal` set means that no game runs any more. Only a new host and a new boot can recover.
import { createShelf, hashesOf, openHead, sameHead } from './bundles.mjs'
import { RENDER, checkFrame, checkRender, isSettled, samePose, saveOf } from './checkpoint.mjs'
import { checkTarget } from './manifest.mjs'
import { encodeRecord, highestFrom, openRecord } from './record.mjs'

const fatal = (message, cause) => Object.assign(new Error(message, { cause }), { fatal: true })

export function updater({ store, host, key, profile, base, source, transition = async () => {}, now = Date.now }) {
  let state = null // what the store holds, or should hold after a failed write
  let dirty = false // even an identical save must retry a failed commit
  let playing = null // the confirmed build and its files, in memory so that a rollback needs no storage
  let shelf = null

  function status() {
    if (!state) return { sequence: null, highWater: null, revision: null }
    const { sequence, revision } = state.active.build
    return { sequence, highWater: state.highest.sequence, revision }
  }

  const result = (outcome, details) => ({ outcome, ...status(), downloaded: [], bytes: 0, ...details })

  /// Memory moves first. A failed write may still have reached the disk, and the next one must not
  /// lower the highest sequence again.
  async function persist(next) {
    state = next
    dirty = true
    await store.commit(encodeRecord(next))
    dirty = false
  }

  const buildsIn = ({ active, previous }) => previous ? [active.build, previous.build] : [active.build]

  /// Leftovers only cost space, and the next update tries again.
  const tidy = builds => store.prune(hashesOf(builds)).catch(() => {})

  /// Shows a build, held, and proves that it kept the save and can draw it again.
  async function present({ build, files }, save) {
    const { manifest, revision } = build
    const shown = checkRender(await host.install({ manifest, files, revision }, save), revision, save)
    const again = checkRender(await host.call({ ...RENDER }), revision, shown)
    if (again.hash !== shown.hash || again.draws !== shown.draws) throw new Error('the game drew one save in two ways')
    return again
  }

  async function release() {
    try {
      await host.release()
    } catch (cause) {
      throw fatal(`game ${playing.build.sequence} could not resume: ${cause.message}`, cause)
    }
  }

  /// Lets the game continue after a failure that did not touch it. Returns the error to throw.
  async function resumeAfter(error) {
    try {
      await host.release()
      return error
    } catch (stuck) {
      return fatal(`${error.message}. The game could not resume: ${stuck.message}`, error)
    }
  }

  // Boot

  /// The installed game first, then older ones. The latest progress is offered to each before its own save.
  function candidates({ active, previous }, bundled) {
    const list = [active]
    if (previous && active.build.manifest.action !== 'withdraw') {
      list.push({ build: previous.build, save: active.save }, previous)
    }
    if (!list.some(({ build }) => build.digest === bundled.digest)) list.push({ build: bundled, save: active.save })
    return list
  }

  async function startFirst(list) {
    const problems = []
    for (const { build, save } of list) {
      try {
        checkTarget(build.manifest, profile)
        const files = await shelf.load(build)
        const frame = await present({ build, files }, save)
        return { build, files, frame, problems }
      } catch (error) {
        problems.push(`game ${build.sequence} did not start: ${error.message}`)
      }
    }
    throw new Error(problems.join('; '))
  }

  /// Starts the confirmed game without a network. Nothing stored changes unless a game starts.
  async function boot() {
    if (playing) throw new Error('the game has already started')
    const bundled = await openHead(await base.head(), key)
    checkTarget(bundled.manifest, profile)
    shelf = createShelf(store, base, bundled)
    const stored = await store.read()
    const known = stored === null ? null : await openRecord(stored, key, profile)

    const list = known ? candidates(known, bundled) : [{ build: bundled, save: null }]
    const { build, files, frame, problems } = await startFirst(list)

    const interrupted = known?.highest.status === 'trial'
    const moved = known !== null && build.digest !== known.active.build.digest
    let highest = known?.highest ?? highestFrom(bundled)
    if (interrupted) {
      problems.unshift(`update ${highest.sequence} was interrupted`)
      highest = highestFrom(highest, 'failed')
      // The write below may need the space. Keep the files just read for the fallback as
      // well as both builds named on disk until the new record is durable.
      await tidy([build, ...buildsIn(known)])
    }
    if (bundled.sequence > highest.sequence) highest = highestFrom(bundled)

    const previous = moved || build.manifest.action === 'withdraw' ? null : known?.previous ?? null
    const next = { highest, active: { build, save: saveOf(frame) }, previous }
    // An ordinary boot writes nothing, so it also works on a full disk.
    if (!known || moved || highest !== known.highest) await persist(next)
    else {
      state = next
      dirty = false
    }
    playing = { build, files }
    await release()

    const outcome = !known ? 'installed' : interrupted || moved ? 'recovered' : 'booted'
    return result(outcome, problems.length ? { frame, reason: problems.join('; ') } : { frame })
  }

  // Update

  async function update() {
    if (!playing) throw new Error('start the game before updating it')
    const head = await source.head()
    // Polling the exact build authenticated at boot or activation needs no new signature check.
    // Still apply the sequence fence below, since a more recent attempt may have failed.
    const next = sameHead(head, playing.build) ? playing.build : await openHead(head, key)
    const { sequence, digest, manifest } = next
    const step = name => transition(name, { sequence })
    await step('fetched')

    checkTarget(manifest, profile)
    const { highest } = state
    if (sequence < highest.sequence) {
      throw new Error(`update ${sequence} is older than ${highest.sequence}, which this device has seen`)
    }
    if (sequence === highest.sequence && digest !== highest.digest) {
      throw new Error(`this device has seen a different update ${sequence}`)
    }
    if (digest === playing.build.digest) return result('current')
    if (digest === highest.digest && highest.status === 'failed') {
      return result('blocked', { reason: `update ${sequence} already failed on this device` })
    }
    checkExpiry(next)
    await persist({ ...state, highest: highestFrom(next) })
    await step('verified')

    await store.prune(hashesOf([next, ...buildsIn(state)])) // what other attempts left
    const { files, downloaded, bytes } = await shelf.stage(next, source, playing)
    await step('staged')
    checkExpiry(next) // the download may have taken long

    const { frame, fault } = await activate({ build: next, files }, step)
    await tidy(buildsIn(state))
    if (fault) return result('rolled-back', { downloaded, bytes, frame, reason: fault })
    return result(manifest.action === 'withdraw' ? 'withdrawn' : 'updated', { downloaded, bytes, frame })
  }

  function checkExpiry({ sequence, manifest }) {
    if (!(now() < manifest.expires)) throw new Error(`update ${sequence} has expired`)
  }

  /// Returns the new game's frame, or the old game's with the fault that brought it back.
  async function activate(next, step) {
    let save
    try {
      save = saveOf(checkRender(await host.hold(), playing.build.revision))
    } catch (error) {
      throw await resumeAfter(error)
    }

    const { previous } = state
    const old = { build: playing.build, save }
    const oldWith = status => ({ highest: highestFrom(next.build, status), active: old, previous })
    try {
      await persist(oldWith('trial'))
    } catch (error) {
      await persist(oldWith('seen')).catch(() => {}) // the failed write may have reached the disk
      throw await resumeAfter(error)
    }

    let frame
    try {
      await step('trial')
      frame = await present(next, save)
      await step('presented')
    } catch (error) {
      return { frame: await goBack(save, oldWith('failed')), fault: error?.message || 'the update failed' }
    }
    try {
      // The old game is safe to resume only until a withdrawal is confirmed. Offline recovery
      // after that point must never pick it as a fallback.
      const fallback = next.build.manifest.action === 'withdraw' ? null : old
      await persist({ highest: highestFrom(next.build), active: { build: next.build, save }, previous: fallback })
    } catch (error) {
      await goBack(save, oldWith('seen')) // storage failed, not the update
      throw error
    }

    playing = next
    try {
      await step('confirmed')
    } finally {
      await release()
    }
    return { frame }
  }

  /// Shows the old game again and records that before it runs. If it cannot be shown, the host stays
  /// held and only the next boot can recover.
  async function goBack(save, record) {
    const old = playing
    state = record
    playing = null
    let frame
    try {
      frame = await present(old, save)
    } catch (cause) {
      throw fatal(`could not return to game ${old.build.sequence}: ${cause.message}`, cause)
    }
    playing = old
    try {
      await persist(record)
    } catch (error) {
      throw await resumeAfter(error)
    }
    await release()
    return frame
  }

  /// Keeps the player's progress. Returns false for a frame that cannot be a save, such as one with a
  /// held press or one from a game that has since been replaced.
  async function save(frame) {
    if (!playing) throw new Error('start the game before saving it')
    checkFrame(frame)
    if (frame.revision !== playing.build.revision || !isSettled(frame)) return false
    if (!dirty && samePose(frame, state.active.save)) return true
    await persist({ ...state, active: { ...state.active, save: saveOf(frame) } })
    return true
  }

  return { boot, update, save, status }
}
