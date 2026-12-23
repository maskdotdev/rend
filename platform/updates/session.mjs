// Runs an installed game: boots it, polls for updates, saves progress and closes it.
// Shared by the browser and the native supervisor, which own the window and the messages.
//
// Three queues keep everything in order.
// `work` runs boots and updates one at a time.
// `access` hands out the updater, which serves one caller at a time. A save takes one turn. An update
// gives its turn up during each download and then queues for another, so a slow feed never delays a save.
// `play` hands out the game. A scripted call takes one turn. An update takes its turn only when it holds
// the game, so a slow download never delays play. That turn lasts until the update ends.
// An update may wait for `play` during its turn in `access`. Nothing in `play` waits for `access`, so the
// two cannot block each other.

import { updater } from './updater.mjs'

const HELD_CONTROL = 4, HELD_POINTER = 5, SUSPENDED = 10 // checkpoint words
const KEEP_MODE = 2
const MAX_BACKOFF = 60_000
const MAX_INTERVAL = 0x7fffffff // a longer timer fires at once

/// `interval` is the pause between polls in milliseconds, or 0 to update only on request.
///
/// `onResult(result)` gets every boot and requested update. A poll reports only news: a result that
/// repeats the last one, such as `current`, stays silent until something changes or fails.
/// `onError(error)` gets failures that no caller sees, once until that kind of work succeeds again.
/// `onFatal(error)` runs once if an update leaves no game running, after the session has closed the host
/// and the store. A caller waiting for an update or a call gets that error too. If the boot fails, only
/// the caller of `start` hears of it.
export function session({
  store, host, key, profile, base, source, transition, now,
  interval = 2000, onResult = () => {}, onError = () => {}, onFatal = onError,
}) {
  if (!Number.isInteger(interval) || interval < 0 || interval > MAX_INTERVAL) throw new Error('invalid update interval')

  const work = serial()
  const access = serial()
  const play = serial()
  let interrupt = null // how to give up the one download under way
  const reported = new Map() // the last error message of each kind of background work

  let starting = false
  let booted = false
  let closing = null // what close() returns
  let fatal = null // the error that closed the session, if one did
  let finished = false // the host has closed, so no more progress can arrive

  let leave = null // ends the running boot or update's turn with the updater
  let turn = null // the running boot or update's claim on the game
  let held = false // the update holds the game, so a device frame arriving now is an old one
  let live = '' // the revision on screen, which may still be on trial

  let pending = null // the newest progress that is not saved yet
  let noted = 0 // counts changes of `pending`
  let saving = false // a save is queued

  let timer
  let failures = 0 // updates failed in a row
  let told = '' // the last result reported

  const core = updater({
    store, key, profile, base, transition, now,
    host: {
      async hold() {
        await turn.take()
        const frame = await host.hold()
        held = true
        note(frame) // newer than any input, and what a failed update goes back to
        return frame
      },
      async install(bundle, save) {
        await turn.take()
        held = true
        const frame = await host.install(bundle, save)
        live = bundle.revision
        return frame
      },
      async release() {
        held = false // input may arrive before the host answers
        await host.release()
      },
      call: request => host.call(request),
    },
    source: {
      head: () => download(options => source.head(options)),
      object: (hash, size) => download(options => source.object(hash, size, options)),
    },
  })

  /// Queues a boot or update. Once it has the game it keeps it to the end, however that comes.
  function run(job, takeNow = false) {
    const over = Promise.withResolvers()
    let taken
    const claim = {
      take: () => taken ??= new Promise(resolve => {
        play(() => {
          resolve()
          return over.promise
        })
      }),
    }
    if (takeNow) claim.take()
    return work(async () => {
      leave = await enter()
      turn = claim
      try {
        return await job()
      } catch (error) {
        if (error?.fatal) abandon(error)
        throw error
      } finally {
        over.resolve()
        leave()
      }
    })
  }

  /// Waits for a turn with the updater. Resolves with the function that ends it.
  function enter() {
    return new Promise(begin => {
      access(() => new Promise(end => begin(end)))
    })
  }

  /// Closes the session, because no game runs any more. `shut` waits for the job that calls this, so
  /// this must not wait for `shut`.
  function abandon(error) {
    if (held) pending = null // the record of the interrupted trial has it
    if (closing) return // the player or the shell is leaving anyway
    fatal = error
    closing = shut()
    closing.catch(complain).then(() => {
      if (booted) onFatal(error)
    }).catch(complain)
  }

  /// Lets saves in while the update waits for the feed. However the download ends, the update goes on
  /// only once it has the updater back, after every save queued before that. The updater must download
  /// one thing at a time.
  /// `close` can end a stalled download. It aborts the signal given to the source, but does not wait for
  /// the source to honor it. Whatever still arrives is ignored.
  async function download(get) {
    checkOpen()
    if (interrupt) throw new Error('an update must finish one download before starting another')
    const controller = new AbortController()
    const stop = Promise.withResolvers()
    interrupt = error => {
      stop.reject(error) // first, so the source's own error cannot replace it
      controller.abort(error)
    }
    leave()
    try {
      return await Promise.race([get({ signal: controller.signal }), stop.promise])
    } finally {
      leave = await enter()
      interrupt = null
    }
  }

  function checkOpen() {
    if (closing) throw fatal ?? new Error('session is closed')
  }

  function checkBooted() {
    checkOpen()
    if (!booted) throw new Error('session has not started')
  }

  // Updates

  function check(requested) {
    return run(async () => {
      checkBooted()
      clearTimeout(timer)
      try {
        const result = await core.update()
        failures = 0
        reported.delete('update')
        tell(result, requested)
        return result
      } catch (error) {
        failures++
        told = '' // the next success is news
        throw error
      } finally {
        schedule()
        saveSoon() // an earlier save may have failed
      }
    })
  }

  /// Only one timer or one check exists at a time, so polls cannot pile up.
  function schedule() {
    clearTimeout(timer)
    if (!interval || !booted || closing) return
    const delay = Math.max(interval, Math.min(interval * 2 ** failures, MAX_BACKOFF))
    timer = setTimeout(() => {
      check(false).catch(error => {
        if (!closing) report('update', error)
      })
    }, delay)
  }

  function tell(result, always) {
    const news = [result.outcome, result.sequence, result.highWater].join(' ')
    if (!always && news === told) return
    told = news
    try {
      onResult(result)
    } catch (error) {
      complain(error) // the result stands
    }
  }

  function report(kind, error) {
    const message = String(error?.message ?? error)
    if (reported.get(kind) === message) return
    reported.set(kind, message)
    complain(error)
  }

  function complain(error) {
    try {
      onError(error)
    } catch {
      // Nobody is left to tell, and the game must go on.
    }
  }

  // Progress

  /// Keeps `frame` for the next save if the game could be restored from it. The command word does not
  /// matter: Wispwake reports the answer just given there, not a request in flight.
  function note(frame) {
    const { revision, state } = frame
    if (finished || revision !== live) return
    if (state[HELD_CONTROL] || state[HELD_POINTER] || state[SUSPENDED]) return
    pending = frame
    noted++
    saveSoon()
  }

  function saveSoon() {
    if (saving || !pending) return
    saving = true
    access(() => {
      saving = false // from here on, newer progress needs another save
      return save()
    }).catch(error => report('save', error))
  }

  /// Runs in `access`, so the active revision cannot change meanwhile. After a failure the frame waits
  /// for the next attempt, unless newer progress replaces it.
  async function save() {
    const frame = pending
    if (!frame) return
    if (frame.revision === core.status().revision) await core.save(frame)
    if (pending === frame) pending = null
    reported.delete('save')
  }

  async function shut() {
    clearTimeout(timer)
    interrupt?.(new Error('session is closed'))
    await play(() => {})
    await work(() => {})
    await access(() => {})
    try {
      await host.close()
    } finally {
      finished = true
      await access(save).catch(error => report('save', error))
      await store.close()
    }
  }

  return {
    /// Boots the installed game. After a failure it may be called again.
    async start() {
      checkOpen()
      if (starting || booted) throw new Error('session has already started')
      starting = true
      try {
        // Taking the game now makes calls wait for the boot.
        return await run(async () => {
          checkOpen()
          const result = await core.boot()
          booted = true
          tell(result, true)
          return result
        }, true)
      } finally {
        starting = false
        schedule()
      }
    },

    /// Checks the source now, after any work already queued. Failures go to the caller.
    async update() {
      return check(true)
    },

    /// Plays for a script. Waits while an update holds the game, but not while it downloads.
    async call(request) {
      return play(async () => {
        checkBooted()
        const before = noted
        const frame = await host.call(request)
        // Input that arrived during the call may be newer than this reply.
        const played = request.ticks || request.op || request.paused !== KEEP_MODE
        if (played && noted === before) note(frame)
        return frame
      })
    },

    /// Takes a frame that the host reported for device input. It is saved soon, never awaited here.
    input(frame) {
      if (!held) note(frame)
    },

    status: () => ({ ...core.status(), unsaved: pending !== null }),

    /// Waits for the calls requested so far, then saves the latest progress. Rejects if that fails.
    /// An update can delay this while it works, but not while it downloads.
    async flush() {
      checkOpen()
      await play(() => {})
      await access(save)
    },

    /// Abandons downloads, finishes an activation under way, saves, then closes the host and the store.
    async close() {
      return closing ??= shut()
    },
  }
}

/// Returns a function that runs jobs one at a time, in order. A failed job does not stop the next.
function serial() {
  let last = Promise.resolve()
  return job => {
    const result = last.then(job)
    last = result.catch(() => {})
    return result
  }
}
