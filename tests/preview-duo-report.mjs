// The printable two-player report, from synthetic evidence. No game, screenshots or server.
// Usage: node --test tests/preview-duo-report.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { duoReport } from './duo-report.mjs'

const STEPS = ['opening', 'stun', 'original', 'restored', 'branch', 'returned']
const START = 'a'.repeat(64), FINISHED = 'b'.repeat(64), BRANCHED = 'c'.repeat(64)
const both = view => ({ native: view('native'), web: view('web') })

/** Briar collects `web` Motes in the original and Rowan collects `native` in the branch. */
function sample({ native = 21, web = 27 } = {}) {
  const world = (id, digest, rowan, briar, phase = 'collected') => ({ id, phase, digest, seats: { native: { bag: rowan }, web: { bag: briar } } })
  const start = id => world(id, START, 0, 0, 'stunned')
  const original = () => world('world-private', FINISHED, 0, web)
  const seats = (hashes, previous = hashes) => both(name => ({ world: 'world-private', hash: hashes[name], previousHash: previous[name] }))
  const stunned = { native: 1111, web: 2222 }, finished = { native: 3333, web: 4444 }, branched = { native: 5555, web: 6666 }
  const replay = (name, totalMs) => ({ file: name + '.png.rendcase', steps: 31, runs: 4000, totalMs, p95Ms: 0.0624 })
  return {
    browser: 'chromium 143.0', rend: null, fractara: null, serverBuild: 'stock',
    setupMs: 41200, shutdownMs: 730, freshMs: 2140, playMs: 1870, reloadMs: 415,
    screenshots: Object.fromEntries(STEPS.map(step => [step, both(name => `${step}-${name}.png`)])),
    cases: { original: both(name => replay('original-' + name, 200)), branch: both(name => replay('branch-' + name, 250)) },
    checkpoint: { ok: true, ms: 640, seats: seats(stunned),
      worlds: { active: 'original', original: start('world-private'), branch: null, checkpoint: start('image') } },
    restore: { ok: true, ms: 910, seats: seats(stunned, finished),
      worlds: { active: 'branch', matched: true, prefixMatched: true, originalUnchanged: true, original: original(), branch: start('branch'), checkpoint: start('image') } },
    changed: { ok: true, ms: 12, seats: seats(branched),
      worlds: { active: 'branch', matched: false, originalUnchanged: true, original: original(), branch: world('branch', BRANCHED, native, 0) } },
    returned: { ok: true, ms: 320, seats: seats(finished, branched),
      worlds: { active: 'original', originalUnchanged: true, original: original(), branch: null } },
  }
}
const edited = edit => { const summary = sample(); edit(summary); return summary }
const words = page => page.replace(/<style>.*?<\/style>/s, '').replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code)).replace(/\s+/g, ' ')
const section = (page, id) => page.match(new RegExp(`<section id="${id}".*?</section>`, 's'))[0]
const count = (text, part) => text.split(part).length - 1
const FAILED = 'This run did not prove the branch'

test('shows the six moments in order with both players and full-size links', () => {
  const page = duoReport(sample())
  const ids = [...page.matchAll(/<section id="([^"]+)" class="step/g)].map(m => m[1])
  assert.deepEqual(ids, STEPS)
  assert.deepEqual([...page.match(/<nav.*?<\/nav>/s)[0].matchAll(/href="#([^"]+)"/g)].map(m => m[1]), STEPS)
  for (const step of STEPS) {
    const part = section(page, step)
    for (const name of ['native', 'web']) assert.ok(part.includes(`<a href="${step}-${name}.png"><img src="${step}-${name}.png"`), step + name)
    assert.match(words(part), /Rowan in the native window .*Briar in the browser/)
    assert.ok(part.includes(['restored', 'branch'].includes(step) ? 'New branch' : 'Original hunt'), step)
  }
})

test('takes each bag from its own world', () => {
  for (const [native, web] of [[21, 27], [1204, 30]]) {
    const page = duoReport(sample({ native, web })), rowan = native.toLocaleString('en-US')
    assert.ok(words(section(page, 'original')).includes(`Rowan has 0 Motes and Briar has ${web}.`))
    assert.ok(words(section(page, 'branch')).includes(`Rowan has ${rowan} Motes and Briar has 0.`))
    assert.ok(words(section(page, 'returned')).includes(`Rowan has 0 Motes and Briar has ${web}.`))
    assert.ok(words(section(page, 'bags')).includes(`Rowan 0 ${rowan} 0 Briar ${web} 0 ${web}`))
  }
})

