import { studio } from "./studio.mjs"
import { $, request, download } from "./common.mjs"
import { sourceEditor, archive } from "./editor.mjs"
export async function init() {
  const initial = await (await request("/source.json")).json()
  const files = { ...initial },
    rules = "src/quiver.blood",
    view = "src/view.blood"
  const canvas = $("quiver"),
    ctx = canvas.getContext("2d", { alpha: false })
  const editor = sourceEditor(
    $("editor"),
    files[rules],
    (name, text) => {
      files[name] = text
      mark()
    },
    compile,
  )
  let built = 0,
    pending = false,
    worker,
    timer,
    frame = 0,
    playing = false,
    visible = false,
    held = false,
    agent = false,
    testing = false,
    ended = false
  let compiled = JSON.stringify(initial),
    snapshot = null,
    activeBytes = null
  const workflow = studio(files, async () => {
    const before = files[rules]
    const changed = before.replace("if policy == LEAD {", "if policy == LEAD || policy == SNAP {")
    if (changed === before)
      throw Error("The aim rule has changed. Edit the wait calculation in quiver.blood, then reload.")
    files[rules] = changed
    select(rules, changed, "let wait =")
    mark()
    await compile()
    if (compiled !== JSON.stringify(files))
      throw Error("Resolve the build error below before checking the fix.")
  })
  function mark() {
    const dirty = JSON.stringify(files) !== compiled
    workflow.dirty(dirty)
    $("revision").textContent = dirty ? "Unbuilt edits" : "Built"
    $("project").disabled = false
  }
  function select(name, replace, locate) {
    editor.open(name, replace, locate)
    $("rules").setAttribute("aria-pressed", name === rules)
    $("view").setAttribute("aria-pressed", name === view)
  }
  $("rules").onclick = () => select(rules)
  $("view").onclick = () => select(view)
  const preset = (name, replacements) => {
    let text = files[name]
    for (const [key, value] of Object.entries(replacements)) {
      const pattern = new RegExp("(const " + key + ": (?:u32|i32) = )([0-9a-fx]+)")
      if (!pattern.test(text)) {
        $("buildError").textContent = "The " + key + " definition has changed. Edit that value in the source."
        return
      }
      text = text.replace(pattern, (_, head) => head + value)
    }
    files[name] = text
    select(name, text, "const " + Object.keys(replacements)[0])
    mark()
    compile()
  }
  $("bigger").onclick = () => preset(rules, { RING: 22, CENTER: 8 })
  $("blue").onclick = () =>
    preset(view, {
      NIGHT: "0x061837",
      DUSK: "0x1750a1",
      GLOW: "0x7fffe9",
      FAR: "0x204488",
      NEAR: "0x11264f",
      CLOAK: "0xe23d50",
    })
  $("aim").onclick = () => preset(rules, { AIM: 2 })
  $("restore").onclick = () => {
    if (
      JSON.stringify(files) !== JSON.stringify(initial) &&
      !confirm("Discard your edits and restore both original files?")
    )
      return
    Object.assign(files, initial)
    editor.reset()
    select(rules, files[rules], "const GOAL")
    mark()
    install(null, JSON.stringify(files))
  }
  $("project").onclick = () =>
    download(
      archive({
        ...files,
        ...workflow.handoff(),
        "README.md":
          "# Quiver\n\nIn a fresh Rend checkout, place this folder at examples/quiver. Run ./rend run quiver --target web from the root. Hold Space to aim and release to shoot. See PLAYTEST.md for a task to share with a coding agent.\n",
      }),
      "quiver.zip",
    )
  function lock(on) {
    workflow.lock(on)
    for (const id of ["bigger", "blue", "aim", "restore", "compile"]) $(id).disabled = on
  }
  function setAgent(on) {
    agent = on
    $("pilot").textContent = on ? "Take over" : "Watch a bot ▶"
  }
  function stop() {
    cancelAnimationFrame(frame)
    frame = 0
    held = false
  }
  function advance() {
    if (!worker || !visible || ended || testing || frame || document.hidden) return
    let time = performance.now()
    function animate(t) {
      if (!playing || !visible || ended || testing || document.hidden) {
        stop()
        return
      }
      const steps = Math.min(6, Math.floor((t - time) * 0.06))
      if (steps >= 1 && !pending) {
        pending = true
        time = t - ((t - time) % (1000 / 60))
        worker.postMessage({ type: "step", steps, agent, keys: held ? 8 : 0 })
        watch()
      }
      frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
  }
  function failure(message) {
    stop()
    worker?.terminate()
    worker = null
    testing = pending = playing = false
    $("testAgents").disabled = false
    $("buildError").textContent = message
    $("revision").textContent = "Preview stopped"
    $("quiverState").textContent = "Rebuild to retry"
  }
  function watch() {
    clearTimeout(timer)
    timer = setTimeout(
      () => failure("The preview took too long. Check the loops in your code and build again."),
      5000,
    )
  }
  function display(data) {
    clearTimeout(timer)
    if (data.error) return failure(data.error)
    if (data.totals) {
      testing = false
      $("summary").textContent = data.totals
        .map(
          ({ wins, idle }, i) =>
            (i ? "Lead " : "Snap ") + wins + "/100" + (idle ? " (" + idle + " unfinished)" : ""),
        )
        .join(" · ")
      $("testAgents").disabled = false
      advance()
      return
    }
    pending = false
    snapshot = data.snapshot
    ctx.putImageData(new ImageData(data.pixels, 320, 180), 0, 0)
    ended = data.outcome !== "running"
    $("quiverState").textContent =
      (ended ? data.outcome + " · " : "") +
      data.stats.hits +
      (data.stats.hits === 1 ? " hit / " : " hits / ") +
      data.stats.shots +
      (data.stats.shots === 1 ? " shot" : " shots")
    if (ended) {
      stop()
      setAgent(false)
    } else if (playing) advance()
  }
  async function install(bytes, source) {
    lock(true)
    const resume = playing && !ended && !!bytes
    const resumeAgent = agent && resume
    playing = false
    stop()
    // Freeze after the last outstanding advance, so it cannot be shown and
    // then lost when the proposed module takes over the session.
    if (pending && worker)
      await new Promise((resolve) => {
        const limit = setTimeout(finished, 5100)
        const oldWorker = worker
        function finished() {
          clearTimeout(limit)
          oldWorker.removeEventListener("message", finished)
          oldWorker.removeEventListener("error", finished)
          resolve()
        }
        oldWorker.addEventListener("message", finished)
        oldWorker.addEventListener("error", finished)
      })
    const candidate = new Worker("/preview.mjs", { type: "module" })
    try {
      const first = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("The first frame timed out. Check your loops.")), 6000)
        candidate.onmessage = ({ data }) => {
          clearTimeout(timeout)
          data.error ? reject(Error(data.error)) : resolve(data)
        }
        candidate.onerror = (e) => {
          clearTimeout(timeout)
          reject(Error(e.message))
        }
        candidate.postMessage({ type: "load", bytes, previous: bytes ? snapshot : null, oldBytes: activeBytes })
      })
      stop()
      worker?.terminate()
      worker = candidate
      worker.onmessage = (e) => display(e.data)
      worker.onerror = (e) => failure(e.message)
      setAgent(resumeAgent)
      pending = playing = testing = ended = false
      $("testAgents").disabled = false
      $("summary").textContent = "100 rounds per bot"
      $("buildError").textContent = ""
      activeBytes = bytes
      compiled = source
      workflow.install(source, bytes)
      built++
      $("revision").textContent =
        source === JSON.stringify(files)
          ? "Build " + String(built).padStart(2, "0") + " ready"
          : "Unbuilt edits"
      playing = resume
      display(first)
    } catch (err) {
      candidate.terminate()
      playing = resume
      if (resume) advance()
      $("revision").textContent = "Build failed"
      $("buildError").textContent = err.message
    } finally {
      lock(false)
    }
  }
  async function compile() {
    if ($("compile").disabled) return
    lock(true)
    const source = JSON.stringify(files)
    const start = performance.now()
    $("revision").textContent = "Compiling Blood…"
    const clock = setInterval(() => {
      $("revision").textContent = "Compiling · " + Math.floor((performance.now() - start) / 1000) + "s"
    }, 1000)
    $("buildError").textContent = ""
    try {
      const res = await request("/compile", files)
      clearInterval(clock)
      await install(new Uint8Array(await res.arrayBuffer()), source)
    } catch (e) {
      $("revision").textContent = "Build failed"
      $("buildError").textContent = e.message
      lock(false)
    } finally {
      clearInterval(clock)
    }
  }
  $("compile").onclick = compile
  function reset() {
    if (!worker || testing || $("compile").disabled) return
    stop()
    setAgent(false)
    ended = playing = false
    pending = true
    worker.postMessage({ type: "reset" })
    watch()
  }
  $("restart").onclick = reset
  $("pilot").onclick = () => {
    if (!worker || testing || $("compile").disabled) return
    if (ended) reset()
    setAgent(!agent)
    playing = true
    advance()
  }
  $("testAgents").onclick = () => {
    if (!worker || testing || $("compile").disabled) return
    stop()
    testing = true
    $("testAgents").disabled = true
    $("summary").textContent = "Testing 200 runs…"
    worker.postMessage({ type: "test" })
    watch()
  }
  function hold() {
    if (!worker || testing || $("compile").disabled) return
    if (ended) reset()
    held = playing = true
    setAgent(false)
    advance()
    $("draw").textContent = "Release to fire"
  }
  function release() {
    held = false
    $("draw").textContent = "Hold to draw"
  }
  for (const target of [canvas, $("draw")]) {
    target.onpointerdown = (e) => {
      if (e.button === 0) {
        target.focus({ preventScroll: true })
        target.setPointerCapture(e.pointerId)
        hold()
      }
    }
    target.onpointerup = target.onlostpointercapture = target.onpointercancel = release
    target.onkeydown = (e) => {
      if (e.code === "Space" || e.key === "Enter") {
        e.preventDefault()
        if (!e.repeat) hold()
      }
    }
    target.onkeyup = release
    target.onblur = release
  }
  window.addEventListener("blur", release)
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      release()
      stop()
    } else advance()
  })
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting
    if (!visible) {
      stop()
      release()
    } else advance()
  }).observe(canvas)
  $("project").disabled = false
  await install(null, compiled)
}
