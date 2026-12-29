// Use the very same program and game bundle as the offline player. The public
// site serves the host as an external module so its CSP can forbid inline JS.
import { readFileSync } from "node:fs"
import { pageHost } from "../tools/lib/embed.mjs"
import { web } from "../tools/pixels/build.mjs"

export async function hostedRiftfall(project, path = "/riftfall") {
  const page = readFileSync(await web(project), "utf8")
  const script = /<script type="application\/octet-stream" id="host">[^<]*<\/script>\n<script type="module">[\s\S]*?<\/script>/.exec(page)
  if (!script || !page.includes('<main id="app">')) throw Error("Expected the Rend web player")
  const host = Buffer.from(pageHost(page))
  // Keep the default download to one player. A second page works without WebGL 2.
  const failure = '<output id="failure" hidden></output>'
  const html = page
    .replace(
      failure,
      project.renderer === "quads"
        ? `<div class="recovery">${failure}<a href="/riftfall-pixels.html">Play with Pixels</a></div>`
        : failure,
    )
    .replace(
      script[0],
      `<script type="module" src="${path}-player.mjs"></script><script type="module" src="/riftfall-pad.mjs"></script>`,
    )
    .replace('href="data:,"', 'href="/logo.svg"')
    .replace(
      '<main id="app">',
      `<link rel="stylesheet" href="/player.css">
<header>
  <a href="/" aria-label="Back to Rend"><span aria-hidden="true">←</span> Rend</a>
  <b>Riftfall</b>
  <a href="/?dodge=choose#play">Boss replay ↗</a>
</header>
<main id="app">
  <div id="loading" role="status">Opening Riftfall…</div>`,
    )
    .replace(
      "</main>",
      `</main>
<footer>
  <div class="keys">
    <span><kbd>Enter</kbd> Select</span><span><kbd>WASD</kbd> Move</span>
    <span><kbd>Z</kbd> Strike</span><span><kbd>X</kbd> Dodge</span><span><kbd>C</kbd> Dungeons / Nova</span>
    <span><kbd>Esc</kbd> Pause</span><span><kbd>F</kbd> Fullscreen</span><span><kbd>V</kbd> Save replay</span>
  </div>
  <div class="touch" id="pad">
    <div class="padNav">
      <button data-code="Enter">Select</button><button data-code="Escape">Pause</button>
      <button data-code="KeyM">Sound</button><button data-code="KeyV">Save replay</button>
    </div>
    <div class="grip">
      <div class="stick" role="group" aria-label="Drag to move"><i></i></div>
      <div class="moves">
        <button data-code="KeyC" aria-label="Dungeons on the title screen, Nova in combat">
          <svg viewBox="0 0 32 32"><path d="M16 1l3 11 11 4-11 4-3 11-3-11-11-4 11-4z"/><path d="m7 7 3 3m12 12 3 3M7 25l3-3M22 10l3-3"/></svg>Nova
        </button>
        <button data-code="KeyX">
          <svg viewBox="0 0 32 32"><path d="m5 8 10 8L5 24M15 8l10 8-10 8"/></svg>Dodge
        </button>
        <button data-code="KeyZ">
          <svg viewBox="0 0 32 32"><path d="m10 18 13-14 6-1-1 6-14 13m-8-8 12 12M4 28l8-8"/></svg>Strike
        </button>
      </div>
    </div>
    <p>Drag the stick to move. Turn sideways for a bigger view.</p>
  </div>
</footer>`,
    )
  return { html, host }
}