test('compares both screens and the server record on each side of the branch', () => {
  const page = duoReport(sample()), text = words(section(page, 'matches'))
  assert.ok(!page.includes(FAILED) && !page.includes('<mark>'))
  for (const row of ['Rowan’s screen 1111 1111 Same', 'Briar’s screen 2222 2222 Same', `Server record ${'a'.repeat(12)} ${'a'.repeat(12)} Same`,
    'Rowan’s screen 3333 3333 Same', 'Briar’s screen 4444 4444 Same', `Server record ${'b'.repeat(12)} ${'b'.repeat(12)} Same`]) {
    assert.ok(text.includes(row), row)
  }
  assert.ok(page.includes(`title="${START}"`))
})

test('any difference withdraws the claim and says what failed', () => {
  // The last digit of a digest is past the part that is shown.
  const start = /did not start as an exact copy/, kept = /original hunt was not the same after/
  const cases = [
    [s => s.restore.seats.native.hash++, start, 1],
    [s => s.restore.seats.web.hash++, start, 1],
    [s => (s.restore.worlds.branch.digest = START.slice(0, -1) + 'b'), start, 1],
    [s => (s.restore.worlds.matched = false), start, 0],
    [s => delete s.restore.worlds.prefixMatched, start, 0],
    [s => s.returned.seats.native.hash++, kept, 1],
    [s => s.returned.seats.web.hash++, kept, 1],
    [s => (s.returned.worlds.original.digest = BRANCHED), kept, 1],
    [s => (s.changed.worlds.original.digest = BRANCHED), kept, 0],
    [s => (s.returned.worlds.originalUnchanged = false), kept, 0],
    [s => delete s.changed.worlds.originalUnchanged, kept, 0],
    [s => s.returned.worlds.original.seats.web.bag++, kept, 0],
    [s => (s.checkpoint.worlds.checkpoint.phase = 'ready'), /was not stunned at the checkpoint/, 0],
    [s => (s.changed.worlds.branch.seats.web.bag = 5), /in Rowan’s bag alone/, 0],
    [s => (s.changed.worlds.original.seats.web.bag = s.returned.worlds.original.seats.web.bag = 0), /in Briar’s bag alone/, 0],
  ]
  for (const [edit, message, marks] of cases) {
    const page = duoReport(edited(edit)), text = words(page)
    assert.ok(text.includes(FAILED), String(edit))
    assert.match(text, message)
    assert.equal(count(page, '<li>'), 1, `${edit} has one fault`)
    assert.equal(count(page, '<mark>'), marks, String(edit))
    assert.doesNotMatch(text, /The original stays as it was/)
  }
})

test('keeps live waits apart from offline throughput', () => {
  const page = duoReport(sample()), timing = words(section(page, 'timing')), replay = section(page, 'replay')
  for (const phrase of ['The first launch took 41.2 s', 'fresh hunt was ready in 2.14 s and the branch in 910 ms', 'slowest saved case ran 16,000 times per second',
    'Moves in that fresh hunt 1.87 s', 'Save the checkpoint 640 ms', 'Return to the original 320 ms', 'Reload the game 415 ms', 'Shut down 730 ms',
    'built from unmodified Fractara source']) assert.ok(timing.includes(phrase), phrase)
  assert.match(words(replay), /Original hunt, Rowan 31 4,000 200 ms 20,000 62\.4 µs/)
  assert.match(words(replay), /New branch, Briar 31 4,000 250 ms 16,000 62\.4 µs/)
  assert.match(words(duoReport({ ...sample(), serverBuild: 'preview' })), /is a preview build/)
  assert.throws(() => duoReport({ ...sample(), serverBuild: 'other' }), /Unknown server build/)
})

test('prepared and back-to-back hunts have separate setup and whole-command medians', () => {
  const resets = [90, 75, 15, 65].flatMap(ms => [
    { prepared: true, setupMs: ms, playMs: 300, wallMs: 400 },
    { prepared: false, setupMs: ms + 2000, playMs: 350, wallMs: 2550 },
  ])
  const page = words(duoReport({ ...sample(), resets }))
  assert.match(page, /Prepared 4 70 ms 300 ms 400 ms/)
  assert.match(page, /Back-to-back 4 2.07 s 350 ms 2.55 s/)
})

