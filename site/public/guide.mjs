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
      "Try Quiver from the terminal",
      "Expect ten passing scenarios. Install Node 22.16+, npm, Clang with wasm32 support, wasm-ld and Bun. These commands launch an archery game and let a bot play 100 rounds.",
    ],
    ["code", "./rend run quiver --target web\n./rend playtest quiver --policy snap --trials 100"],
    ["link", "Workstation setup", "preview.md#set-up-a-workstation"],
  ],
  blood: [
    [
      "How game code works",
      "Rend calls your game code 60 times a second. In Quiver, the tick function checks whether you released the bow and moves the arrow. The paint function draws the result.",
    ],
    ["code", "pub fn tick(keys: u32, x: u32, y: u32, mut s: [u32]) -> u32"],
    [
      "Try a rule",
      "In Studio, choose the Quiver workshop and open quiver.blood. Change RING from 13 to 22 to make hits easier. Choose Apply changes. This is called hot reload. Your round keeps going with bigger targets.",
    ],
    ["code", "const RING: i32 = 22"],
    [
      "Edit a running game",
      "Start a local preview and save your Blood changes. Rend checks the new code before it takes over. Use --target both on Apple silicon to see native and web previews together.",
    ],
    ["code", "./rend dev quiver --target web"],
    ["link", "Start your own project", "pixels.md#start-a-project"],
  ],
  engine: [
    [
      "What does Rend do?",
      "You decide how an arrow flies, what counts as a hit and how the game looks. Rend reads the controls, runs your code, displays frames and plays sounds. It can also let bots play the same game without drawing frames, so you can test thousands of rounds quickly.",
    ],
    [
      "Inspect a failure",
      "Rend records the starting conditions and each button press. Replay Quiver’s missed shot, then use the fork command to release the arrow one step earlier. You can compare the new outcome with the original recording.",
    ],
    [
      "code",
      'run=$(mktemp -d)\n./rend playtest quiver --seed 2 --policy snap --save "$run/miss.qvr"\n./rend fork quiver "$run/miss.qvr" --at 57 --keys none --policy lead --save "$run/hit.qvr"\n./rend replay quiver "$run/hit.qvr" --target web',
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
      "Foxfire and Driftline run on the web. Sunskip and Wispwake build for Windows, macOS, Linux and the web. Quiver, Riftfall and Emberfall target the web and Apple silicon Macs.",
    ],
    [
      "Mobile builds",
      "We’ve tested Sunskip and Wispwake in the iOS Simulator for iPhone and iPad, and in the Android emulator. Physical devices are next.",
    ],
    [
      "On the roadmap",
      "We’re aiming for Steam publishing and exports for Xbox, PlayStation and Nintendo. Console launches still need platform access, hardware testing and certification.",
    ],
    ["link", "Sample builds", "milestone-6.md"],
    ["link", "Roadmap", "roadmap.md"],
    ["link", "Delivery", "delivery.md"],
  ],
}
function lesson(key) {
  const body = $("lesson")
  const title = $("guideTitle")
  const project = key === "start" ? "foxfire" : key === "ship" ? null : "quiver"
  const open = $("toStudio")
  open.textContent =
    project === "foxfire" ? "Open Foxfire in Studio →" : project ? "Open Quiver in Studio →" : "Open Studio →"
  open.onclick = () => {
    $("guide").close()
    if (project) document.querySelector('button[data-project="' + project + '"]').click()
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

async function evidence() {
  $("proofRefresh").disabled = true
  $("packages").textContent = "Checking original packages…"
  try {
    const { builds, play, checked, targets } = await (await request("/platforms.json")).json()
    $("packages").replaceChildren()
    $("realSize").textContent = fmt(builds.find((b) => b.target === "web").downloadBytes) + " B"
    for (const b of builds) {
      const link = document.createElement("a"),
        mac = b.target === "macos"
      link.href = mac ? "/Quiver.zip" : "/Quiver.html"
      link.download = ""
      link.innerHTML =
        "<span>" +
        (mac ? "Mac · Apple silicon" : "Web · Offline HTML") +
        "</span><b>" +
        fmt(b.downloadBytes) +
        " B ↓</b>"
      link.title = "SHA-256 " + b.sha256
      $("packages").append(link)
    }
    $("checked").textContent =
      fmt(play.runs) +
      " test rounds · " +
      fmt(play.ticks) +
      " game updates · " +
      (builds.length > 1 ? "Game states matched" : "Package checked") +
      " · " +
      new Date(checked).toLocaleDateString()
    $("checkCode").textContent =
      "./rend export quiver --version 1 --targets " +
      targets +
      "\n./rend export check quiver --version 1 --runs " +
      play.runs +
      "\n\nRun hash " +
      play.hash +
      "\n" +
      builds.map((b) => b.target + " / SHA-256 " + b.sha256).join("\n")
  } catch (e) {
    $("packages").textContent = e.message
    $("realSize").textContent = "Unavailable"
  } finally {
    $("proofRefresh").disabled = false
  }
}
near("lab", evidence, "mission")

$("proofRefresh").onclick = async () => {
  const a = document.createElement("a")
  a.download = "quiver-platforms.json"
  a.href = "/platforms.json"
  a.click()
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
