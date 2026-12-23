// Typeset the evidence of one verified encounter run as a printable local page.
import assert from 'node:assert/strict'

const CLIENTS = { native: 'Native', web: 'Browser' }
const COMMANDS = ['nothing', 'throw', 'attack', 'pickup', 'reconnect', 'reset'] // by pending code
const IN_BAG = [['pickup', 'After pickup'], ['duplicate', 'After the duplicate receipt'], ['reopened', 'After reconnect'],
  ['fault', 'With the fault'], ['fixed', 'After the repair']]

class Markup { constructor(text) { this.text = text } }
const escape = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`)
const show = value => value instanceof Markup ? value.text : Array.isArray(value) ? value.map(show).join('') : escape(value ?? '')
// Everything interpolated here is escaped unless it came from this tag.
const html = (parts, ...values) => new Markup(String.raw({ raw: parts }, ...values.map(show)))

function local(name, suffix) {
  assert.ok(typeof name === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(name) && name.endsWith(suffix), 'Unsafe evidence filename ' + JSON.stringify(name))
  return name
}
function number(value, digits = 0) {
  assert.ok(Number.isFinite(value), 'Missing number in the report')
  return value.toLocaleString('en-US', { maximumFractionDigits: digits })
}
const count = (n, noun, many = noun + 's') => `${number(n)} ${n === 1 ? noun : many}`
const time = ms => ms < 1000 ? number(ms) + ' ms' : number(ms / 1000, 1) + ' s'
const each = view => Object.entries(CLIENTS).map(([name, title]) => view(name, title))

const STYLE = new Markup(`
:root { --ink: #17192b; --paper: #faf7f0; --gold: #b58a35; color: var(--ink); background: var(--paper) }
body { max-width: 72rem; margin: auto; padding: 1.6rem 2rem 4rem; font: 1rem/1.5 system-ui, sans-serif }
header { display: flex; align-items: end; justify-content: space-between; flex-wrap: wrap; gap: .6rem; padding-bottom: 1rem }
h1 { font: 2.1rem/1.1 Palatino, Georgia, serif; margin: 0 }
h2, header small { font: 650 .78rem/1.6 system-ui, sans-serif; letter-spacing: .12em; text-transform: uppercase }
h2 { display: flex; gap: 1rem; align-items: center; margin: 0 0 .6rem }
h2::after { content: ''; flex: 1; border-block-start: 1px solid #d9ceba }
p { max-width: 47rem; margin: .5rem 0 } a { color: inherit; text-underline-offset: .2em; text-decoration-color: var(--gold) }
header p { margin: 0; color: #595861; font: .75rem/1.6 ui-monospace, monospace } header small { color: #855e18 }
nav { position: sticky; top: 0; padding: .6rem 0; margin-bottom: 1.1rem; background: var(--paper); border-block: 1px solid var(--gold);
  font-size: .8rem; font-weight: 550; display: flex; flex-wrap: wrap; justify-content: space-between; gap: .45rem .75rem }
nav a { text-decoration: none } nav a:hover { text-decoration: underline }
section { margin-bottom: 2.5rem; scroll-margin-top: 5rem }
.pair { display: flex; flex-wrap: wrap; gap: 1.2rem; margin-bottom: .8rem } figure { margin: 0; width: min-content }
img { display: block; width: auto; height: min(62vh, 38vw, 31rem) }
figcaption { padding-top: .4rem; font-size: .85rem; color: #454555; line-height: 1.35 }
.words { flex: 1 1 18rem } mark { padding: 0 .3em; color: inherit; background: #edcc7d; font-weight: 700 }
table { border-collapse: collapse; font-variant-numeric: tabular-nums } th { font-weight: 500; text-align: left }
th, td { padding: .3rem 1.5rem .3rem 0; border-bottom: 1px solid #dccb9f } td, th + th { text-align: right }
ul { padding: 0; list-style: none } li { margin: .5rem 0 } li a { overflow-wrap: anywhere }
@media screen and (max-width: 700px) {
  body { padding: 1rem 1rem 3rem } nav { position: static; justify-content: start } section { scroll-margin-top: 1rem } th, td { padding-right: .8rem }
  .pair { display: block } figure { width: auto; margin-bottom: 1rem } img { height: auto; max-width: 100%; max-height: 75vh; margin-inline: auto }
  .compare { display: flex; gap: .8rem } .compare figure { flex: 1 1 40%; min-width: 0 } .words { flex-basis: 100% }
}
@media print {
  @page { margin: 1.3cm } :root { background: none } body { padding: 0; font-size: 10pt } nav { display: none }
  section { margin-bottom: 1cm } section, figure, tr, li { break-inside: avoid } img { height: 7cm } mark { outline: 1px solid }
}`)

/** Returns the page for a finished `report`. Its images and cases must sit in the same folder. */
export function encounterReport(report) {
  const { screenshots, cases, counts, drops, pace, fixed, branch, fresh, agent } = report
  const clients = Object.fromEntries(report.encounters.map(c => [c.name, c]))
  const sent = (name, command) => clients[name].requests.filter(r => r.command === command)
  const differs = (step, name) => counts[step]?.[name] !== undefined && counts[step][name] !== clients[name].stored.bag
  const quantity = (step, name) => differs(step, name) ? html`<mark>${number(counts[step][name])}</mark>` : number(counts[step][name])
  const bag = step => (name, title) => html`${title} shows ${quantity(step, name)} Motes in the bag`

  const figure = (file, alt, caption) => html`<figure><a href="${local(file, '.png')}"><img src="${file}" alt="${alt}"></a>
<figcaption>${caption}</figcaption></figure>`
  const pair = (step, alt, caption) => html`<div class="pair">${each((name, title) =>
    figure(screenshots[step][name], `${title} ${alt}`, caption(name, title)))}</div>`
  const save = file => html`<a href="${local(file, '.rendcase')}" download>${file}</a>`
  const row = (label, ...cells) => html`<tr><th scope="row">${label}</th>${cells.map(cell => html`<td>${cell}</td>`)}</tr>`
  const stored = (label, view) => row(label, ...each(name => number(view(clients[name]))))

  const wrong = cases.fault.checks.find(c => c.name === 'bag')
  const change = fixed.divergence
  const next = fresh.requests.at(-1)
  const browser = report.browser.replace(/^chromium/, 'Chromium').replace(/^webkit/, 'WebKit')
  const revisions = [['Rend', report.rend], ['Fractara', report.fractara]].filter(([, hash]) => hash)

  const sections = [
    ['stunned', 'Stunned', html`${pair('stunned', 'view of the stunned Skitterer', (name, title) =>
      html`${title}, with a ${time(sent(name, 'throw')[0].stunMs)} stun from the server`)}
${pace ? html`<p>Over ${number(pace.seconds)} s the native window swapped ${number(pace.native.fps, 1)} buffers per second and the browser drew ${number(pace.web.fps, 1)} frames per second.</p>` : ''}`],
    ['ready', 'Ready', pair('ready', 'view before the first action', (_, title) => html`${title} before the first action`)],
    ['chooser', 'Choice', pair('chooser', 'view of the target choice', (_, title) => html`${title} after a tap between the two actors`)],
    ['dropped', 'Drop', pair('dropped', 'view of the drop', (name, title) => html`${title} has ${number(drops[name])} Motes on the ground`)],
    ['pickup', 'Pickup', pair('pickup', 'bag after pickup', bag('pickup'))],
    ['duplicate', 'Duplicate receipt', html`${pair('duplicate', 'bag after a duplicate receipt', bag('duplicate'))}
<p>The last pickup receipt was delivered again. ${each((name, title) => `${title} had sent ${count(sent(name, 'pickup').length, 'pickup request')}. `)}</p>`],
    ['reopened', 'Reconnect', html`${pair('reopened', 'bag after reconnect', bag('reopened'))}
<p>Items was reopened after rejoining the same hunt. ${each((name, title) => `${title} had made ${count(clients[name].connections, 'connection')}. `)}</p>`],
    ['fault', 'Double credit', html`<div class="pair compare">
${figure(screenshots.fault.web, 'Browser bag with the fault', html`With the fault, ${quantity('fault', 'web')} Motes`)}
${figure(screenshots.fixed.web, 'Browser bag after the repair', html`After the repair, ${quantity('fixed', 'web')} Motes`)}
<div class="words"><p>A fault planted in the scratch copy credits the bag again on reconnect. The saved case shows ${number(wrong.actual)} Motes where storage has ${number(wrong.expected)}.</p>
${change ? html`<p>Retrying those inputs with the original rule first differs at recorded step ${number(change.step)}. The ${change.field.split(' ').at(-1)} value goes from ${number(change.recorded)} to ${number(change.proposed)}.</p>` : ''}
<p>The retry ended with ${number(fixed.bag)} Motes and ${fixed.passed ? 'passed' : 'failed'} its storage check. The live edits reached both clients in ${time(report.injectMs)} for the fault and ${time(report.repairMs)} for the repair.</p></div></div>`],
    ['changed', 'Changed action', html`<p>Recorded step ${number(branch.step)} was changed from ${COMMANDS[branch.recorded.pending]} to ${COMMANDS[branch.proposed.pending]}. The offline retry stopped there and withheld ${count(branch.withheld, 'recorded server reply', 'recorded server replies')}.</p>
<p>A new world was ready in ${time(report.newWorldMs)}. The server ${next.status === 'accepted' ? 'accepted' : 'did not accept'} the ${COMMANDS.find(c => c === next.command) ?? 'request'} there. Storage has ${count(fresh.stored.kills, 'kill')}, ${number(fresh.stored.ground)} Motes on the ground and ${number(fresh.stored.bag)} in the bag.</p>`],
    ['agent', 'Agent run', html`<div class="pair">${each((name, title) => figure(agent.hunts[name].image, `${title} bag after the agent run`,
      html`${title} ended with ${number(agent.hunts[name].bag)} Motes in the bag`))}</div>
<p>One command played ${agent.actions.map(a => a.key).join(' ')} on both clients in fresh worlds.</p>`],
    ['storage', 'Storage', html`<table><tr><th scope="col">Motes</th>${each((_, title) => html`<th scope="col">${title}</th>`)}</tr>
${row(html`<a href="#dropped">Dropped</a>`, ...each(name => number(drops[name])))}
${IN_BAG.map(([step, label]) => row(html`<a href="#${step === 'fixed' ? 'fault' : step}">${label}</a>`,
      ...each(name => counts[step][name] === undefined ? 'not run' : quantity(step, name))))}
${stored('Bag at the end of play', c => c.bag)}${stored('Bag in storage', c => c.stored.bag)}
${stored('Ground at the end of play', c => c.ground)}${stored('Ground in storage', c => c.stored.ground)}</table>
<p>Quantities that differ from the stored bag are marked. Storage was read after reconnect, before the fault.</p>`],
    ['timing', 'Timing', html`<table>${row('First setup of both clients', time(report.setupMs))}
${row('Play with captures and checks', time(report.playMs))}${row('Agent setup with new worlds', time(agent.setupMs))}
${row(`Agent play, ${count(agent.actions.length, 'key')} on both clients`, time(agent.ms))}
${each((name, title) => cases[name].benchmark && row(`${title} case offline, ${count(cases[name].benchmark.runs, 'run')}`, time(cases[name].benchmark.totalMs)))}
${report.shutdownMs == null ? '' : row('Close both clients and remove test worlds', time(report.shutdownMs))}</table>
<p>Saving is outside both play times.${pace ? ' The frame rate sample is also excluded.' : ''} Offline runs repeat the saved inputs without drawing or a server.</p>`],
    ['cases', 'Saved cases', html`<ul>${[...each((name, title) => [`${title} hunt, ${count(cases[name].steps, 'step')}`, cases[name].case.file]),
      [`Browser double credit, ${count(cases.fault.steps, 'step')}`, cases.fault.case.file],
      ...each((name, title) => [`${title} agent run`, agent.hunts[name].file])].map(([label, file]) => html`<li>${label}<br>${save(file)}</li>`)}</ul>`],
  ]
  const marked = id => Object.keys(CLIENTS).some(name => differs(id, name))
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Phase Skitterer hunt</title>
<style>${STYLE}</style></head><body>
<header><div><small>Fractara · Rend playtest</small><h1>Phase Skitterer hunt</h1></div>
<p>Native window and ${browser}<br>${revisions.map(([name, hash]) => name + ' ' + hash.slice(0, 12)).join(' · ')}</p></header>
<nav aria-label="Contents">${sections.map(([id, title]) => html`<a href="#${id}">${marked(id) ? html`<mark>${title}</mark>` : title}</a> `)}</nav>
<main>${sections.map(([id, title, body]) => html`<section id="${id}"><h2>${title}</h2>${body}</section>
`)}</main></body></html>
`.text
}
