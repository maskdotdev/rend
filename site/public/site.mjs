import "./create.mjs"
import "./games.mjs"
import "./atmosphere.mjs"
import "./fight.mjs"
import "./mission.mjs"
import { $, near } from "./common.mjs"
// The signed update demonstration also needs the current Studio build
// when the first page opened is a direct link to Lab.
import("./build.mjs")
  .then(({ init }) => init())
  .catch((e) => (document.getElementById("buildError").textContent = e.message))
for (const id of ["agents", "lab"])
  near(
    id,
    async () => {
      const { init } = await import("./" + id + ".mjs")
      await init()
    },
    id === "lab" ? "mission" : null,
  )
const sections = [...document.querySelectorAll('nav a[href^="#"]')]
function active() {
  let current =
    sections
      .filter((a) => document.querySelector(a.hash).getBoundingClientRect().top < innerHeight * 0.35)
      .at(-1) ?? sections[0]
  if (current?.hash === "#games" && $("mission").getBoundingClientRect().top < innerHeight * 0.35)
    current = null
  for (const a of sections) {
    if (a === current) a.setAttribute("aria-current", "location")
    else a.removeAttribute("aria-current")
  }
}
addEventListener("scroll", active, { passive: true })
active()

// Late game data, fonts and the self-sizing siege frame can move a chapter
// during native anchor scrolling. Track only an explicit chapter jump, and
// give control back immediately on any new input.
let stopFollowing = () => {}
function followChapter() {
  stopFollowing()
  const target =
    sections.find((a) => a.hash === location.hash) ?? (location.hash === "#mission" && $("platformLink"))
  if (!target) return
  const section = document.querySelector(target.hash)
  const controller = new AbortController()
  let frame
  const deadline = performance.now() + 2600
  const start = scrollY
  const began = performance.now()
  const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 580
  function track(now) {
    const progress = duration ? Math.min(1, Math.max(0, (now - began) / duration)) : 1
    const offset = document.querySelector(".mast").offsetHeight
    const dest = Math.max(0, scrollY + section.getBoundingClientRect().top - offset)
    const y = dest + (start - dest) * Math.pow(1 - progress, 3)
    if (Math.abs(scrollY - y) > 0.5) scrollTo({ top: y, behavior: "instant" })
    if (now < deadline) frame = requestAnimationFrame(track)
    else stopFollowing()
  }
  stopFollowing = () => {
    controller.abort()
    cancelAnimationFrame(frame)
  }
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
    addEventListener(event, stopFollowing, { passive: true, signal: controller.signal })
  frame = requestAnimationFrame(track)
}
window.addEventListener("hashchange", followChapter)
if (location.hash) followChapter()
