import { $ } from "./common.mjs"
import { loadPainting } from "./stage.mjs"

const root = document.documentElement
const reduce = matchMedia("(prefers-reduced-motion: reduce)")
const system = matchMedia("(prefers-color-scheme: dark)")
const field = $("battle")
function syncTheme(mode) {
  if (root.dataset.theme !== mode) root.dataset.theme = mode
  const child = field.contentDocument?.documentElement
  if (child) child.dataset.theme = mode
  const label = "Switch to " + (mode === "light" ? "dark" : "light") + " mode"
  $("theme").setAttribute("aria-label", label)
  $("theme").title = label
}
syncTheme(root.dataset.theme)
field.addEventListener("load", () => syncTheme(root.dataset.theme))
system.onchange = () => {
  try {
    if (localStorage.getItem("rend-theme")) return
  } catch {}
  syncTheme(system.matches ? "dark" : "light")
}
addEventListener("storage", (e) => {
  if (e.key === "rend-theme" && ["light", "dark"].includes(e.newValue)) syncTheme(e.newValue)
})
$("theme").onclick = async () => {
  const mode = root.dataset.theme === "light" ? "dark" : "light"
  await loadPainting(mode).catch(() => {})
  try {
    localStorage.setItem("rend-theme", mode)
  } catch {}
  if (!document.startViewTransition || reduce.matches) syncTheme(mode)
  else document.startViewTransition(() => syncTheme(mode))
}

function menu(open) {
  $("menu").setAttribute("aria-expanded", open)
  $("chapters").classList.toggle("expanded", open)
}
$("menu").onclick = () => menu(!$("chapters").classList.contains("expanded"))
document.addEventListener("click", (e) => {
  if (!e.target.closest("#menu")) menu(false)
})
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("chapters").classList.contains("expanded")) {
    menu(false)
    $("menu").focus()
  }
})
for (const choice of document.querySelectorAll("[data-side]"))
  choice.onclick = () => {
    for (const button of choice.parentElement.children) button.setAttribute("aria-pressed", button === choice)
    $("players").dataset.side = choice.dataset.side
  }
$("commandSiege").onclick = () => {
  field.scrollIntoView({ block: "center" })
  field.loading = "eager"
  // The child may still be fetching its packed atlas and WebAssembly module.
  field.dataset.start = "true"
  field.contentWindow.dispatchEvent(new Event("command"))
}

import "./guide.mjs"

// Reveal each section marker once. No animation hides the section itself.
const marks = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue
    target.classList.add("in-view")
    marks.unobserve(target)
  }
})
for (const tag of document.querySelectorAll(".tag:has(.slashes)")) marks.observe(tag)
