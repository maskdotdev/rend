import { watch } from 'node:fs'
import { join } from 'node:path'
import { createBuilder, buildDesktop } from './build.mjs'
import { drive } from './commands.mjs'
import { replay } from './replay.mjs'
import { openBrowser, openDesktop } from './targets.mjs'

const elapsed = start => Math.round(performance.now() - start)
const detail = error => String(error?.message ?? error).slice(0, 4096)

// A manifest is ready only once the connected hosts have actually drawn it.
// Calls, file changes and joining clients all use the same queue. HTTP fetches
// and acknowledgements run independently so they can finish a pending request.
export function preview({ root, dir, targets, paused, url }) {
  const native = targets.includes('native')
  const build = createBuilder({ root, dir, native })
  const clients = new Map()
  const watchers = []
  let active, buildMs, presentMs, error = null
  let serial = Promise.resolve(), queued = false, closed = false, debounce
  const connected = () => [...clients.values()].filter(t => !t.closed)
  const status = () => ({
    ok: true, url, targets, paused, revision: active?.revision,
    clients: connected().map(t => t.latest).filter(Boolean), buildMs, presentMs, error,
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
      if (t.name !== 'native') t.send({ type: 'notice', error: message })
    }
  }

  async function present(next) {
    const hosts = connected().filter(t => t.latest?.revision !== next.revision)
    const outcomes = await Promise.allSettled(hosts.map(t => t.request('load', next)))
    const failures = []
    outcomes.forEach((result, i) => {
      if (result.status === 'rejected' && !hosts[i].closed) failures.push(hosts[i].name + ' — ' + detail(result.reason))
    })
    if (!failures.length) return
    // A shader can compile on one GPU and fail on the other. Roll back any
    // host which already switched, including a late or missing acknowledgement.
    if (active) {
      await Promise.all(hosts.map(async t => {
        if (t.closed || t.latest?.revision === active.revision) return
        try { await t.request('load', active) }
        catch (e) { failures.push(t.name + ' could not restore the previous version — ' + detail(e)) }
      }))
    }
    throw new Error(failures.join('\n'))
  }

  async function reload() {
    const began = performance.now()
    try {
      let next
      while (!closed) {
        try { next = await build(); break }
        catch (e) { if (e.code !== 'STALE_BUILD') throw e }
      }
      if (closed) return
      if (next.game !== active?.game) await replay(join(dir, next.game + '.wasm'))
      buildMs = elapsed(began)
      const built = performance.now()
      await present(next)
      presentMs = elapsed(built)
      active = next
      if (error) notice(null)
    } catch (e) {
      if (!active) throw e
      notice(detail(e))
    }
    return status()
  }

  function changed() {
    clearTimeout(debounce)
    debounce = setTimeout(() => {
      if (queued || closed) return
      queued = true
      enqueue(() => { queued = false; return reload() }).catch(e => console.error(detail(e)))
    }, 45)
  }

  function observe(path, pattern, recursive = false) {
    const watcher = watch(join(root, path), { recursive }, (_, name) => {
      if (!name || pattern.test(name)) changed()
    })
    watcher.on('error', e => notice('File watcher stopped. Use ./rend live reload. ' + detail(e)))
    watchers.push(watcher)
  }

  return {
    status,
    async start() {
      if (native) {
        const binary = await buildDesktop({ root, dir })
        const desktop = await openDesktop(binary, dir, paused)
        if (closed) { desktop.close(); return }
        clients.set(desktop.key, desktop)
      }
      for (const tree of ['engine', 'examples/wispwake']) {
        observe(tree, /^package\.blood$/)
        observe(tree + '/src', /^(?!.*_tests\.blood$).*\.(blood|c|h|m)$/, true)
      }
      observe('.', /^(workspace\.blood|package\.lock)$/)
      observe('engine/shaders', /^stage\.(frag|vert)$/)
      observe('examples/wispwake/assets', /^(lake\.png|atlas\.png|material\.json)$/)
      const result = await enqueue(reload)
      if (native && !result?.clients.some(t => t.name === 'native')) throw new Error('Native window closed during startup.')
      return result
    },

    join(response) {
      const tab = openBrowser(response)
      const names = new Set(connected().map(t => t.name))
      for (let i = 2; names.has(tab.name); i++) tab.name = 'web-' + i
      response.once('close', () => clients.delete(tab.key))
      enqueue(async () => {
        if (tab.closed) return
        clients.set(tab.key, tab)
        await tab.request('load', active)
        if (error) tab.send({ type: 'notice', error })
      }).catch(e => { if (!tab.closed) notice(tab.name + ' — ' + detail(e)) })
    },

    receive(key, receipt) {
      const target = clients.get(key)
      if (!target || target.name === 'native' || !receipt) return false
      target.receive(receipt)
      return true
    },

    request(body) {
      if (body.op === 'status') return status()
      if (body.op === 'reload') return enqueue(reload)
      if (!['all', 'native', 'web'].includes(body.target)) throw new Error('Unknown target.')
      return enqueue(async () => {
        const result = await drive(body, connected(), dir, active)
        if (result.ok && body.target === 'all') paused = result.frames.every(frame => frame.paused)
        return result
      })
    },

    close() {
      closed = true
      clearTimeout(debounce)
      for (const w of watchers) w.close()
      for (const t of connected()) {
        if (t.name !== 'native') t.send({ type: 'stop' })
        t.close()
      }
    },
  }
}
