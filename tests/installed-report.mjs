// Paired screenshots from a successful live test. No local server or external dependencies.
const STORY = {
  base: ['Install', 'The first hit earns 100 points', 'Both shells started with a signed copy of Wispwake. Each player tapped the blue spirit.'],
  art: ['New art', 'Winter comes to the lake', 'Only the backdrop and its material came down. A tap on the orange spirit still earned 100 points.'],
  rules: ['New rule', 'The next hit earns 250 points', 'The only new file was the Blood game compiled to WebAssembly. Both players tapped the orange spirit again.'],
  broken: ['Failed trial', 'The game rolls back on its own', 'The trial could not open the current save. Both clients returned to the working game with every point intact.'],
  lights: ['Missing feature', 'The shells refuse an unsupported effect', 'The signed offer required lights. Neither client fetched game files or interrupted play.'],
  withdrawal: ['Withdrawal', 'The publisher restores the original rules', 'A new signed release selected the original game and art. A hit on the blue spirit earned 100 points again.'],
  offline: ['Offline', 'Both games reopen at the same score', 'The feed was down. Each client restarted from its own storage and drew the same scene it had left.'],
}

const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function gallery({ browser, platform, renderer, steps, benchmark, faults, offline, installed }) {
  const size = bytes => bytes.toLocaleString('en-US') + ' B'
  const labels = {
    native: 'Native · ' + platform.replace('darwin', 'macOS'),
    web: 'Web · ' + browser.replace('chromium', 'Chromium').replace('webkit', 'WebKit'),
  }
  const tabs = steps.map(({ name }, i) =>
    `<button type="button" aria-pressed="${i === 0}" aria-controls="step${i}"><b>0${i + 1}</b> ${STORY[name][0]}</button>`).join('')
  const panels = steps.map(({ name, clients, score, pictures, signed, frameHash }, i) => {
    const [, title, caption] = STORY[name]
    const pair = Object.entries(labels).map(([client, label]) => {
      const src = escape(pictures[client])
      return `<figure><figcaption>${escape(label)} <strong>Release ${clients[client].sequence}</strong></figcaption>
        <a href="${src}"><img alt="${escape(label)} at ${score} points, open full size" src="${src}"></a></figure>`
    }).join('')
    return `<section id="step${i}" ${i ? 'hidden' : ''}>
      <h2>${title}</h2><p>${caption}</p>
      <div class="pair">${pair}</div>
      <dl><div><dt>Offer</dt><dd>${signed ? 'Release ' + signed.sequence : 'Offline'}</dd></div>
        <div><dt>Score on both</dt><dd>${score} pts</dd></div>
        <div><dt>Game files per client</dt><dd>${size(clients.web.bytes)}</dd></div>
        <div><dt>Frame hash</dt><dd>${escape(frameHash)}</dd></div></dl>
    </section>`
  }).join('')
  const times = benchmark ? `<h3>${benchmark.rows.length} cached changes</h3>
    <p>Both clients alternated between two scoring rules, with zero game files downloaded.
    Timings start at the in-game check and include fetching the signed offer. They exclude publishing and the polling interval.</p>
    <table><thead><tr><th>Client</th><th>Median</th><th>95th percentile</th><th>Slowest</th></tr></thead><tbody>
    ${Object.entries(labels).map(([client, name]) => {
      const { p50, p95, max } = benchmark.summary[client].totalMs
      return `<tr><td>${escape(name)}</td><td>${p50} ms</td><td>${p95} ms</td><td>${max} ms</td></tr>`
    }).join('')}</tbody></table>` : ''
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Wispwake · Signed game updates in Rend</title>
<style>
  :root{color-scheme:dark;background:#0c1021;color:#fff3da;font:16px/1.5 system-ui,sans-serif;--dim:#b6bed6;--sea:#82efd3}
  body{max-width:1250px;margin:auto;padding:clamp(16px,4vw,56px)}
  header,figcaption{display:flex;align-items:center;justify-content:space-between;gap:12px}
  h1,h2,h3,p,figure,dd{margin:0}
  h1{font:700 clamp(24px,3vw,38px)/1.2 Georgia,serif}
  h1 span{color:#ffb56e}
  a,strong{color:var(--sea)}
  header a,figcaption,dt,footer{font:500 13px/1.5 ui-monospace,monospace}
  nav{display:flex;gap:4px;flex-wrap:wrap;margin:32px 0 22px}
  button{flex:1;white-space:nowrap;border:0;border-bottom:3px solid #38415f;background:#161e36;color:#d2d9ef;
    font:600 14px/1.4 system-ui,sans-serif;cursor:pointer;padding:12px 9px}
  b{font:13px ui-monospace,monospace;color:var(--sea);margin-right:5px}
  button:hover{background:#24344f}
  button[aria-pressed=true]{border-color:var(--sea);background:#19373e;color:white}
  :focus-visible{outline:2px solid #ffb56e;outline-offset:2px}
  h2{font-size:clamp(21px,2.4vw,30px);letter-spacing:-.03em;line-height:1.25}
  p,dt,footer{color:var(--dim)}
  p{margin-top:6px;max-width:86ch}
  .pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:20px}
  figcaption{margin-bottom:7px}
  img{display:block;width:100%;height:auto;outline:1px solid #424b6d}
  dl{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:17px 0;margin:12px 0;border-bottom:1px solid #343e5a}
  dd{font-size:clamp(18px,2vw,23px);font-weight:650;font-variant-numeric:tabular-nums}
  h3{margin-top:24px}
  table{margin-top:14px;text-align:right;font-size:14px;border-collapse:collapse;width:100%;max-width:800px}
  td,th{padding:8px 4px;border-bottom:1px solid #343e5a;font-variant-numeric:tabular-nums}
  td:first-child,th:first-child{text-align:left}
  footer{margin-top:22px;overflow-wrap:anywhere}
  @media(max-width:740px){.pair{grid-template-columns:1fr}dl{grid-template-columns:1fr 1fr}
    nav{margin:20px 0 16px}button{padding:9px 6px;font-size:13px}figcaption,dt,table{font-size:12px}}
</style>
<header><h1><span>Rend</span> / Wispwake</h1><a href="report.json">Raw results</a></header>
<nav aria-label="Update steps">${tabs}</nav>
<main aria-live="polite">${panels}</main>
<h3>What the two games agreed on</h3>
<p>The tests compared the saved state, release, score and logical drawing commands at each step.
The pictures come from the two renderers. You can open either at full size. Both installed shells kept their original files.</p>
<h3>Installed files</h3>
<p>The native shell weighed ${size(installed.native.shellBytes)} and the web shell ${size(installed.web.shellBytes)}.
Each included another ${size(installed.native.baseBytes)} for the same playable base game. These are uncompressed file sizes.
They exclude system dependencies such as Node.js, SDL and the browser.</p>
<h3>Recovery checks</h3>
<p>Both games refused a forged signature and a damaged image. Both saved ${faults.savedDuringStall.score} points while a download was stalled and installed the repaired update.
${faults.lowStorage.tested ? 'The browser also recovered after hitting its storage quota.' : ''}
In a separate test, the browser reopened with both servers off and advanced from ${offline.online.score} to ${offline.offline.score} points.</p>
${times}
<footer>${escape(renderer)} · Internal loopback test · File sizes exclude the signed offer.</footer>
<script>
  const buttons = Array.from(document.querySelectorAll('button'))
  function show(index) {
    buttons.forEach((button, i) => {
      button.setAttribute('aria-pressed', i === index)
      document.getElementById('step' + i).hidden = i !== index
    })
  }
  buttons.forEach((button, i) => {
    button.onclick = () => show(i)
    button.onkeydown = e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const next = (i + (e.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length
      show(next)
      buttons[next].focus()
    }
  })
</script></html>`
}
