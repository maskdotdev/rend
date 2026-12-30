// Public copy is explicit about the split between actual browser execution,
// downloadable builds and checks performed when the site was packaged.
import { replaceOnce } from "./sources.mjs"
const copy = {
  "index.html": [
    [
      "<title>Rend — Cross-platform game engine</title>",
      `<title>Rend — Cross-platform game engine</title>
    <link rel="canonical" href="https://rend.unyth.com/" />
    <meta property="og:title" content="Rend — One game. Every screen." />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="https://rend.unyth.com/" />
    <meta property="og:image" content="https://rend.unyth.com/art/night.webp" />
    <meta property="og:image:alt" content="A knight meets a dragon’s claw with a sword." />
    <meta property="og:description" content="Edit a game, compare bots, replay a loss and command 100,000 fighters. Try the Rend game engine in your browser." />
    <meta name="twitter:card" content="summary_large_image" />`,
    ],
    ['data-studio="local"', 'data-studio="public"'],
    ["Copy local link", "Copy replay link"],
    [
      '<div id="featureLaunch"></div>',
      `<div id="featureLaunch">
            <div class="kitLinks">
              <a class="kit" href="/Rend-Studio.zip" download>Download Studio ↓ <span>{{kitSize}}</span></a>
              <details id="kitSetup">
                <summary>Setup &amp; Windows options</summary>
                <p>Use an Apple silicon Mac with macOS 15+ and Xcode Command Line Tools or Linux on x86-64 or arm64. You’ll need Node.js 22.16+ with npm, Git, Clang with WebAssembly support and <code>wasm-ld</code>.</p>
                <p>Unzip Studio and open a terminal in the folder. Run <code>./studio --check</code> to find missing tools, then <code>./studio</code> to start. <strong>START HERE.md</strong> includes installation instructions. On Windows, use Studio in your browser.</p>
                <p>To keep your edits, choose <strong>Save code</strong> and unzip it. Put the two Blood files in <code>examples/foxfire/src</code> in the kit.</p>
              </details>
            </div>
          </div>`,
    ],
    ["Loading local runs…", "Loading the first comparison…"],
    [
      /The Targets sample has a deliberately faulty input rule\.[\s\S]*?corrected rule\./,
      `See how Rend caught a wrong tap in Targets, reduced the failing case and tested the fix. Download the recorded case to reproduce it.`,
    ],
    ["Find the bug →", "Inspect the bug →"],
  ],
  "fight.mjs": [["Copy local link", "Copy replay link"]],
  "guide.mjs": [
    ["Exploring input sequences in Targets…", "Reading the recorded Targets test…"],
    ["local retries passed.", "recorded retries passed."],
  ],
  "agents.mjs": [["Native and browser runs diverged", "The test and replay diverged"]],
}
export function published(name, body, kitBytes) {
  if (!copy[name]) return body
  const output = copy[name].reduce(
    (text, [pattern, to]) => replaceOnce(text, pattern, to),
    body.toString("utf8"),
  )
  return name === "index.html"
    ? replaceOnce(output, "{{kitSize}}", (kitBytes / 1e6).toFixed(1) + " MB")
    : output
}
