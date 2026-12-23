// The printable encounter report, from synthetic evidence. No game, screenshots or server.
// Usage: node --test tests/preview-encounter-report.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { encounterReport } from './encounter-report.mjs'

const both = view => ({ native: view('native'), web: view('web') })
const MAIN_STEPS = ['ready', 'chooser', 'stunned', 'dropped', 'pickup', 'duplicate', 'reopened']

function sample({ native = 21, web = 23, shown = 2 * web } = {}) {
  const drops = { native, web }
  const replay = (name, bag = drops[name]) => ({ passed: bag === drops[name], steps: 31, bag,
    checks: [{ name: 'bag', expected: drops[name], actual: bag }], case: { file: name + '-1.png.rendcase' } })
  const client = name => ({
    name, bag: drops[name], ground: 0, stored: { kills: 1, ground: 0, bag: drops[name] }, connections: 2,
    ids: { hero: 'char-private' }, requests: [
      { command: 'throw', status: 'accepted', stunMs: 12000, serverId: 'mob-private' }, { command: 'pickup', status: 'accepted' }],
  })
  return {
    browser: 'webkit 26.5', rend: null, fractara: null, setupMs: 41200, playMs: 5300, injectMs: 910, repairMs: 140, newWorldMs: 8700,
    screenshots: { ...Object.fromEntries(MAIN_STEPS.map(step => [step, both(name => `${step}-${name}.png`)])),
      fault: { web: 'fault-web.png' }, fixed: { web: 'fixed-web.png' } },
    cases: { ...both(name => ({ ...replay(name), benchmark: { runs: 4000, totalMs: 212.4 } })), fault: replay('web', shown) },
    counts: { pickup: { ...drops }, duplicate: { ...drops }, reopened: { ...drops }, fault: { web: shown }, fixed: { web } },
    drops, encounters: [client('web'), client('native')],
    fixed: { ...replay('web'), divergence: { step: 6, field: 'state[2] bag', recorded: shown, proposed: web } },
    branch: { step: 17, withheld: 9, reason: 'private reason', recorded: { pending: 1 }, proposed: { pending: 4 } },
    fresh: { stored: { kills: 0, ground: 0, bag: 0 }, requests: [{ command: 'reconnect', status: 'accepted' }] },
    agent: { ms: 640, setupMs: 9100, actions: [{ key: 'T' }, { key: 'B' }],
      hunts: both(name => ({ bag: 25, file: `agent-${name}.png.rendcase`, image: `agent-${name}.png` })) },
  }
}
const words = page => page.replace(/<style>.*?<\/style>/s, '').replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code)).replace(/\s+/g, ' ')
const section = (page, id) => page.match(new RegExp(`<section id="${id}">.*?</section>`, 's'))[0]
const marks = text => [...text.matchAll(/<mark>(.*?)<\/mark>/g)].map(m => m[1])

test('opens on the stun and links every section and evidence file', () => {
  const report = sample(), page = encounterReport(report)
  assert.equal(typeof page, 'string')
  const ids = [...page.matchAll(/<section id="([^"]+)"/g)].map(m => m[1])
  assert.equal(ids[0], 'stunned')
  assert.deepEqual([...page.match(/<nav.*?<\/nav>/s)[0].matchAll(/href="#([^"]+)"/g)].map(m => m[1]), ids)
  const shows = (id, file) => assert.ok(section(page, id).includes(`<a href="${file}"><img src="${file}"`), file)
  for (const step of MAIN_STEPS) Object.values(report.screenshots[step]).forEach(file => shows(step, file))
  for (const file of ['fault-web.png', 'fixed-web.png']) shows('fault', file)
  const saved = [...section(page, 'cases').matchAll(/href="([^"]+)" download/g)].map(m => m[1])
  assert.deepEqual(saved, ['native-1.png.rendcase', 'web-1.png.rendcase', 'web-1.png.rendcase',
    'agent-native.png.rendcase', 'agent-web.png.rendcase'])
})

test('takes every quantity from the report and marks only those that differ from storage', () => {
  for (const [native, web, shown] of [[21, 23, 46], [1207, 30, 61]]) {
    const page = encounterReport(sample({ native, web, shown })), text = words(page)
    assert.ok(text.includes(`Native shows ${native.toLocaleString('en-US')} Motes in the bag`))
    assert.ok(text.includes(`saved case shows ${shown} Motes where storage has ${web}`))
    assert.ok(text.includes(`step 6. The bag value goes from ${shown} to ${web}`))
    assert.deepEqual(marks(page), ['Double credit', String(shown), String(shown)])
  }
  const report = sample()
  report.counts.duplicate.native = 42
  assert.deepEqual(marks(section(encounterReport(report), 'duplicate')), ['42'])
})

test('reports receipts, connections, withheld replies and separate timings', () => {
  const report = sample()
  report.encounters[0].connections = 5
  report.encounters[1].requests.push({ command: 'pickup' })
  const text = words(encounterReport(report))
  for (const phrase of ['Native had sent 2 pickup requests', 'Browser had sent 1 pickup request.', 'Browser had made 5 connections',
    'from throw to reconnect', 'withheld 9 recorded server replies', 'ready in 8.7 s', 'both clients 41.2 s', 'checks 5.3 s',
    'new worlds 9.1 s', '2 keys on both clients 640 ms', '4,000 runs 212 ms']) assert.ok(text.includes(phrase), phrase)
  report.branch.withheld = 1
  assert.match(words(encounterReport(report)), /withheld 1 recorded server reply\./)
})

test('leaves out a missing pace sample and missing revisions', () => {
  const report = sample()
  assert.doesNotMatch(words(encounterReport(report)), /per second|frame rate|null|undefined|NaN/)
  Object.assign(report, { rend: '0123456789abcdef', pace: { seconds: 3, native: { fps: 58.62 }, web: { fps: 30 } } })
  const paced = words(encounterReport(report))
  assert.match(paced, /Rend 0123456789ab /)
  assert.match(paced, /Over 3 s the native window swapped 58\.6 buffers per second and the browser drew 30 frames/)
})

test('escapes text and refuses anything but a plain filename', () => {
  const report = sample()
  report.browser = report.rend = report.agent.actions[0].key = report.fixed.divergence.field = `<script src="x">'&`
  const page = encounterReport(report)
  assert.doesNotMatch(page, /<script/)
  assert.ok(page.includes('&#60;script src=&#34;x&#34;&#62;&#39;&#38;'))
  for (const file of ['../a.png', '/a.png', 'a/b.png', 'a\\b.png', 'javascript:a.png', '.png', 'a".png', 'a.png\n', 'a.svg', null]) {
    const unsafe = sample()
    unsafe.screenshots.ready.web = file
    assert.throws(() => encounterReport(unsafe), /Unsafe evidence filename/, String(file))
  }
  const unsafe = sample()
  unsafe.cases.fault.case.file = '../a.png.rendcase'
  assert.throws(() => encounterReport(unsafe), /Unsafe evidence filename/)
})

test('keeps the page local and leaves out private fields', () => {
  const page = encounterReport(sample())
  assert.doesNotMatch(page, /<script|<link|https?:|url\(|@import|private/)
})

test('fails on a missing quantity', () => {
  const report = sample()
  delete report.drops.web
  assert.throws(() => encounterReport(report), /Missing number/)
})