test('a measured run includes the two real hosts and a separate contested attack', () => {
  const pace = { resolution: [390, 844], fps: 30, medianMs: 33, p95Ms: 34, maxMs: 51 }
  const timed = { ...sample(), ready: { hp: 236, ms: 850 }, pace: { web: pace, native: { ...pace, fps: 60, resolution: [2304, 1296] }, seconds: 8 },
    race: { winner: 'native', quantity: 27, kills: 1 }, rejoin: { restored: {} } }
  const page = words(duoReport(timed))
  assert.match(page, /Rowan · native window 2304 × 1296 60/)
  assert.match(page, /Briar · browser 390 × 844 30 33 ms 34 ms 51 ms/)
  assert.match(page, /recorded 1 kill and only Rowan collected the 27 Motes/)
  assert.match(page, /before the throw in 850 ms.*full health \(236 HP\)/)
})

test('links every case, its replay command and the raw report', () => {
  const page = duoReport(sample()), files = ['original-native', 'original-web', 'branch-native', 'branch-web'].map(name => name + '.png.rendcase')
  assert.deepEqual([...page.matchAll(/href="([^"]+)" download/g)].map(m => m[1]), files)
  assert.equal(page.match(/<pre><code>(.*?)<\/code>/s)[1], files.map(file => `./rend live replay ${file} --runs 10000`).join('\n'))
  assert.ok(page.includes('href="report.json"'))
})

test('keeps the exact image next to each case for offline verification', () => {
  for (const file of ['original-web.rendcase', 'branch-web.png.rendcase', 'original-native.png.rendcase']) {
    assert.throws(() => duoReport(edited(s => (s.cases.original.web.file = file))), /does not name its screenshot/)
  }
})

test('escapes text and refuses anything but a plain filename', () => {
  const hostile = `<script src="x">'&`
  const page = duoReport(edited(s => {
    s.browser = s.rend = s.checkpoint.worlds.checkpoint.phase = hostile
    s.returned.worlds.original.digest = hostile
  }))
  assert.doesNotMatch(page, /<script/)
  assert.ok(count(page, '&#60;script src=&#34;x&#34;&#62;&#39;&#38;') >= 3)
  for (const name of ['../a', '/a', 'a/b', 'a\\b', 'javascript:a', '', 'a"', 'a b', '-a', 'a$(b)', 'https://a.test/a']) {
    assert.throws(() => duoReport(edited(s => (s.screenshots.stun.web = name + '.png'))), /Unsafe evidence filename/, name)
    assert.throws(() => duoReport(edited(s => (s.cases.branch.web.file = name + '.rendcase'))), /Unsafe evidence filename/, name)
  }
  for (const file of ['a.svg', 'a.png\n', null]) {
    assert.throws(() => duoReport(edited(s => (s.screenshots.stun.web = file))), /Unsafe evidence filename/, String(file))
  }
})

test('stays local, readable and free of private or missing values', () => {
  const page = duoReport(sample()), links = [...page.matchAll(/(?:href|src)="([^"]*)"/g)].map(m => m[1])
  assert.doesNotMatch(page, /<script|<link|https?:|url\(|@import|private/)
  assert.ok(links.every(link => /^#?[\w.-]+$/.test(link)))
  for (const [, id] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(page.includes(`id="${id}"`), id)
  assert.doesNotMatch(words(page), /undefined|null|NaN|Infinity|[:;]/)
  assert.match(words(duoReport({ ...sample(), rend: '0123456789abcdef' })), /Rend 0123456789ab /)
})

test('fails on a missing measurement or fingerprint', () => {
  for (const edit of [s => delete s.freshMs, s => delete s.changed.worlds.branch.seats.native.bag, s => (s.cases.original.web.totalMs = 0)]) {
    assert.throws(() => duoReport(edited(edit)), /Missing number/)
  }
  const absent = edited(s => { delete s.checkpoint.seats.web.hash; delete s.restore.seats.web.hash })
  assert.throws(() => duoReport(absent), /Missing fingerprint for Briar’s screen/)
})
