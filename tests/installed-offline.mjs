// Plays the installed web game, updates it, then takes both servers away and plays it again.
// The caller brings a launched Playwright browser and a prepared lab whose feed offers aurora.
// Neither origin may be running yet. The page keeps its own policy: nothing here bypasses it.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { sha256 } from '../platform/updates/manifest.mjs'
import { inspect, origins } from '../tools/ota/project.mjs'
import { serveFeed, serveShell } from '../tools/ota/serve.mjs'

const WAIT = 20_000
const REWARD = 100 // aurora changes art, not rules
const SCORE = 2, NEXT = 9 // checkpoint words
const KEYS = { 1: 'a', 2: 'd' } // by the spirit to tap

/// Returns what was seen, ready for JSON. `folder` takes two screenshots, or null for none.
export async function offline({ browser, dir, sequence, folder = null }) {
  const { url, feed } = await origins(dir)
  const { manifest } = await inspect(dir)
  assert.equal(manifest.sequence, sequence, 'publish aurora before this check')
  const head = await readFile(join(dir, 'publisher/public/head.json'))
  const release = { sequence: String(sequence), revision: (await sha256(head)).slice(0, 16) }
  const { key } = JSON.parse(await readFile(join(dir, 'installed/web/config.json'), 'utf8'))

  const servers = []
  const problems = []
  const screenshots = []
  let context, page
  let down = false

  /// With the feed gone, a failed check is reported by the shell and by the browser itself.
  function expected(message) {
    const text = message.text()
    if (!down) return false
    return /^wispwake: .*head\.json (could not be fetched|was interrupted)/.test(text) ||
      `${message.location().url} ${text}`.includes(`${feed}/head.json`)
  }

  /// Polls from here, because the page's policy forbids the eval behind Playwright's waitForFunction.
  async function until(what, probe) {
    const limit = performance.now() + WAIT
    for (;;) {
      const found = await probe()
      assert.deepEqual(problems, [], `The page reported errors before ${what}`)
      if (found) return found
      if (performance.now() > limit) assert.fail(`No ${what} within ${WAIT} ms. ${JSON.stringify(await screen())}`)
      await sleep(50)
    }
  }

  const screen = () => page.evaluate(() => {
    const [release, status, check] = ['release', 'status', 'check'].map(id => document.getElementById(id))
    return {
      release: { ...release.dataset }, status: status.textContent, detail: status.title,
      ready: !check.disabled,
      checked: check.getAttribute('aria-disabled') === 'false', // absent until a manual check has ended
    }
  })

  const boot = () => until('running game', async () => {
    const seen = await screen()
    return seen.ready && seen
  })

  /// Presses the button on a freshly loaded page and waits for that check, not a poll, to end.
  async function check() {
    assert.equal((await screen()).checked, false)
    await page.locator('#check').click()
    return until('finished check', async () => {
      const seen = await screen()
      return seen.checked && seen
    })
  }

  /// Reads the installed game's record beside the running game. It never creates or changes the store.
  async function stored() {
    const text = await page.evaluate(name => new Promise((resolve, reject) => {
      const opening = indexedDB.open(name)
      opening.onupgradeneeded = () => opening.transaction.abort() // there is no such store
      opening.onerror = () => reject(opening.error)
      opening.onsuccess = () => {
        const database = opening.result
        const reading = database.transaction('files').objectStore('files').get('state.json')
        reading.onsuccess = () => resolve(new TextDecoder().decode(reading.result))
        reading.onerror = () => reject(reading.error)
        database.close() // once the read is done
      }
    }), 'rend:' + key)
    const { highest, active } = JSON.parse(text)
    assert.equal(active.head, head.toString(), 'The store does not hold the served release')
    assert.deepEqual([highest.sequence, highest.status], [sequence, 'seen'])
    return active.save
  }

  /// Plays the right note on the keyboard. The game is paused, so nothing else changes the save.
  async function play() {
    const before = await stored()
    await page.keyboard.press(KEYS[before.state[NEXT]])
    const score = before.state[SCORE] + REWARD
    return until(`saved score of ${score}`, async () => {
      const save = await stored()
      return save.state[SCORE] === score && save
    })
  }

  async function shoot(name) {
    // Playwright inserts an inline stylesheet for a WebKit screenshot. That would
    // deliberately trip the page's CSP. Game captures come directly from GL on both.
    if (!folder || browser.browserType().name() === 'webkit') return
    const path = join(folder, `installed-${browser.browserType().name()}-${name}.png`)
    // Hiding the caret would add an inline style, which the page's policy reports as an error.
    await page.screenshot({ path, caret: 'initial' })
    screenshots.push(basename(path))
  }

  try {
    if (folder) await mkdir(folder, { recursive: true })
    servers.push(await serveFeed(join(dir, 'publisher/public'), { port: Number(new URL(feed).port) }))
    servers.push(await serveShell(join(dir, 'installed/web'), { port: Number(new URL(url).port), feed }))
    context = await browser.newContext({ viewport: { width: 960, height: 600 } })
    page = await context.newPage()
    page.on('pageerror', error => problems.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error' && !expected(message)) problems.push(message.text())
    })

    await page.goto(url + '/?paused=1')
    await boot()
    const updated = await check()
    assert.deepEqual(updated.release, release)
    assert.match(updated.status, /^(New artwork|Up to date)$/) // a poll may have installed it first
    const saved = await play()
    await until('active service worker', () => page.evaluate(async () => {
      const registration = await navigator.serviceWorker?.getRegistration()
      return registration?.active?.state === 'activated'
    }))
    await shoot('online')

    down = true
    await Promise.all(servers.map(server => server.close()))
    for (const origin of [url, feed]) {
      await assert.rejects(fetch(origin), ({ cause }) => {
        assert.equal(cause?.code, 'ECONNREFUSED', `${origin} still answers`)
        return true
      })
    }

    await page.reload()
    const restarted = await boot()
    assert.deepEqual(restarted.release, release)
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), url + '/sw.js')
    assert.deepEqual(await stored(), saved)
    const refused = await check()
    assert.equal(refused.status, 'Updates offline')
    assert.match(refused.detail, /^head\.json could not be fetched/)
    assert.ok(await page.locator('#status').isVisible())
    assert.deepEqual(refused.release, release)
    // An offline boot writes nothing. Only a game that restored the save can add to its score.
    const played = await play()
    await shoot('offline')
    assert.deepEqual(problems, [])

    return {
      browser: `${browser.browserType().name()} ${browser.version()}`,
      release: { sequence, revision: release.revision },
      online: { status: updated.status, score: saved.state[SCORE] },
      offline: { status: refused.status, detail: refused.detail, score: played.state[SCORE] },
      screenshots,
    }
  } finally {
    await Promise.allSettled([context?.close(), ...servers.map(server => server.close())])
  }
}
