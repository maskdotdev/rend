// Plays the installed game in the page and keeps it up to date. tools/ota/install.mjs copies this file
// to the root of the installed folder, so its imports start there. It runs by itself only on a page
// with #stage. Any other page can import `play`.

import { browserHost } from './platform/updates/browser.mjs'
import { httpSource } from './platform/updates/fetch.mjs'
import { openIndexed } from './platform/updates/indexed.mjs'
import { launch, parseSettings } from './platform/updates/settings.mjs'

/// Resolves with the session once the game is on screen. `interval` 0 checks for updates only on
/// `session.update()`.
export async function play({ canvas, paused = false, interval, onResult, onError, onClose, onFatal, transition } = {}) {
  const [config, vert, frag] = await Promise.all([
    read('/config.json').then(parseSettings), read('/shaders/stage.vert'), read('/shaders/stage.frag'),
  ])
  return launch({
    config, interval, onResult, onError, onClose, onFatal, transition,
    base: httpSource(new URL('/base', location.href).href),
    openStore: () => openIndexed('rend:' + config.key),
    openHost: handlers => browserHost({ canvas, vert, frag, paused, ...handlers }),
  })
}

async function read(path) {
  const response = await fetch(path, { cache: 'no-cache', redirect: 'error' })
  if (!response.ok) throw new Error(`${path} failed with HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

const UPDATE_FAILED = 'Update failed · progress kept'
const CURRENT = 'Up to date'

/// A short name for what changed, or null when a poll found nothing worth saying.
function describe({ outcome, downloaded }) {
  switch (outcome) {
    case 'installed':
    case 'booted': return 'Ready'
    case 'recovered': return 'Last good version restored'
    case 'withdrawn': return 'Rollback · progress kept'
    case 'rolled-back':
    case 'blocked': return UPDATE_FAILED // the same bad release, met again
    case 'updated':
      if (downloaded.includes('game')) return 'Game updated'
      if (downloaded.includes('lake') || downloaded.includes('atlas')) return 'New artwork'
      return downloaded.includes('material') ? 'New lighting' : 'Updated'
    default: return null
  }
}

/// The modules throw plain errors, so their wording is the only thing to go by.
function diagnose({ message }) {
  if (/Could not (read|save|remove) /.test(message)) return { text: 'Storage error', passing: false }
  if (/could not be fetched|timed out|interrupted|failed with HTTP/.test(message)) {
    return { text: 'Updates offline', passing: true }
  }
  return { text: 'Update refused', passing: true }
}

async function run(canvas) {
  const [release, status, check, failure] = ['#release', '#status', '#check', '#failure']
    .map(selector => document.querySelector(selector))
  let session
  let passing = false // the message is a failure that the next good check disproves

  /// Unchanged text is left alone, so polling neither flickers nor repeats itself to a screen reader.
  function say(text, { problem = false, detail = '' } = {}) {
    if (status.textContent !== text) status.textContent = text
    status.classList.toggle('problem', problem)
    status.title = detail
    passing = false
  }

  function onResult(result) {
    release.textContent = 'Release ' + result.sequence
    release.dataset.sequence = result.sequence
    release.dataset.revision = result.revision
    const text = describe(result)
    if (text) say(text, { problem: text === UPDATE_FAILED, detail: result.reason })
    else if (passing) say(CURRENT)
  }

  function onError(error) {
    if (error.fatal) return // onFatal owns the error panel
    console.warn('wispwake:', error)
    const found = diagnose(error)
    say(found.text, { problem: true, detail: error.message })
    passing = found.passing
  }

  function onFatal(error) {
    console.error('wispwake:', error)
    canvas.hidden = true
    document.querySelector('#bar').hidden = true
    if (error.fatal) failure.querySelector('h1').textContent = 'Wispwake needs to restart'
    failure.querySelector('p').textContent = error.message
    failure.hidden = false
  }

  // Keeps the page for offline play. It neither delays the game nor needs it to start.
  prepareOffline().catch(error => console.error('wispwake: offline play is unavailable.', error))

  try {
    const paused = new URLSearchParams(location.search).get('paused') === '1' // only a new game heeds it
    session = await play({ canvas, paused, onResult, onError, onFatal })
  } catch (error) {
    return onFatal(error)
  }

  check.disabled = false
  check.addEventListener('mousedown', event => event.preventDefault()) // the game keeps the keyboard
  check.addEventListener('click', async () => {
    if (check.ariaDisabled === 'true') return // disabling it outright would drop the keyboard focus
    check.ariaDisabled = 'true'
    try {
      const { outcome } = await session.update()
      if (outcome === 'current') say(CURRENT)
    } catch (error) {
      onError(error)
    } finally {
      check.ariaDisabled = 'false'
    }
  })
}

async function prepareOffline() {
  if (!navigator.serviceWorker) throw new Error('This browser has no service workers.')
  await navigator.serviceWorker.register('/sw.js')
}

const stage = globalThis.document?.querySelector('#stage')
if (stage) run(stage)
