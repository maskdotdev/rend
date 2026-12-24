// The opt-in Legions edition uses the regular hosts and their real inputs.
// Only the active host sees the compressed program and art.
export function startLegions(programSize, tapes, load) {
  "use strict"
  // The URL only chooses a built-in mode. Reloading releases the previous
  // canvas, memory, handlers and clock before the next host starts.
  const $ = id => document.getElementById(id)
  const route = location.hash.slice(1)
  const replay = Object.hasOwn(tapes, route)
  const mode = (replay || ["watch", "play", "spell", "challenge"].includes(route)) ? route : "watch"
  const spell = mode === "spell"
  const link = id => document.querySelector('[href="#' + id + '"]')
  const here = replay || mode === "challenge" ? $("library") : link(mode)
  here.setAttribute("aria-current", "page")
  document.title = "Emberfall · " + (replay || mode === "challenge" ? link(mode).firstChild.textContent.trim() : here.textContent)
  window.addEventListener("hashchange", () => location.reload())

  function fail(error) {
    const panel = $(spell ? "loading" : "message")
    panel.hidden = false
    panel.textContent = "Emberfall stopped. " + (error?.message || error)
  }
  window.addEventListener("error", e => fail(e.error || e.message))

  function decode(text) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text)
    const raw = atob(text), bytes = new Uint8Array(raw.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i)
    return bytes
  }
  function take(id) {
    const data = $(id)
    data.remove()
    return decode(data.textContent)
  }
  let player

  async function startBattle(stream) {
    const canvas = $("battle")
    const portrait = matchMedia("(max-width:760px) and (orientation:portrait)")
    const controls = Object.fromEntries(Array.from(document.querySelectorAll("[data-key]"), b => [b.dataset.key, b]))
    const run = controls.p.querySelector("span")
    const spells = Array.from(document.querySelectorAll(".spells span"), node => ({ node, hint:node.textContent }))
    // Only the session header is needed to rotate a paused game into portrait.
    const header = new Uint32Array(25)
    let compact = portrait.matches
    let lastFlags = -1
    const count = new Intl.NumberFormat("en-US")

    function label(node, text) {
      if (node.textContent !== text) node.textContent = text
    }
    function active(key, value) {
      const node = controls[key], pressed = String(value)
      if (node.getAttribute("aria-pressed") !== pressed) node.setAttribute("aria-pressed", pressed)
    }

    // These values are for display only. The Blood session owns every decision,
    // including cooldowns, zoom, replay takeover and the end of the battle.
    function update(state, smooth) {
      const result = state[3], mode = state[20]
      const camera = 30128
      const flags = result | mode << 2 | !!state[camera] << 4 | state[camera + 2] << 5 |
        !!state[camera + 3] << 6 | state[camera + 4] << 7 | smooth << 8
      if (flags !== lastFlags) {
        lastFlags = flags
        label(run, result ? "Play again" : ["Start", "Pause", "Resume"][mode])
        active("v", !!state[camera])
        active("t", !!state[camera + 3])
        active("h", !state[camera + 2])
        active("l", !state[camera + 4])
        active("f", smooth)
        controls.h.disabled = controls.l.disabled = !mode || !!result
      }
      if (compact && (state[2] !== header[2] || state[20] !== header[20] || state[21] !== header[21] ||
        state[22] !== header[22] || state[24] !== header[24] || state[23] !== header[23] || !header[0])) showDetails(state)
      for (let i = 0; i < header.length; i++) header[i] = state[i]
    }

    function showDetails(s) {
      const result = s[3], mode = s[20]
      const left = Math.ceil((3600 - s[2]) / 60)
      label($("gate"), String(s[4]))
      label($("left"), left + "s")
      label($("slain"), count.format(s[5]))
      label(controls.a, s[22] || s[24] ? "Take over" : "Agent")
      label($("tip"), result ? (result === 1 ? "Gate held." : "Gate breached.") + " Rewind to change the ending." :
        mode === 0 ? "Hold the gate for one minute. Tap Start to begin." :
        mode === 2 ? "Battle paused. Tap Resume to continue." :
        s[22] || s[24] ? "Watch the defense or take over with a spell." : "Choose a spell, then tap the battlefield.")
      for (let i = 0; i < 3; i++) {
        active(i + 1, s[21] === i + 1)
        const ticks = s[16 + i]
        label(spells[i].node, ticks ? Math.ceil(ticks / 60) + "s" : spells[i].hint)
      }
    }

    $("drill").remove()
    $("recording").remove()
    if (mode === "watch") canvas.dataset.demo = ""
    if (mode === "challenge") canvas.dataset.seed = "2545"
    $("match").textContent = replay ? "Replay  /  " + link(mode).firstChild.textContent.trim() :
      mode === "challenge" ? "Siege 2545  /  Your turn" : "10,000 fighters  /  Rend"
    if (portrait.matches) $("screen").prepend($("match"))
    portrait.onchange = () => {
      compact = portrait.matches
      if (compact) {
        $("screen").prepend($("match"))
        showDetails(header)
      } else $("keys").prepend($("match"))
    }
    if (!$("screen").requestFullscreen || !document.fullscreenEnabled) $("expand").hidden = true
    $("expand").onclick = () => $("screen").requestFullscreen().catch(() => { $("expand").hidden = true })
    const tape = replay ? decode(tapes[mode]) : null
    player = stream ? await startSiege(canvas, stream.program, stream.field, tape, undefined, update)
      : await startSiege(canvas, take("program"), take("art"), tape, programSize, update)
    if (replay) player.press("p")
    if (guide.open || library.open) player.suspend(true)
    $("message").hidden = true
    for (const button of document.querySelectorAll("[data-key]")) button.onclick = () => {
      player.press(button.dataset.key)
      canvas.focus({ preventScroll:true })
    }
  }
  const library = $("library-dialog"), guide = $("guide")

  // Prepare the download while the clock is stopped. Only the accepted
  // orders up to this moment travel with it. Future replay orders stay here.
  let revision = 0
  function forgetDownload() {
    revision++
    const link = $("download")
    if (link.href) URL.revokeObjectURL(link.href)
    link.removeAttribute("href")
    link.hidden = $("instruction").hidden = true
  }
  async function offerDownload() {
    forgetDownload()
    const current = revision
    const { state } = player.snapshot({ pixels:false })
    const file = "emberfall-" + state[1] + "-" + state[2] + ".json"
    $("moment").hidden = false
    $("checkpoint").textContent = "Siege " + state[1] + " · Tick " + state[2]
    try {
      const json = await saveBattle(state)
      if (current !== revision || !library.open) return
      const link = $("download")
      link.href = URL.createObjectURL(new Blob([json], { type:"application/json" }))
      link.download = file
      link.hidden = false
      link.onclick = () => {
        $("instruction").textContent = "./rend siege --legion watch " + file
        $("instruction").hidden = false
      }
    } catch (error) {
      if (current === revision) $("checkpoint").textContent = "Could not save this replay. " + error.message
    }
  }

  function openDialog(dialog) {
    player?.suspend(true)
    dialog.showModal()
    if (dialog === library && player) offerDownload()
  }
  $("help").onclick = () => openDialog(guide)
  $("library").onclick = () => openDialog(library)
  for (const dialog of [library, guide]) {
    dialog.querySelector(".close").onclick = () => dialog.close()
    dialog.onclose = () => {
      if (dialog === library) forgetDownload()
      if (guide.open || library.open) return
      player?.suspend(false)
      if (player) $("battle").focus({ preventScroll:true })
    }
    dialog.onclick = e => {
      if (e.target !== dialog) return
      const box = dialog.getBoundingClientRect()
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close()
    }
  }
  for (const a of document.links) {
    if (a.hash === "#" + mode) a.onclick = event => { event.preventDefault(); location.reload() }
  }
  window.addEventListener("keydown", event => {
    if (library.open || guide.open) event.stopImmediatePropagation()
    else if (event.key === "Enter" && event.repeat && event.target.closest?.("button")) event.preventDefault()
    else if (event.key === "?" && !spell && !document.fullscreenElement) openDialog(guide)
  }, true)
  async function launch() {
    if (spell) {
      document.body.classList.add("spell")
      $("arena").remove()
      $("drill").replaceWith($("drill").content)
    }
    const stream = await load?.()
    try {
      if (spell) await startDrill(programSize, true, stream)
      else await startBattle(stream)
    } finally {
      stream?.cancel()
    }
  }
  launch().catch(fail)
}
