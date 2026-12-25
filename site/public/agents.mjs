import { $, game, request, paint, fmt, title, download } from "./common.mjs"
export async function init() {
  const [a, b, baseline] = await Promise.all([
    game("riftfall"),
    game("riftfall"),
    request("/baseline.json").then((r) => r.json()),
  ])
  const worlds = [a, b],
    names = ["A", "B"],
    canvases = [$("left"), $("right")]
  let results,
    tracks,
    frame = 0,
    raf = 0,
    longest = 0,
    seed,
    playing = false
  const choices = a.project.policies.filter((p) => !["breach", "eclipse"].includes(p))
  for (const side of names) for (const p of choices) $("policy" + side).add(new Option(title(p), p))
  $("policyA").value = baseline[0].policy
  $("policyB").value = baseline[1].policy
  function stop() {
    cancelAnimationFrame(raf)
    playing = false
    $("match").textContent = frame === longest ? "↺ Replay both" : "▶ Watch both"
  }
  function seek(to) {
    for (const [i, world] of worlds.entries()) {
      const { keys, profile, label } = tracks[i]
      if (to < frame) world.reset(seed, profile)
      for (let n = to < frame ? 0 : frame; n < Math.min(to, keys.length); n++) world.tick(keys[n])
      paint(canvases[i], world)
      const { health } = world.observe()
      const status = world.outcome()
      $("state" + names[i]).textContent = status === "running" ? health + " HP" : status
      $("agent" + names[i]).textContent = label + " · " + fmt(Math.min(to, keys.length))
    }
    frame = to
    $("seek").value = to
    $("position").textContent = (frame / 60).toFixed(1) + "s"
  }
  // Regenerate the two input streams and verify them against the native worker.
  // From then on, seeking only replays ordinary keys, never synthesized pictures.
  function load(value) {
    stop()
    seed = value
    $("seed").value = seed
    $("match").disabled = true
    tracks = worlds.map((world, i) => {
      const report = results[i],
        row = report.rows[seed - report.seed]
      const policy = world.project.policies.indexOf(report.policy),
        profile = world.startProfile(policy)
      world.reset(seed, profile)
      const keys = new Uint32Array(row.inputs),
        tape = new world.codec.Tape(seed, profile)
      for (let n = 0; n < row.inputs; n++) {
        keys[n] = world.agent(policy)
        world.tick(keys[n])
        tape.append(keys[n], 0, 0)
      }
      if (world.codec.worldHash(world.s) !== row.hash || world.outcome() !== row.outcome)
        throw Error("Native and browser runs diverged for " + report.policy + " at seed " + seed + ".")
      const recording = tape.encode(world.s)
      $("run" + names[i]).onclick = () =>
        download(recording, "riftfall-" + row.seed + "-" + report.policy + ".rfr")
      world.reset(seed, profile)
      return { keys, profile, label: title(report.policy) }
    })
    const row = seed - results[0].seed
    $("pick").value = seed
    $("pick").nextElementSibling.style.left = ((row + 0.5) * 100) / results[0].runs + "%"
    $("seedDetail").textContent =
      "Seed " +
      seed +
      " · " +
      results.map((r) => title(r.policy) + " " + r.rows[row].dodges).join(" / ") +
      " perfect dodges"
    longest = Math.max(...tracks.map((t) => t.keys.length))
    $("seek").max = longest
    frame = 0
    seek(Math.min(640, Math.floor(longest / 3)))
    $("match").disabled = false
    stop()
  }
  function showSeeds([left, right]) {
    const deltas = left.rows.map((r, i) => Math.abs(r.dodges - right.rows[i].dodges))
    const max = Math.max(...deltas),
      first = left.seed,
      last = first + left.runs - 1
    const gaps = $("gaps"),
      ctx = gaps.getContext("2d")
    ctx.clearRect(0, 0, gaps.width, gaps.height)
    const stride = gaps.width / deltas.length
    deltas.forEach((value, i) => {
      const h = 4 + (76 * value) / (max || 1)
      ctx.fillStyle = value === max && max > 0 ? "#fa2b3e" : "#84827b"
      ctx.fillRect(i * stride, gaps.height - h, Math.max(1, stride - 1), h)
    })
    $("seedSpan").textContent = "Dodge gap · Seeds " + fmt(first) + "–" + fmt(last)
    $("pick").min = first
    $("pick").max = last
    $("widest").onclick = () => load(first + deltas.indexOf(max))
    let pending
    $("pick").oninput = (e) => {
      const target = +e.target.value
      cancelAnimationFrame(pending)
      pending = requestAnimationFrame(() => load(target))
    }
  }
  function show(reports) {
    results = reports
    const [left, right] = reports
    const same = left.wins === right.wins
    $("finding").textContent =
      (same
        ? "Both bots won " + fmt(left.wins) + " of " + fmt(left.runs) + " runs."
        : title(left.policy) +
          " won " +
          fmt(left.wins) +
          " of " +
          fmt(left.runs) +
          " runs. " +
          title(right.policy) +
          " won " +
          fmt(right.wins) +
          ".") +
      " " +
      title(left.policy) +
      " made " +
      fmt(left.metrics.perfectDodges) +
      " perfect dodges. " +
      title(right.policy) +
      " made " +
      fmt(right.metrics.perfectDodges) +
      "."
    $("stats").replaceChildren()
    for (const [label, get] of [
      ["Win rate", (r) => (r.wins / r.runs) * 100],
      ["Perfect dodges", (r) => r.metrics.perfectDodges],
      ["Kills", (r) => r.metrics.kills],
      ["Total inputs", (r) => r.inputs],
    ]) {
      const node = document.createElement("div"),
        top = Math.max(...reports.map(get), 1)
      node.innerHTML =
        '<div class="mono">' +
        label +
        "</div>" +
        reports
          .map(
            (r) =>
              '<div class="pair"><span>' +
              title(r.policy) +
              "</span><strong>" +
              fmt(get(r), 2) +
              (label === "Win rate" ? "%" : "") +
              '</strong></div><div class="bar"><i style="width:' +
              (get(r) * 100) / top +
              '%"></i></div>',
          )
          .join("")
      $("stats").append(node)
    }
    $("commands").textContent = reports
      .map(
        (r) =>
          "./rend playtest riftfall --seed " +
          r.seed +
          " --policy " +
          r.policy +
          " --trials " +
          r.runs +
          " --jobs 4",
      )
      .join("\n")
    $("seed").min = left.seed
    $("seed").max = left.seed + left.runs - 1
    showSeeds(reports)
    if (reports === baseline) $("widest").click()
    else load(left.seed)
    $("reports").disabled = false
  }
  $("match").onclick = () => {
    if (playing) return stop()
    if (frame >= longest) seek(0)
    playing = true
    $("match").textContent = "Ⅱ Pause both"
    let now = performance.now(),
      elapsed = 0
    function step(t) {
      elapsed += Math.max(0, Math.min(t - now, 150)) * 0.06 * Number($("speed").value)
      now = t
      if (elapsed >= 1) {
        seek(Math.min(longest, frame + Math.floor(elapsed)))
        elapsed %= 1
      }
      if (frame >= longest) return stop()
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
  }
  $("seek").oninput = (e) => {
    stop()
    seek(+e.target.value)
    stop()
  }
  $("seed").onchange = () => load($("seed").checkValidity() && $("seed").value ? +$("seed").value : seed)
  $("next").onclick = () => load(seed >= +$("seed").max ? +$("seed").min : seed + 1)
  $("reports").onclick = () =>
    download(JSON.stringify(results, null, 2), "rend-" + results[0].seed + "-" + results[0].runs + ".json")
  $("compare").onclick = async () => {
    const button = $("compare")
    $("agentsError").textContent = ""
    stop()
    const payload = {
      seed: +$("first").value,
      count: +$("runs").value,
      a: $("policyA").value,
      b: $("policyB").value,
    }
    const inputs = document.querySelectorAll(
      ".bench-controls select,.bench-controls input,.bench-controls button",
    )
    inputs.forEach((e) => (e.disabled = true))
    button.textContent = "Running " + fmt(payload.count * 2) + " games…"
    try {
      show(await (await request("/compare", payload)).json())
    } catch (e) {
      $("agentsError").textContent = e.message
    } finally {
      button.textContent = "Run comparison →"
      inputs.forEach((e) => (e.disabled = false))
    }
  }
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) stop()
  }).observe($("agents"))
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop()
  })
  show(baseline)
  $("compare").disabled = false
}
