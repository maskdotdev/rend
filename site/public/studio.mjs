import { downloads, digest, renderTrial } from "./export.mjs"
import { $, download, fmt, request } from "./common.mjs"
const count = 10000
const compiler = request("/tools.json").then((r) => r.json())
function task(phase, message) {
  $("phase").textContent = phase
  $("task").textContent = message
}
function worker() {
  return new Worker("/campaign.mjs", { type: "module" })
}
function batch(version, progress, signal, start = 1, size = count) {
  const rows = Array(size),
    jobs = [],
    pool = Math.min(navigator.hardwareConcurrency || 2, 4)
  let done = 0
  return Promise.all(
    Array.from(
      { length: pool },
      (_, i) =>
        new Promise((resolve, reject) => {
          const w = worker()
          let timer
          jobs.push(() => {
            clearTimeout(timer)
            w.terminate()
          })
          function watch() {
            clearTimeout(timer)
            timer = setTimeout(
              () => reject(Error("The game stopped responding. Check the agent and tick functions.")),
              16000,
            )
          }
          watch()
          w.onmessage = ({ data }) => {
            if (data.error) return reject(Error(data.error))
            for (const row of data.rows) rows[row.seed - start] = row
            done += data.rows.length
            progress(done)
            if (data.done) {
              clearTimeout(timer)
              resolve()
            } else watch()
          }
          w.onerror = (e) => reject(Error(e.message))
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer)
              reject(signal.reason)
            },
            { once: true },
          )
          w.postMessage({
            type: "run",
            code: version.code,
            start: start + Math.floor((size * i) / pool),
            end: start - 1 + Math.floor((size * (i + 1)) / pool),
          })
        }),
    ),
  )
    .then(() => rows)
    .finally(() => jobs.forEach((stop) => stop()))
}
export function studio(files, applyFix) {
  const original = JSON.stringify(files)
  let current,
    previous,
    latest,
    controller,
    locked = true,
    dirty = false,
    trialing = false
  let replay,
    caseData,
    seed = 1,
    playing = false,
    frame,
    timer,
    sent = false,
    wanted = 0,
    firstFix
  const clearReplay = () => {
    pause()
    replay?.terminate()
    replay = null
    clearTimeout(timer)
    caseData = null
    $("tape").disabled = $("casePlay").disabled = $("caseTime").disabled = true
  }
  const syncDownloads = downloads(compiler)
  const jump = (target, anchor = "center") =>
    target.scrollIntoView({
      block: anchor,
      behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "instant" : "smooth",
    })
  $("editStep").onclick = () => jump(document.querySelector(".workbench"))
  $("testStep").onclick = () => {
    $("batch").click()
    jump(document.querySelector(".botTest"), "start")
  }
  $("fixStep").onclick = () => {
    $("fix").click()
    jump(document.querySelector(".botTest"), "start")
  }
  $("compareStep").onclick = () => jump($("results"), "start")
  $("exportStep").onclick = $("exportRun").onclick = () => jump($("exports"))
  function controls() {
    const busy = locked || dirty || !current || !!controller
    $("batch").disabled = busy
    const compared = latest && previous && latest.source !== previous.source && !controller
    $("exportRun").hidden = !compared
    $("exportRun").textContent = "Choose export ↑"
    syncDownloads(dirty ? null : current, busy)
    $("trial").disabled = busy || trialing
    $("fix").disabled = busy
    $("cancelRun").hidden = $("progress").hidden = !controller
    $("fix").hidden = !(
      latest &&
      latest.source === current?.source &&
      latest.losses &&
      !dirty &&
      files["src/quiver.blood"].includes("if policy == LEAD {")
    )
    $("testStep").disabled = busy
    $("fixStep").disabled = busy || $("fix").hidden
    $("compareStep").disabled = !compared
    const step =
      dirty || locked || (!latest && !controller && current?.source === original)
        ? "editStep"
        : compared
          ? "compareStep"
          : !$("fix").hidden
            ? "fixStep"
            : "testStep"
    for (const button of document.querySelectorAll(".workSteps button")) {
      if (button.id === step) button.setAttribute("aria-current", "step")
      else button.removeAttribute("aria-current")
    }
    $("batch").className = compared ? "link" : "btn"
    $("batch").textContent = compared
      ? "Verify again"
      : previous && previous.source !== current?.source
        ? "Retest 10,000 rounds →"
        : "Test 10,000 rounds →"
  }
  function pause() {
    playing = false
    cancelAnimationFrame(frame)
    $("casePlay").textContent = "▶ Replay"
  }
  function invalidate() {
    controller?.abort()
    clearReplay()
    $("results").hidden = true
    $("trialLog").replaceChildren()
    $("trialResult").hidden = true
    $("trialProof").onclick = null
    if (latest) previous = latest
    latest = null
    controls()
  }
  function error(e) {
    $("buildError").textContent = e.message
  }
  async function run() {
    if (locked || dirty || controller || !current) return
    clearReplay()
    $("results").hidden = true
    $("buildError").textContent = ""
    const job = (controller = new AbortController()),
      version = current
    controls()
    const start = performance.now()
    const update = (done) => {
      $("progress").firstElementChild.style.width = (done / count) * 100 + "%"
      task("Running · Snap", fmt(done) + " / 10,000 rounds")
    }
    update(0)
    try {
      const rows = await batch(version, update, job.signal)
      if (job.signal.aborted) return
      const elapsed = performance.now() - start
      let holdout
      if (previous && previous.source !== version.source) {
        task("Cross-check", "Trying 1,000 new rounds…")
        holdout = await batch(version, () => {}, job.signal, count + 1, 1000)
      }
      const sourceHash = await digest(version.source)
      const tool = (await compiler).compiler
      if (job.signal.aborted || current !== version) return
      const wins = rows.filter((r) => r.outcome === "win").length
      const losses = rows.filter((r) => r.outcome === "loss").length
      latest = { ...version, sourceHash, tool, rows, wins, losses, elapsed, holdout }
      summarize()
    } catch (e) {
      if (!job.signal.aborted) {
        error(e)
        task("Test stopped", e.message)
      }
    } finally {
      if (controller === job) controller = null
      controls()
    }
  }
  $("batch").onclick = run
  $("cancelRun").onclick = () => {
    controller?.abort()
    task("Cancelled", "Run again when ready. No partial results were saved.")
  }
  $("fix").onclick = async () => {
    task("02 / Edit & reload", "Changing Snap’s aim to include the arrow’s flight time…")
    try {
      await applyFix()
      if (!dirty) await run()
    } catch (e) {
      error(e)
      task("Edit needed", e.message)
    }
  }
  function summarize() {
    const { rows, wins, losses, elapsed } = latest
    const compare = !!previous && previous.source !== latest.source
    const fixed = [],
      regressed = []
    const canvas = $("map"),
      ctx = canvas.getContext("2d")
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    // Every column represents a group of neighboring seeds. Draw the actual
    // proportion of each outcome, keeping isolated failures visible.
    const bins = Array.from({ length: 700 }, () => [0, 0, 0, 0])
    for (const [i, r] of rows.entries()) {
      const old = compare && previous.rows[i].outcome
      const win = r.outcome === "win"
      if (old === "loss" && win) fixed.push(r.seed)
      if (old === "win" && !win) regressed.push(r.seed)
      bins[Math.floor((i * 700) / count)][r.outcome === "running" ? 3 : !win ? 2 : old === "loss" ? 1 : 0]++
    }
    bins.forEach((bin, i) => {
      let y = 60
      for (const [n, v] of bin.entries()) {
        const h = (v * 60) / bin.reduce((a, b) => a + b, 0)
        ctx.fillStyle = ["#84858d", "#13b68d", "#f63446", "#f4aa31"][n]
        ctx.fillRect(i * 2, y - h, 1.6, h)
        y -= h
      }
    })
    firstFix = fixed[0]
    $("wonKey").hidden = !fixed.length
    $("idleKey").hidden = wins + losses === count
    const aimLine = (v) =>
      JSON.parse(v.source)
        ["src/quiver.blood"].split("\n")
        .find((l) => l.includes("let wait ="))
        ?.trim()
    const before = compare && aimLine(previous),
      after = aimLine(latest)
    $("change").hidden = !before || !after || before === after
    if (!$("change").hidden) {
      $("explainAim").textContent =
        before.replace("if policy == LEAD {", "if policy == LEAD || policy == SNAP {") === after
          ? "Snap now predicts where the ring will be when the arrow arrives."
          : "Aim calculation in quiver.blood"
      $("oldLine").textContent = "− " + before
      $("newLine").textContent = "+ " + after
    }
    $("counts").textContent =
      (compare ? fmt(previous.wins) + " → " : "") +
      fmt(wins) +
      " wins  /  " +
      fmt(losses) +
      " losses" +
      (wins + losses < count ? "  /  " + fmt(count - wins - losses) + " unfinished" : "")
    const extras = latest.holdout
    const unchanged = compare ? rows.filter((r, i) => r.outcome === previous.rows[i].outcome).length : undefined
    $("deltaRuns").textContent =
      (compare ? fmt(fixed.length) + " losses fixed · " + fmt(regressed.length) + " wins lost · " : "") +
      fmt(elapsed / 1000, 2) +
      " s · " +
      latest.sourceHash.slice(0, 8)
    $("holdout").hidden = !extras
    if (extras)
      $("holdout").textContent =
        "1,000 new rounds · " + fmt(extras.filter((r) => r.outcome === "win").length) + " / 1,000 wins"
    $("changedSeed").hidden = !firstFix
    $("regression").hidden = !regressed.length
    $("regression").onclick = () => show(regressed.find((n) => n > seed) || regressed[0])
    $("nextLoss").hidden = !losses
    $("results").hidden = false
    if (compare)
      task(
        regressed.length ? "03 / Lost wins" : "03 / Verified",
        "Snap played the same 10,000 rounds. " +
          (regressed.length
            ? "Inspect the lost wins before you ship."
            : "Compare the replays or export a standalone web game."),
      )
    else
      task(
        "02 / Watch a replay",
        losses
          ? "The ring moves while the arrow flies. Change the code so Snap aims where the ring will be."
          : "Try another rule in the editor and test the same rounds.",
      )
    $("report").onclick = () => {
      const summary = ({ rows, sourceHash, tool, elapsed, holdout }) => ({
        holdout,
        sourceHash,
        tool,
        elapsedMs: elapsed,
        policy: "snap",
        rows,
      })
      download(
        JSON.stringify({
          game: "quiver",
          start: 1,
          count,
          previous: compare ? summary(previous) : undefined,
          current: summary(latest),
          fixed,
          regressed,
          unchanged,
        }),
        "quiver-playtest.json",
      )
    }
    const target = regressed[0] || firstFix || rows.find((r) => r.outcome === "loss")?.seed || 1
    show(target)
    const journey = document.querySelector(".journey")
    const top = journey.getBoundingClientRect().top
    if (top > innerHeight * 0.23 && top < innerHeight)
      journey.scrollIntoView({
        behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "instant" : "smooth",
        block: "start",
      })
  }
  function seek(at) {
    if (!caseData) return
    wanted = Math.max(0, Math.min(+$("caseTime").max, Math.round(at)))
    $("caseTime").value = wanted
    if (!sent) {
      sent = true
      replay.postMessage({ type: "frame", tick: wanted })
    }
  }
  function play(from) {
    pause()
    const begin = performance.now()
    playing = true
    $("casePlay").textContent = "Ⅱ Pause"
    function step(now) {
      const at = from + (now - begin) * 0.12
      seek(at)
      if (at >= +$("caseTime").max) return pause()
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }
  function show(value) {
    clearReplay()
    seed = value
    const pair = previous && previous.source !== latest.source
    const versions = pair ? [previous, latest] : [latest]
    const ids = ["beforeShot", "afterShot"]
    $("caseSeed").value = seed
    $("caseSeed").nextElementSibling.style.left = ((seed - 1) / (count - 1)) * 100 + "%"
    $("picked").textContent = "Round " + fmt(seed)
    $("afterShot").parentElement.hidden = !pair
    document.querySelector(".comparison").classList.toggle("single", !pair)
    $("caseNote").textContent = "Verifying replay…"
    for (const id of ids) $(id).getContext("2d").clearRect(0, 0, 320, 180)
    const active = (replay = worker())
    function failed(message) {
      clearReplay()
      $("caseNote").textContent = message
    }
    timer = setTimeout(() => failed("Replay timed out."), 8500)
    active.onerror = (e) => failed(e.message)
    active.onmessage = ({ data }) => {
      if (replay !== active) return
      if (data.error) return failed(data.error)
      if (data.cases) {
        clearTimeout(timer)
        caseData = data.cases
        sent = false
        $("tape").disabled = $("casePlay").disabled = $("caseTime").disabled = false
        $("caseTime").max = Math.max(...caseData.map((c) => c.row.ticks))
        caseData.forEach(({ row }, i) => {
          $(i ? "secondTitle" : "firstTitle").textContent =
            (pair ? (i ? "After" : "Before") : "Snap") +
            " / " +
            row.outcome +
            " · " +
            row.hits +
            (row.hits === 1 ? " hit" : " hits")
        })
        const from = Math.max(0, (caseData[0].releases[1] ?? caseData[0].releases[0] ?? 15) - 9)
        $("caseNote").textContent =
          (pair ? "Both recordings verified. " : "Recording verified. ") +
          (caseData[0].releases.length
            ? "Shots fired at " + caseData[0].releases.map((t) => fmt(t / 60, 2) + "s").join(", ") + ". "
            : "") +
          "Playback at 2× speed."
        if (matchMedia("(prefers-reduced-motion:reduce)").matches) seek(from)
        else play(from)
      } else {
        sent = false
        data.frames.forEach((pixels, i) =>
          $(ids[i])
            .getContext("2d")
            .putImageData(new ImageData(pixels, 320, 180), 0, 0),
        )
        $("caseTick").textContent = "Tick " + data.tick + " · " + fmt(data.tick / 60, 2) + "s"
        if (wanted !== data.tick) seek(wanted)
      }
    }
    active.postMessage({
      type: "case",
      seed,
      samples: versions.map((v) => ({ row: v.rows[seed - 1], code: v.code })),
    })
  }
  $("tape").onclick = () =>
    download(caseData.at(-1).row.bytes, "quiver-" + seed + "-" + latest.sourceHash.slice(0, 8) + ".qvr")
  $("casePlay").onclick = () => (playing ? pause() : play(wanted >= +$("caseTime").max ? 0 : wanted))
  $("caseTime").oninput = () => {
    pause()
    seek(+$("caseTime").value)
  }
  let debounce
  $("caseSeed").oninput = () => {
    clearTimeout(debounce)
    const n = +$("caseSeed").value
    debounce = setTimeout(() => {
      if (latest && !controller) show(n)
    }, 80)
  }
  $("nextLoss").onclick = () =>
    show(
      (
        latest.rows.find((r) => r.seed > seed && r.outcome === "loss") ||
        latest.rows.find((r) => r.outcome === "loss")
      ).seed,
    )
  $("changedSeed").onclick = () => show(firstFix)
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) pause()
  }).observe($("build"))
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause()
  })
  $("trial").onclick = async () => {
    const version = current
    trialing = true
    $("trialResult").hidden = true
    controls()
    $("trialLog").textContent = "Signing three releases and checking the installed pages in Chromium…"
    try {
      const log = await (await request("/trial", JSON.parse(version.source))).json()
      if (version !== current || dirty) return
      renderTrial(log)
    } catch (e) {
      if (version === current && !dirty) $("trialLog").textContent = e.message
    } finally {
      trialing = false
      controls()
    }
  }
  return {
    handoff() {
      const saved = !dirty && latest?.source === current?.source && caseData?.at(-1)?.row
      const n = saved?.seed ?? 2
      const files = {}
      const lines = [
        "# Quiver playtest",
        "",
        "Use a fresh Rend checkout. Put this folder at examples/quiver. Start at the repository root.",
        "",
        "Reproduce the round below. Check Snap’s aim against the moving ring without changing the hit rules. Compare the original result and any change on the same seeds.",
        "",
      ]
      if (saved) {
        const file = "round-" + n + ".qvr"
        files[file] = saved.bytes
        lines.push(
          "Source SHA-256 " + latest.sourceHash,
          "Seed " + n + " · " + saved.outcome + " · final world hash " + saved.hash,
          "",
          "./rend replay quiver examples/quiver/" + file,
        )
      } else lines.push("The ZIP holds the editor contents. Compile them before testing.")
      lines.push(
        "",
        "./rend playtest quiver --seed " + n + " --policy snap",
        "./rend playtest quiver --policy snap --trials 10000",
        "",
      )
      files["PLAYTEST.md"] = lines.join("\n")
      return files
    },
    install(source, code) {
      if (current?.source !== source || controller) invalidate()
      current = { source, code }
      dirty = JSON.stringify(files) !== source
      if (dirty) task("Edit in progress", "Apply your code changes before testing or exporting.")
      else if (previous && previous.source !== source && !controller)
        task("03 / Verify", "Test the same 10,000 rounds with your new code.")
      else if (!latest)
        task(
          "01 / Playtest",
          "Snap is a bot that aims straight at the ring. How often can it hit three rings with five arrows?",
        )
      controls()
    },
    dirty(value) {
      dirty = value
      if (value) {
        invalidate()
        task("Edit in progress", "Apply your code changes before testing or exporting.")
      } else if (!latest) task("01 / Playtest", "Let Snap play 10,000 rounds of your game.")
      controls()
    },
    lock(value) {
      locked = value
      controls()
    },
  }
}
