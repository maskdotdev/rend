// Typeset the evidence of one two-player branch run as a printable local page.
import assert from 'node:assert/strict'

const SEATS = {
  native: { hero: 'Rowan', view: 'native window', width: 960, height: 540 },
  web: { hero: 'Briar', view: 'browser', width: 390, height: 844 },
}
const WORLDS = { original: 'Original hunt', branch: 'New branch' }
const SERVERS = {
  stock: 'The local server was built from unmodified Fractara source.',
  preview: 'The local server is a preview build that leaves dungeon layouts until they are needed. It does not alter the Fractara checkout.',
}
const REPLAY_RUNS = 10000
const SHORT = 12 // characters shown of a long fingerprint or revision

class Markup { constructor(text) { this.text = text } }
const escape = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`)
const show = value => value instanceof Markup ? value.text : Array.isArray(value) ? value.map(show).join('') : escape(value ?? '')
// Everything interpolated here is escaped unless it came from this tag.
const html = (parts, ...values) => new Markup(String.raw({ raw: parts }, ...values.map(show)))

function local(name, suffix) {
  assert.ok(typeof name === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(name) && name.endsWith(suffix), 'Unsafe evidence filename ' + JSON.stringify(name))
  return name
}
function number(value, format) {
  assert.ok(Number.isFinite(value), 'Missing number in the report')
  return value.toLocaleString('en-US', format)
}
const brief = value => number(value, { maximumSignificantDigits: 3 })
const time = ms => ms < 1 ? brief(ms * 1000) + ' µs' : ms < 1000 ? brief(ms) + ' ms' : brief(ms / 1000) + ' s'
const each = view => Object.keys(SEATS).map(name => view(name, SEATS[name].hero))

/** One value read at two moments. A missing one is an error, never a match. */
function pair(label, before, after) {
  for (const value of [before, after]) {
    assert.ok(Number.isFinite(value) || (typeof value === 'string' && value), 'Missing fingerprint for ' + label)
  }
  return { label, before, after, same: before === after }
}

/** Compares the replies themselves, so a wrong verdict from the server cannot hide a difference. */
function examine({ checkpoint, restore, changed, returned }) {
  const saved = checkpoint.worlds.checkpoint, parked = restore.worlds.original, kept = returned.worlds.original
  const bags = world => Object.fromEntries(each(name => [name, world.seats[name].bag]))
  const played = { original: bags(changed.worlds.original), branch: bags(changed.worlds.branch), returned: bags(kept) }
  const restored = [...each((name, hero) => pair(`${hero}’s screen`, checkpoint.seats[name].hash, restore.seats[name].hash)),
    pair('Server record', saved.digest, restore.worlds.branch.digest)]
  const back = [...each((name, hero) => pair(`${hero}’s screen`, restore.seats[name].previousHash, returned.seats[name].hash)),
    pair('Server record', parked.digest, kept.digest)]
  const only = (bag, name) => each(seat => (seat === name) === (bag[seat] > 0)).every(Boolean)
  const exact = restored.every(row => row.same) && restore.worlds.matched === true && restore.worlds.prefixMatched === true
  const unchanged = back.every(row => row.same) && changed.worlds.original.digest === parked.digest &&
    [restore, changed, returned].every(({ worlds }) => worlds.originalUnchanged === true) &&
    each(name => played.original[name] === played.returned[name]).every(Boolean)
  const faults = [
    [saved.phase === 'stunned', 'The Skitterer was not stunned at the checkpoint.'],
    [exact, 'The branch did not start as an exact copy of the checkpoint.'],
    [only(played.original, 'web'), 'The original hunt did not end with the drop in Briar’s bag alone.'],
    [only(played.branch, 'native'), 'The branch did not end with the drop in Rowan’s bag alone.'],
    [unchanged, 'The original hunt was not the same after the branch.'],
  ].flatMap(([passed, fault]) => passed ? [] : fault)
  return { played, restored, back, exact, unchanged, faults, phase: saved.phase }
}

const STYLE = new Markup(`
:root { --ink: #1a2224; --soft: #536064; --line: #d3dad7; --paper: #f7f9f7; --original: #0b675e; --branch: #a33f19;
  color: var(--ink); background: var(--paper); color-scheme: light; overflow-wrap: anywhere }
