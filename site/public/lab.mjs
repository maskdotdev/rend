import { cartridge } from "./arcade.mjs"
import { $, fmt, download, game, paint } from "./common.mjs"
export async function init() {
  let selected = "riftfall",
    running
  const results = new Map()
  const buttons = [...$("labGame").children]
  // Recreate one of the measured frames outside the timing worker. Each input
  // corresponds to the state immediately before its timed draws.
  const players = new Map()
  const sample = $("sample")
  // Change the chart window only. Keep all 120 measurements, the original
  // sample numbers and the input prefix for replay and downloaded evidence.
  const skipFirst = $("skipFirst")
  const startIndex = () => (skipFirst.checked ? 1 : 0)
  function selectPeak() {
    const times = results.get(selected)?.timesMs
    const start = startIndex()
    sample.min = 1 + start
    if (!times) return
    const visible = times.slice(start)
    sample.value = start + visible.indexOf(Math.max(...visible)) + 1
  }
  skipFirst.onchange = () => {
    selectPeak()
    render()
  }
  let scheduled
  function inspect() {
    const info = results.get(selected)
    const world = players.get(selected)
    if (!world || !info || running) return
    const index = Number(sample.value)
    $("sampleFrame").hidden = Boolean(info.packetCounts)
    $("packetSample").hidden = !info.packetCounts
    if (info.packetCounts) {
      if (world.canvas.parentElement !== $("packetSample")) $("packetSample").replaceChildren(world.canvas)
      const game = world.game
      game.send(0, 4, 0, false)
      game.send(0, 13, 1, false)
      for (let left = index; left > 0; left -= 8) game.send(Math.min(left, 8), 0, 0, false)
      game.send()
      if (game.hash !== info.hashes[index - 1]) {
        $("labError").textContent = "This frame does not match the measured run."
        return
      }
      $("sampleTime").title = game.packets + " draw packets · " + game.hash
    } else {
      $("sampleTime").title = ""
      const profile = world.startProfile(world.project.policies.indexOf(info.agent))
      let seed = 1
      world.reset(seed, profile)
      for (let tick = 0; tick < index; tick++) {
        if (world.outcome() !== "running") world.reset(++seed, profile)
        world.tick(info.inputs[tick])
      }
      if (index === info.inputs.length && world.codec.worldHash(world.s) !== info.finalHash) {
        $("labError").textContent = "The replay does not match the measured run."
        return
      }
      const canvas = $("sampleFrame")
      if (canvas.width !== info.resolution[0]) [canvas.width, canvas.height] = info.resolution
      paint(canvas, world)
    }
    $("sampleTick").textContent = "Sample " + index + " / 120"
    $("sampleTime").textContent = info.timesMs[index - 1]
      ? fmt(info.timesMs[index - 1], 3) + " ms"
      : "Below timer resolution"
    $("cursor").style.left = ((index - startIndex() - 0.5) / (120 - startIndex())) * 100 + "%"
    sample.setAttribute("aria-valuetext", $("sampleTick").textContent + ", " + $("sampleTime").textContent)
  }
  sample.oninput = () => {
    cancelAnimationFrame(scheduled)
    scheduled = requestAnimationFrame(inspect)
  }
  sample.onpointermove = (e) => {
    if (e.pointerType !== "mouse" || sample.disabled) return
    sample.value = startIndex() + Math.ceil((e.offsetX / sample.clientWidth) * (120 - startIndex()))
    sample.oninput()
  }
  function render() {
    const info = results.get(selected)
    const times = info?.timesMs || [],
      sorted = Array.from(times).sort((a, b) => a - b)
    const start = startIndex()
    const viewed = times.slice(start)
    const max = Math.max(0.001, ...viewed)
    const stride = 610 / (120 - start)
    $("firstDraw").hidden = !info
    $("firstTime").textContent = info
      ? times[0]
        ? "(" + fmt(times[0], 3) + " ms)"
        : "(below timer resolution)"
      : ""
    skipFirst.disabled = !info || Boolean(running)
    sample.disabled = !info || Boolean(running)
    $("cursor").hidden = sample.disabled
    $("sampleView").hidden = !info
    if (info && !running) inspect()
    $("plot").innerHTML =
      [0, 40, 80, 120, 160]
        .map((y) => '<path stroke="currentColor" opacity=".25" stroke-dasharray="3 4" d="M0 ' + y + 'H610"/>')
        .join("") +
      (viewed.length
        ? viewed
            .map(
              (t, i) =>
                '<rect fill="' +
                (t > sorted[112] ? "#fc4051" : "currentColor") +
                '" x="' +
                i * stride +
                '" width="3.5" y="' +
                (160 - (t / max) * 156) +
                '" height="' +
                ((t / max) * 156 + 1) +
                '"><title>Sample ' +
                (start + i + 1) +
                " · " +
                fmt(t, 3) +
                " ms</title></rect>",
            )
            .join("")
        : '<path d="M0 158H610" stroke="#fe3749" stroke-width="2"/>')
    $("peak").textContent = info ? "Max " + fmt(max, 3) + " ms" : ""
    $("samples").textContent = info ? (start ? "2–120" : "1–120") + " · ms per draw" : "Frame time · ms"
    $("rate").textContent = info ? fmt((info.ticks * 1000) / info.elapsedMs) : "—"
    $("saveBench").disabled = !info
    $("labStatus").textContent = running ? "Running…" : info ? "Complete" : "Ready"
    $("measure").textContent = running ? "Measuring…" : info ? "Run again ↻" : "Run benchmark →"
    $("measure").disabled = Boolean(running)
    const size = (n) => (n ? fmt(n / 1024, 1) + " KiB" : "None")
    const ms = (n) => (n === 0 ? "Below timer resolution" : fmt(n, 3) + " ms")
    const packets = selected === "foxfire" || selected === "driftline"
    if (packets)
      $("samples").textContent = $("samples").textContent.replace("ms per draw", "ms to build draw list")
    $("plot").setAttribute(
      "aria-label",
      packets ? "CPU time to build a draw list at each tick" : "Time per offscreen draw at each tick",
    )
    const numbers = [
      ["Wasm module", info ? size(info.moduleBytes) : "—"],
      ["Packed artwork", info ? size(info.packedArtBytes) : "—"],
      packets
        ? ["Most draws in one frame", info ? fmt(Math.max(...info.packetCounts)) : "—"]
        : ["Wasm memory", info ? fmt(info.memoryBytes / 1048576, 2) + " MiB" : "—"],
      ["Frame size", selected === "quiver" ? "320 × 180" : "960 × 540"],
      [
        packets ? "Median draw list time" : "Median draw time",
        info ? ms((sorted[59] + sorted[60]) / 2) : "—",
      ],
      [
        packets ? "Draw list time, 95th percentile" : "Draw time, 95th percentile",
        info ? ms(sorted[113]) : "—",
      ],
    ]
    $("numbers").innerHTML = numbers
      .map(([label, value]) => "<div><dt>" + label + "</dt><dd>" + value + "</dd></div>")
      .join("")
    for (const b of buttons) {
      b.disabled = Boolean(running)
      b.setAttribute("aria-pressed", b.dataset.game === selected)
    }
  }
  function run() {
    if (running) return
    $("labError").textContent = ""
    const worker = (running = new Worker("/measure.mjs", { type: "module" }))
    render()
    const done = async (info) => {
      clearTimeout(timeout)
      worker.terminate()
      try {
        if (info.error) throw Error(info.error)
        if (!players.has(selected)) {
          if (info.packetCounts) {
            const canvas = document.createElement("canvas")
            canvas.width = 960
            canvas.height = 540
            canvas.setAttribute("aria-label", selected + " at the selected sample")
            const compiled = await cartridge(canvas, selected)
            canvas.addEventListener("webglcontextrestored", async () => {
              await compiled.prepare()
              inspect()
            })
            players.set(selected, { game: compiled, canvas })
          } else players.set(selected, await game(selected))
        }
        results.set(selected, info)
        if (selected === "riftfall") {
          $("worldRate").textContent = fmt((info.ticks * 1000) / info.elapsedMs)
          $("moduleSize").textContent = fmt(info.moduleBytes / 1024, 1) + " KiB"
        }
        selectPeak()
      } catch (e) {
        $("labError").textContent = e.message
        if (selected === "riftfall" && !results.has(selected)) {
          $("worldRate").textContent = $("moduleSize").textContent = "Unavailable"
        }
      }
      running = null
      render()
    }
    const timeout = setTimeout(
      () => done({ error: "Measurement timed out. Keep this tab visible and try again." }),
      20000,
    )
    worker.onmessage = (e) => done(e.data)
    worker.onerror = (e) => done({ error: e.message })
    worker.postMessage(selected)
  }
  $("measure").onclick = run
  buttons.forEach(
    (b) =>
      (b.onclick = () => {
        selected = b.dataset.game
        selectPeak()
        render()
        if (!results.has(selected)) run()
      }),
  )
  $("saveBench").onclick = () =>
    download(JSON.stringify(Object.fromEntries(results), null, 2), "rend-measurements.json")
  function native(memory) {
    $("memory").setAttribute("aria-pressed", memory)
    $("render").setAttribute("aria-pressed", !memory)
    const values = memory
      ? [
          ["CPU", 9.08],
          ["Metal", 62.33],
        ]
      : [
          ["CPU raster", 51.5],
          ["Metal submission to completion", 387.6],
        ]
    $("nativeBars").innerHTML = values
      .map(
        ([key, v]) =>
          '<div class="pair"><span>' +
          key +
          "</span><strong>" +
          v +
          (memory ? " MiB" : " µs") +
          '</strong></div><div class="bar"><i style="width:' +
          (v / values[1][1]) * 100 +
          '%"></i></div>',
      )
      .join("")
  }
  $("memory").onclick = () => native(true)
  $("render").onclick = () => native(false)
  native(true)
  render()
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect()
        if (!results.size && !running) run()
      }
    },
    { threshold: 0.04 },
  )
  observer.observe($("mission"))
  observer.observe($("lab"))
}
