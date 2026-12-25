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
    <meta property="og:image:alt" content="A knight meets a dragon’s claw with a sword. Play the duel in Rend." />
    <meta property="og:description" content="Edit a game, test 10,000 rounds, replay a loss and command 100,000 fighters. Try the Rend game engine in your browser." />
    <meta name="twitter:card" content="summary_large_image" />`,
    ],
    ['data-studio="local"', 'data-studio="public"'],
    ["Copy local link", "Copy replay link"],
    [
      /<p>\s*Change Quiver’s code while you play\.[\s\S]*?then release to shoot\.\s*<\/p>/,
      `<div class="kitIntro">
            <p>Try <strong>Larger rings</strong> or change RING from 13 to 22. Hold to draw, release to shoot. Play 24 prebuilt versions here or compile your own code locally.</p>
            <div class="kitLinks">
              <a class="kit" href="/Rend-Studio.zip" download>Download Studio ↓ <span>{{kitSize}}</span></a>
              <details id="kitSetup">
                <summary>Setup &amp; Windows options</summary>
                <p>Use an Apple silicon Mac with macOS 15+ and Xcode Command Line Tools or Linux on x86-64 or arm64. You’ll need Node.js 22.16+ with npm, Git, Bun, Clang with WebAssembly support and <code>wasm-ld</code>.</p>
                <p>Unzip Studio and open a terminal in the folder. Run <code>./studio --check</code> to find missing tools, then <code>./studio</code> to start. <strong>START HERE.md</strong> includes installation instructions. On Windows, use Studio in your browser.</p>
                <p>To keep your edits, choose <strong>Save code</strong> and unzip it. Put the two Blood files in <code>examples/foxfire/src</code> or <code>examples/driftline/src</code> in the kit. For Quiver, replace <code>examples/quiver</code> with the saved folder.</p>
              </details>
            </div>
          </div>`,
    ],
    [
      "Both downloads use the code in the preview. The Mac app needs Apple silicon.",
      "Both downloads match your preview. The Mac app is an ad hoc build for Apple silicon.",
    ],
    [
      "Choose Apply changes to compile your Blood code without restarting the round.",
      `Use the presets or change RING from 13 to 22 and choose Apply changes. Your browser loads the matching build without sending code to a server. For other edits, use Save code and <a href="/Rend-Studio.zip" class="kit" download>download local Studio</a>. Open START HERE.md in the kit.`,
    ],
    ["Loading local runs…", "Loading the first comparison…"],
    [
      /The Targets sample has a deliberately faulty input rule\.[\s\S]*?corrected rule\./,
      `See how Rend caught a wrong tap in Targets, reduced the failing case and tested the fix. Download the recorded case to reproduce it.`,
    ],
    ["Find the bug →", "Inspect the bug →"],
    ["Preparing local packages…", "Loading verified builds…"],
    [
      '<p class="mono" id="checked">',
      '<p id="downloadStatus" role="status" class="error" hidden></p><p class="mono" id="checked">',
    ],
    ["Try a signed update", "Verify a signed rollback"],
    [
      /Install Quiver, try your Studio build and withdraw the update\.[\s\S]*?deleted afterward\./,
      `Rend installed the original, updated it to your selected build and rolled back in Chromium before publication. Verify those files and frames here. Try Larger rings to see a change at tick 30.`,
    ],
    ["Run update &amp; rollback →", "Verify rollback →"],
  ],
  "showcase.css": [
    [
      "/* The live scene shares its stage with the opening illustration. */",
      `
.kit { color:var(--text); font-weight:800; text-decoration:underline; text-decoration-color:var(--ruby); text-underline-offset:4px; }
.kit:hover { color:var(--ruby); }
.kitIntro { width:45%; }
#build .lead .kitIntro p { width:auto; }
.kitLinks { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 20px; margin-top:5px; font-size:clamp(13px,1vw,16px); }
.kitLinks .kit { display:inline-flex; gap:8px; align-items:baseline; padding:5px 0; white-space:nowrap; }
.kitLinks .kit span { font:500 .9em var(--mono); }
#kitSetup { margin:0; padding:0; border:0; font-size:inherit; }
#kitSetup summary { padding:5px 0; width:fit-content; }
#kitSetup summary:before { margin-right:5px; font-size:1em; }
#kitSetup summary:hover { color:var(--ruby); }
#kitSetup code { user-select:all; }
#build .lead #kitSetup p { font-size:1em; margin:8px 0 0; }
@media (max-width:850px) {
  .kitIntro { width:100%; }
  .kitLinks { column-gap:14px; }
}
#stopCampaign { justify-self:start; text-decoration:underline; text-underline-offset:3px; }
`,
    ],
  ],
  "fight.mjs": [["Copy local link", "Copy replay link"]],
  "guide.mjs": [
    ["Exploring input sequences in Targets…", "Reading the recorded Targets test…"],
    ["local retries passed.", "recorded retries passed."],
  ],
  "agents.mjs": [["Native and browser runs diverged", "The test and replay diverged"]],
  "studio.mjs": [
    [
      "Signing three releases and checking the installed pages in Chromium…",
      "Checking both game files and three recorded frames…",
    ],
  ],
  "export.mjs": [["Packaging…", "Verifying…"]],
  "build.mjs": [
    ["Compiling Blood…", "Loading build…"],
    ["Compiling · ", "Loading · "],
  ],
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
