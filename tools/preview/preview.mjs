import { watch } from 'node:fs'
import { dirname, join } from 'node:path'
import { createBuilder, buildDesktop } from './build.mjs'
import { gameProfile } from './game-profile.mjs'
import { drive } from './commands.mjs'
import { createPruner } from './objects.mjs'
import { replay } from './replay.mjs'
import { openBrowser, openDesktop, windowsCommand } from './targets.mjs'

const elapsed = start => Math.round(performance.now() - start)
const detail = error => String(error?.message ?? error).slice(0, 4096)
const SAVE_DELAY = 16

// A manifest is ready only once the connected hosts have actually drawn it.
// Calls, file changes and joining clients all use the same queue. HTTP fetches
// and acknowledgements run independently so they can finish a pending request.
export function preview({ root, dir, targets, paused, url, game = 'wispwake', duo = false }) {
  const profile = gameProfile(game)
  let driver, opening, closing
  const native = targets.includes('native')
  const windows = targets.includes('windows')
  const phones = targets.filter(name => name === 'ios' || name === 'android')
  const apps = targets.filter(name => name !== 'web')
  const build = createBuilder({ root, dir, game, native, interpreter: windows || phones.length > 0 })
  const prune = createPruner(dir)
  let devices, reloadSeq = 0
  const clients = new Map()
  const uncertain = new WeakSet()
  const watchers = []
  let active, submitted, buildMs, presentMs, timing, error = null
  let serial = Promise.resolve(), queued = false, closed = false, debounce
  const connected = () => [...clients.values()].filter(t => !t.closed)
  const status = () => ({
    ok: true, url, targets, game, ...(duo && { duo }), paused, reloadSeq, revision: active?.revision,
    clients: connected().map(t => t.latest).filter(Boolean), buildMs, presentMs, timing, error,
  })

  function enqueue(work) {
    const result = serial.then(() => {
      if (closed) throw new Error('Preview stopped.')
      return work()
    })
    serial = result.catch(() => {})
    return result
  }

  function notice(message) {
    error = message
    if (message) console.error(message)
    for (const t of connected()) {
      if (t.name.startsWith('web')) t.send({ type: 'notice', error: message })
    }
  }

  // Until a host confirms a load, it may show either revision.
  async function load(target, manifest) {
    uncertain.add(target)
    const frame = await target.request('load', manifest)
    uncertain.delete(target)
    return frame
  }

  // A page clears its notice after any load, even if the last edit is still broken.
  async function loadAndNotify(target, manifest) {
    const frame = await load(target, manifest)
    if (error && target.name.startsWith('web')) target.send({ type: 'notice', error })
    return frame
  }

  async function present(next, sample) {
    const hosts = connected().filter(t => uncertain.has(t) || t.latest?.revision !== next.revision)
    const outcomes = await Promise.allSettled(hosts.map(async t => {
      const start = performance.now()
      await load(t, next)
      sample[t.name + 'PresentMs'] = elapsed(start)
    }))
    const failures = []
    outcomes.forEach((result, i) => {
      if (result.status === 'rejected' && !hosts[i].closed) failures.push(hosts[i].name + ' — ' + detail(result.reason))
    })
    if (!failures.length) return
    // A shader can compile on one GPU and fail on the other. Roll back any
    // host which already switched, including a late or missing acknowledgement.
    if (active) {
      await Promise.all(hosts.map(async t => {
        if (t.closed) return
        try {
          await load(t, active)
        } catch (e) {
          failures.push(t.name + ' could not restore the previous version — ' + detail(e))
        }
      }))
    }
    throw new Error(failures.join('\n'))
  }

  async function reload() {
    const began = performance.now()
    const sample = {}
    try {
      let next
      while (!closed) {
        try { next = await build(sample); break }
        catch (e) { if (e.code !== 'STALE_BUILD') throw e }
      }
      if (closed) return
      submitted = next
      if (next.game !== active?.game) {
        const check = performance.now()
        await replay(join(dir, next.game + '.wasm'), undefined, game)
        sample.checkMs = elapsed(check)
      }
      const built = performance.now()
      await present(next, sample)
      if (active?.revision !== next.revision) {
        buildMs = Math.round(built - began)
        presentMs = elapsed(built)
        timing = sample
      }
      active = next
      if (error) notice(null)
    } catch (e) {
      if (!active) throw e
      notice(detail(e))
    }
    // A host that never confirmed the active revision may still need an older one.
    const settled = connected().every(t => !uncertain.has(t) && t.latest?.revision === active.revision)
    if (settled && !closed) prune([active, submitted, ...(driver?.neededBuilds?.() ?? [])])
    reloadSeq++
    return status()
  }

  function changed() {
    clearTimeout(debounce)
    debounce = setTimeout(() => {
      if (queued || closed) return
      queued = true
      enqueue(() => { queued = false; return reload() }).catch(e => console.error(detail(e)))
    }, SAVE_DELAY)
  }

  function observe(path, pattern, recursive = false) {
    const watcher = watch(join(root, path), { recursive }, (_, name) => {
      if (!name || pattern.test(name)) changed()
    })
    watcher.on('error', e => notice('File watcher stopped. Use ./rend live reload. ' + detail(e)))
    watchers.push(watcher)
  }

  async function openApp(name) {
    if (!apps.includes(name)) throw new Error('This preview was started without a ' + name + ' window.')
    for (const target of clients.values()) {
      if (target.name !== name) continue
      if (!target.closed) return status()
      clients.delete(target.key)
    }
    let app
    if (name === 'native') {
      const binary = await buildDesktop({ root, dir })
      if (closed) return
      app = await openDesktop(binary, dir, paused)
    } else if (name === 'windows') {
      const { binary, args } = await windowsCommand(root)
      if (closed) return
      app = await openDesktop(binary, dir, paused, { name, args })
    } else {
      const { openMobile } = await import('./mobile.mjs')
      app = await openMobile(name, devices.get(name), dir, paused)
    }
    if (closed) { app.close(); return }
    clients.set(app.key, app)
    driver?.attach(app)
    // Reopening a closed window must not rebuild the game or reset other clients.
    if (active) {
      try { await app.request('load', active) }
      catch (error) { app.close(); throw error }
    }
    return status()
  }

  // Clients and watchers close at once. The result settles after the driver has
  // cleaned up, even if it was still being prepared.
  async function shutdown() {
    closed = true
    const cleanup = driver?.close() ?? opening?.then(late => late.close(), () => {})
    clearTimeout(debounce)
    for (const w of watchers) w.close()
    for (const t of connected()) {
      if (t.name.startsWith('web')) t.send({ type: 'stop' })
      t.close()
    }
    await cleanup
  }

  return {
    status,
    start: () => enqueue(async () => {
      if (duo && (game !== 'fractara' || !native || !targets.includes('web') || targets.length !== 2)) {
        throw new Error('A two-player hunt needs Fractara on native and web.')
      }
      if (game === 'fractara') {
        if (phones.length || windows) throw new Error('Fractara currently runs on native and web.')
        opening = import('../../examples/fractara/preview.mjs').then(({ prepare }) => prepare({ root, enqueue, load: loadAndNotify, duo }))
        driver = await opening
        if (closed) return
      }
      if (windows) await windowsCommand(root) // Fail before slower builds and device setup.
      if (phones.length) {
        const { prepareDevices } = await import('./devices.mjs')
        devices = await prepareDevices(root, phones)
      }
      for (const name of apps) {
        if (closed) return
        await openApp(name)
      }
      if (closed) return
      for (const tree of profile.trees) {
        observe(dirname(tree), /^package\.blood$/)
        observe(tree, /^(?!.*_tests\.blood$).*\.(blood|c|h|m)$/, true)
      }
      observe('.', /^(workspace\.blood|package\.lock)$/)
      observe(dirname(profile.vert), /^stage\.(frag|vert)$/)
      for (const folder of new Set([dirname(profile.material), dirname(profile.atlas)])) {
        observe(folder, /^(lake\.png|scrub\.png|atlas\.png|material\.json)$/)
      }
      const result = await reload()
      for (const name of apps) {
        if (!result?.clients.some(t => t.name === name)) throw new Error(name + ' window closed during startup.')
      }
      return result
    }),

    join(response) {
      const tab = openBrowser(response)
      response.once('close', () => clients.delete(tab.key))
      enqueue(async () => {
        if (tab.closed) return
        // Reopening the duo link transfers the one web seat to that tab.
        if (duo) {
          const prior = connected().find(t => t.name === 'web')
          if (prior) {
            prior.send({ type: 'stop' })
            prior.close()
            clients.delete(prior.key)
          }
        }
        const names = new Set(connected().map(t => t.name))
        for (let i = 2; names.has(tab.name); i++) tab.name = 'web-' + i
        clients.set(tab.key, tab)
        driver?.attach(tab)
        await loadAndNotify(tab, { ...active, paused })
      }).catch(e => { if (!tab.closed) notice(tab.name + ' — ' + detail(e)) })
    },

    receive(key, receipt) {
      const target = clients.get(key)
      if (!target?.name.startsWith('web') || !receipt) return false
      target.receive(receipt)
      return true
    },

    request(body) {
      if (body.op === 'status') return status()
      if (body.op === 'reload') return enqueue(reload)
      if (['worlds', 'checkpoint', 'branch', 'return'].includes(body.op)) {
        if (!driver?.world) throw new Error('Start ./rend dev --duo --restart first.')
        return enqueue(() => driver.world(body.op, active))
      }
      if (body.op === 'reopen') return enqueue(() => openApp(body.target))
      if (!['all', 'native', 'web', 'ios', 'android', 'windows'].includes(body.target)) throw new Error('Unknown target.')
      return enqueue(async () => {
        if (body.op === 'encounter' || body.op === 'redeliver') {
          if (!driver) throw new Error('Start ./rend dev --game fractara --restart first.')
          return driver.inspect(body.target, body.op === 'redeliver')
        }
        const hosts = connected()
        if (body.op === 'save') {
          if (!driver) throw new Error('Start ./rend dev --game fractara --restart first.')
          const result = await drive({ op: 'capture', target: body.target }, hosts, dir, active)
          if (!result.ok) return result
          const cases = await driver.save({ frames: result.frames, manifest: active, dir,
            bag: body.bag, fromReset: body.fromReset })
          return { ok: true, cases }
        }
        if (!hosts.length && body.target === 'all' && body.op === 'pause' && body.expected === undefined) {
          paused = true
          return { ok: true, frames: [] }
        }
        const result = await drive(body, hosts, dir, active)
        if (result.ok && body.target === 'all') paused = result.frames.every(frame => frame.paused)
        return result
      })
    },

    close: () => closing ??= shutdown(),
  }
}