* { box-sizing: border-box }
body { max-width: 74rem; margin: auto; padding: 2.5rem 2rem 4rem; font: 1rem/1.55 system-ui, sans-serif }
h1 { margin: 0 0 .7rem; font-size: 2.7rem; line-height: 1.08; letter-spacing: -.025em; text-wrap: balance }
h2 { margin: 0 0 .4rem; font-size: 1.55rem; line-height: 1.2; letter-spacing: -.012em } h3 { margin: 0 0 .3rem; font-size: 1rem }
p { max-width: 42rem; margin: 0 0 .8rem } a { color: inherit; text-underline-offset: .2em }
a:focus-visible { outline: 2px solid var(--original); outline-offset: 3px }
.lede { font-size: 1.2rem; line-height: 1.5 } .about, figcaption { color: var(--soft); font-size: .88rem }
.faults { max-width: 42rem; margin: 0 0 1.2rem; padding: .8rem 1rem .8rem 2rem; background: #fbe3da }
.original { --world: var(--original) } .branch { --world: var(--branch) }
.world { margin: 0 0 .2rem; color: var(--world); font-size: .88rem; font-weight: 650 }
.path { display: grid; grid-template-columns: repeat(6, 1fr); row-gap: 1rem; margin: 2rem 0; padding: 0; list-style: none; font-size: .9rem; line-height: 1.35 }
.path li { position: relative; padding: .8rem .8rem 0 0; border-top: 3px solid var(--world) }
.path li::before { content: ''; position: absolute; top: -8px; left: 0; width: 13px; height: 13px; border-radius: 50%; background: var(--world) }
.path a { display: block; max-width: 10rem; text-decoration: none } .path a:hover { text-decoration: underline }
.path .branch a { color: var(--branch) }
.path .back { border-color: transparent }
header { display: grid; grid-template-columns: minmax(0, 1.14fr) minmax(0, 1fr); gap: 5%; align-items: center }
header #bags { padding: 0; border: none } #bags .scroll { margin: 0 }
.bags { width: 100% } .bags tr td:nth-child(3) { color: var(--branch) }
.tables > div { max-width: 100% }
@media screen and (max-width: 960px) {
  header { display: block } header #bags { margin-top: 1.7rem }
  .bags { max-width: 31rem }
}
section { padding: 2.2rem 0; border-top: 1px solid var(--line) }
.step { display: grid; grid-template-columns: minmax(0, 2.45fr) minmax(0, 1fr); grid-template-rows: auto 1fr; column-gap: 2.5rem; align-items: start }
.step .web { grid-area: 1 / 2 / 3 / 3 } figure { margin: 0 } figcaption { padding-top: .45rem } figcaption strong { color: var(--ink) }
img { display: block; width: 100%; height: auto; background: #e4e9e6 }
.tables { display: flex; flex-wrap: wrap; gap: 1.8rem 3.5rem; margin: 1.2rem 0 } .scroll { overflow-x: auto; margin-bottom: 1.2rem }
table { border-collapse: collapse; font-variant-numeric: tabular-nums } th { font-weight: 500; text-align: left }
th, td { padding: .42rem 1.6rem .42rem 0; border-bottom: 1px solid var(--line); vertical-align: baseline } th:last-child, td:last-child { padding-right: 0 }
thead th { color: var(--soft); font-size: .85rem } .numbers td, .numbers thead th + th { text-align: right } .bags td { font-size: 1.35rem; font-weight: 650 }
code { font: .85rem/1.7 ui-monospace, Menlo, monospace } pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0 0 1.2rem;padding: .8rem 1rem; background: #e9eeeb }
mark { padding: 0 .3em; color: inherit; background: #f6c4b1; font-weight: 650 }
@media screen and (max-width: 720px) {
  body { padding: 1.4rem 1rem 3rem } h1 { font-size: 2.1rem } .lede { font-size: 1.08rem } .step { display: block } figure { margin-top: 1rem } .step .web { max-width: 20rem }
  .path { display: grid; grid-template-columns: 1fr 1fr; gap: .8rem .75rem; margin: 1.4rem 0 }
  .path li { padding: 0 0 0 .6rem; border: 0; border-left: 3px solid var(--world) }
  .path li::before { display: none } .path li.back { border-color: var(--world) }
  .path a { max-width: none } th, td { padding-right: .7rem } .bags th { min-width: 3.5rem }
}
@media print {
  @page { margin: 1.3cm } :root { background: none } body { padding: 0; font-size: 10pt } section { padding: .6cm 0 }
  .step, figure, table, pre { break-inside: avoid } h2, h3 { break-after: avoid } pre { white-space: pre-wrap }
}`)

const table = (kind, heads, rows) => html`<div class="scroll"><table class="${kind}"><thead><tr>${heads.map(head => html`<th scope="col">${head}</th>`)}</tr></thead>
<tbody>${rows.map(([label, ...cells]) => html`<tr><th scope="row">${label}</th>${cells.map(cell => html`<td>${cell}</td>`)}</tr>`)}</tbody></table></div>`

function rendering(pace) {
  if (!pace) return ''
  return html`<h3>Rendering during the shared stun</h3>
<p>Over ${number(pace.seconds)} seconds the native host counted buffer swaps and the browser counted WebGL draws. Display timing can differ.</p>
${table('numbers', ['Host', 'Pixels', 'Per second', 'Median interval', '95th percentile', 'Longest interval'],
    each((name, hero) => {
      const { resolution, fps, medianMs, p95Ms, maxMs } = pace[name]
      return [hero + ' · ' + SEATS[name].view, resolution.join(' × '), number(fps), time(medianMs), time(p95Ms), time(maxMs)]
    }))}`
}

function resets(samples) {
  if (!samples) return ''
  const rows = [true, false].map(prepared => {
    const group = samples.filter(s => s.prepared === prepared)
    const median = field => {
      const sorted = group.map(s => s[field]).sort((a, b) => a - b)
      const mid = Math.floor(sorted.length / 2)
      return time(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2)
    }
    return [prepared ? 'Prepared' : 'Back-to-back', group.length, median('setupMs'), median('playMs'), median('wallMs')]
  })
  return html`<h3>Repeated hunts</h3>
<p>Each pair starts with both players connected to a spare world. The second hunt starts as soon as the first ends. The players swap roles.</p>
${table('numbers', ['Median', 'Hunts', 'Reset', 'Play', 'Whole command'], rows)}
<p class="about">The whole command includes starting the CLI and reading its result. Preparation before the command is timed separately in report.json.</p>`
}

/** Returns the page for a finished run. Its images, cases and report.json must sit in the same folder. */
export function duoReport(summary) {
  const { screenshots, cases, checkpoint, restore, returned } = summary
  const { played, restored, back, exact, unchanged, faults, phase } = examine(summary)
  assert.ok(Object.hasOwn(SERVERS, summary.serverBuild), 'Unknown server build')

  const held = bag => `Rowan has ${number(bag.native)} Motes and Briar has ${number(bag.web)}.`
  const figure = (step, name, moment) => {
    const { hero, view, width, height } = SEATS[name], file = local(screenshots[step][name], '.png')
    return html`<figure class="${name}"><a href="${file}"><img src="${file}" width="${width}" height="${height}" alt="${hero} in the ${view}, ${moment}"></a>
<figcaption><strong>${hero}</strong> in the ${view}</figcaption></figure>`
  }
  const steps = [
    { id: 'opening', world: 'original', link: 'The hunt opens', title: 'Two players, one Skitterer', moment: 'before the first move',
      text: 'Rowan plays in the native window and Briar plays in the browser. They share the same hunt on a local server.' },
    { id: 'stun', world: 'original', link: 'Rowan throws Bolas', title: 'Rowan throws Bolas', moment: 'at the checkpoint',
      text: `The server saves this moment as the checkpoint. Its record has the Skitterer as ${phase}.` },
    { id: 'original', world: 'original', place: 'kept', link: 'Briar strikes and collects', title: 'Briar strikes and collects', moment: 'after Briar’s turn',
      text: held(played.original) },
    { id: 'restored', world: 'branch', place: 'restored', link: 'Back to the checkpoint', title: 'Back to the checkpoint', moment: 'at the start of the branch',
      text: `Both players move to a new world made from the checkpoint. ${exact ? 'Their screens and the server record match it exactly.' : 'It does not match the checkpoint.'}` },
    { id: 'branch', world: 'branch', place: 'rowan', link: 'Rowan strikes and collects', title: 'This time Rowan strikes and collects', moment: 'after Rowan’s turn',
      text: held(played.branch) },
    { id: 'returned', world: 'original', place: 'back', link: 'Return to the original', title: 'Return to the original', moment: 'after the return',
      text: `${held(played.returned)} ${unchanged ? 'The original bags and receipts stayed intact.' : 'The original is not as they left it.'}` },
  ]

  const print = value => html`<code title="${value}">${String(value).slice(0, SHORT)}</code>`
  const compared = (title, heads, rows) => html`<div><h3>${title}</h3>${table('prints', ['', ...heads, 'Result'],
    rows.map(({ label, before, after, same }) => [label, print(before), print(after), same ? 'Same' : html`<mark>Different</mark>`]))}</div>`

  const replays = Object.keys(WORLDS).flatMap(world => each((name, hero) => {
    const { file, steps: length, runs, totalMs, p95Ms } = cases[world][name]
    const replay = local(file, '.rendcase')
    assert.equal(replay, screenshots[world][name] + '.rendcase', 'Case does not name its screenshot')
    return { label: `${WORLDS[world]}, ${hero}`, file: replay, length, runs, totalMs, p95Ms, rate: runs * 1000 / totalMs }
  }))
  const slowest = Math.min(...replays.map(({ rate }) => rate))
  const browser = String(summary.browser).replace(/^[a-z]/, c => c.toUpperCase())
  const revisions = [['Rend', summary.rend], ['Fractara', summary.fractara]].filter(([, hash]) => hash)

  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>One stun, two endings</title>
<style>${STYLE}</style></head><body>
<header><div><h1>${faults.length ? 'This run did not prove the branch' : 'One stun, two endings'}</h1>
${faults.length ? html`<ul class="faults">${faults.map(fault => html`<li>${fault}</li>`)}</ul>` : html`<p class="lede">Rowan stuns the Skitterer. Briar lands the final hit. Both players rewind to the stun, then Rowan strikes. The original stays as it was.</p>`}
<p class="about">Fractara playtest in Rend with a native window and ${browser}. ${revisions.map(([name, hash]) => `${name} ${String(hash).slice(0, SHORT)}`).join(', ')}</p></div>
<section id="bags"><h2>Motes in each bag</h2>
<p>These totals come from the server’s own storage.</p>
${table('numbers bags', ['', 'Original hunt', 'New branch', 'Original after the return'],
    each((name, hero) => [hero, ...['original', 'branch', 'returned'].map(world => number(played[world][name]))]))}</section>
</header>
<nav aria-label="Order of play"><ol class="path">${steps.map(({ id, world, place, link }) => html`<li class="${world} ${place}"><a href="#${id}">${link}</a></li>`)}</ol></nav>
<main>${steps.map(({ id, world, title, text, moment }) => html`<section id="${id}" class="step ${world}"><div><p class="world">${WORLDS[world]}</p><h2>${title}</h2><p>${text}</p></div>
${each(name => figure(id, name, moment))}</section>
`)}<section id="matches"><h2>What was compared</h2>
<p>Each frame hash covers the game state and drawing commands. The server’s covers its stored commands, kills, rewards, drops and pickups. Long ones are shortened here but were compared in full.</p>
<div class="tables">${compared('The branch starts at the checkpoint', ['Checkpoint', 'Branch'], restored)}
${compared('The original survives the branch', ['Before the branch', 'After the return'], back)}</div>
${summary.ready ? html`<p>Rend also saved a checkpoint before the throw in ${time(summary.ready.ms)}. Both players and the server saw the Skitterer at full health (${number(summary.ready.hp)} HP).</p>` : ''}
${summary.rejoin?.restored && summary.race ? html`<h3>Two more checks</h3>
<p>In a second branch the browser rejoined after pickup. Both players returned to the original after a live game edit.</p>
<p>In a new hunt both players attacked together. The server recorded ${number(summary.race.kills)} kill and only ${SEATS[summary.race.winner].hero} collected the ${number(summary.race.quantity)} Motes.</p>` : ''}</section>
<section id="timing"><h2>How long it took</h2>
<p>The first launch took ${time(summary.setupMs)}. With the server running, a fresh hunt was ready in ${time(summary.freshMs)} and the branch in ${time(restore.ms)}. Offline, even the slowest saved case ran ${brief(slowest)} times per second.</p>
${table('numbers', ['Live, with both players', 'Time'], [
    ['First launch', time(summary.setupMs)], ['Fresh hunt on the running server', time(summary.freshMs)], ['Moves in that fresh hunt', time(summary.playMs)],
    ['Save the checkpoint', time(checkpoint.ms)], ['Move to the new branch', time(restore.ms)], ['Return to the original', time(returned.ms)],
    ['Reload the game', time(summary.reloadMs)], ['Shut down', time(summary.shutdownMs)]])}
<p class="about">${summary.standby === 'ready' ? 'The server had a fresh world ready before the reset.' : 'The fresh hunt may have been partly prepared before it was requested.'} ${SERVERS[summary.serverBuild]}</p>
${resets(summary.resets)}${rendering(summary.pace)}</section>
<section id="replay"><h2>Replay it offline</h2>
<p>Each case repeats one player’s recorded inputs and server replies. These runs skip drawing and need no server, so they time only the game’s own code.</p>
${table('numbers', ['Saved case', 'Steps', 'Runs', 'Total', 'Runs per second', '95% finished within'], replays.map(({ label, file, length, runs, totalMs, p95Ms, rate }) =>
    [html`<a href="${file}" download>${label}</a>`, number(length), number(runs), time(totalMs), brief(rate), time(p95Ms)]))}
<p>To repeat one, run its command from the Rend folder with the path to your copy of the file.</p>
<pre><code>${replays.map(({ file }) => `./rend live replay ${file} --runs ${REPLAY_RUNS}`).join('\n')}</code></pre>
<p>The full measurements are in <a href="report.json">report.json</a>.</p></section></main></body></html>
`.text
}
