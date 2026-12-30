import { $, download, request, fmt, near } from "./common.mjs"
const root = "https://github.com/maskdotdev/rend/blob/main/docs/"
const lessons = {
  start: [
    [
      "Change how the fox jumps",
      "Open Foxfire in Studio. Jump over the thorns, then choose Lower gravity and jump again. The fox stays in the air longer. Choose Offline game to save your version as a single HTML file.",
    ],
    [
      "Set up Rend on your computer",
      "Use an Apple silicon Mac with macOS 15 or later and Xcode Command Line Tools, or x86-64 or arm64 Linux with Clang and Git. Rend downloads the compiler for Blood, the programming language you use to make games.",
    ],
    ["code", "git clone https://github.com/maskdotdev/rend.git\ncd rend\n./rend test"],
    [
      "Try Foxfire from the terminal",
      "Expect ten passing scenarios. Install Node 22.16+, npm, Clang with wasm32 support and wasm-ld. These commands launch Foxfire and let a bot play 100 rounds.",
    ],
    ["code", "./rend run foxfire --target web\n./rend playtest foxfire --policy pilot --trials 100"],
    ["link", "Workstation setup", "preview.md#set-up-a-workstation"],
  ],
  blood: [
    [
      "How game code works",
      "Rend calls your game code 60 times a second.",
    ],
    [
      "Edit a running game",
      "Start a local preview and save your Blood changes. Rend checks the new code before it takes over. Use --target both on Apple silicon to see native and web previews together.",
    ],
    ["code", "./rend dev foxfire --target web"],
    ["link", "Start your own project", "pixels.md#start-a-project"],
  ],
  engine: [
    [
      "What does Rend do?",
      "You decide how a fox jumps, what counts as a hit and how the game looks. Rend reads the controls, runs your code, displays frames and plays sounds. It can also let bots play the same game without drawing frames, so you can test thousands of rounds quickly.",
    ],
    [
      "Find a real input bug",
      "The Targets fixture includes an intentionally faulty rule. Explore stops with exit status 1 when it finds the wrong command. Retry checks that case against the corrected rule.",
    ],
    [
      "code",
      'failure=$(mktemp -d)/tap.rendcase\n./rend explore --seed 42 --trials 10000 --rule faulty --save "$failure" --json\n./rend replay "$failure" --explain\n./rend retry "$failure" --repeat 100 --json',
    ],
    ["link", "Architecture and runtime", "architecture.md"],
    ["link", "Two clients in a shared encounter", "milestone-4.md"],
  ],
  ship: [
    [
      "Desktop and web",
      "Foxfire, Riftfall and Grand Siege run in your browser. Rend has export targets for macOS, Windows, Linux, iPhone and Android.",
    ],
    [
      "On the roadmap",
      "We’re aiming for Steam publishing and exports for Xbox, PlayStation and Nintendo. Console launches still need platform access, hardware testing and certification.",
    ],
    ["link", "Game sessions", "games.md"],
    ["link", "Delivery", "delivery.md"],
  ],
}
function lesson(key) {
  const body = $("lesson")
  const title = $("guideTitle")
  const open = $("toStudio")
  open.onclick = () => {
    $("guide").close()
  }
  const accent = document.createElement("em")
  accent.textContent = key === "ship" ? "support." : "game."
  title.replaceChildren(key === "ship" ? "Platform " : "Your first ", accent)
  body.replaceChildren()
  for (const button of $("guideTabs").children)
    button.setAttribute("aria-pressed", button.dataset.doc === key)
  for (const [heading, text, href] of lessons[key]) {
    if (heading === "code") {
      const pre = document.createElement("pre")
      const copy = document.createElement("button")
      pre.textContent = text
      copy.textContent = "Copy"
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(text)
          copy.textContent = "Copied"
        } catch {
          const range = document.createRange()
          range.selectNodeContents(pre)
          getSelection().removeAllRanges()
          getSelection().addRange(range)
          copy.textContent = "Selected"
        }
      }
      body.append(copy, pre)
    } else if (heading === "link") {
      const link = document.createElement("a")
      link.href = root + href
      link.textContent = text + " ↗"
      link.target = "_blank"
      link.rel = "noopener"
      body.append(link)
    } else {
      const title = document.createElement("h4"),
        p = document.createElement("p")
      title.textContent = heading
      p.textContent = text
      body.append(title, p)
    }
  }
  body.scrollTop = 0
}
for (const button of $("guideTabs").children) button.onclick = () => lesson(button.dataset.doc)
for (const a of document.querySelectorAll('a[href="#guide"]'))
  a.onclick = (e) => {
    e.preventDefault()
    lesson(a.dataset.section || "start")
    $("guide").showModal()
  }
$("closeGuide").onclick = () => $("guide").close()
$("guide").onclick = (e) => {
  if (e.target === $("guide") && !e.target.matches(":hover")) e.target.close()
}

$("diagnose").onclick = async () => {
  const out = $("diagnosis")
  $("diagnose").disabled = true
  $("failureLinks").hidden = true
  out.textContent = "Exploring input sequences in Targets…"
  try {
    const { stats, expected, actual, at, retry, tape } = await (await request("/diagnose", {})).json()
    out.replaceChildren()
    for (const [name, detail] of [
      [
        "Found",
        "Seed " + stats.failing_seed + " · " + stats.original + " events reduced to " + stats.reduced,
      ],
      ["Faulty rule", "Event " + at + " sent the tap to target " + actual + " instead of " + expected + "."],
      [
        "Corrected rule",
        retry.repeats + " local retries passed. Target " + retry.after + " received the command.",
      ],
    ]) {
      const p = document.createElement("p"),
        title = document.createElement("strong")
      title.textContent = name
      p.append(title, detail)
      out.append(p)
    }
    $("failureLinks").hidden = false
    $("saveCase").onclick = () => download(tape, "tap.rendcase")
  } catch (e) {
    out.textContent = e.message
  } finally {
    $("diagnose").disabled = false
  }
}
