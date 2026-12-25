import { $, download, game, near, paint, request } from "./common.mjs"

// Show the exact example a developer or an agent can reproduce from a
// checkout. No second implementation of Quiver or its bots lives on the page.
async function start() {
  const { runs, commands, at } = await (await request("/fork.json")).json()
  const players = await Promise.all(
    runs.map(async (run, i) => {
      const world = await game("quiver")
      const bytes = Uint8Array.from(atob(run.recording), (c) => c.charCodeAt(0))
      const tape = world.codec.openTape(bytes)
      const canvas = $(i ? "forkedRun" : "originalRun")
      let position = -1
      function advance(tick) {
        const to = Math.min(tape.length, tick)
        if (position < 0 || position > to) {
          position = 0
          world.reset(tape.seed, tape.profile, tape.version)
        }
        while (position < to) world.tick(...tape.at(position++))
        paint(canvas, world)
      }
      advance(tape.length)
      if (
        world.codec.worldHash(world.s) !== tape.finalHash ||
        tape.finalHash !== run.hash ||
        world.outcome() !== run.outcome
      )
        throw Error("Rend could not reproduce both recordings. Run the Quiver checks before comparing them.")
      return { advance, tape, bytes }
    }),
  )
  const [a, b] = players.map((p) => p.tape)
  for (let i = 0; i <= at; i++)
    if ((a.at(i).join() === b.at(i).join()) !== i < at) throw Error("Unexpected fork position")
  const total = Math.max(a.length, b.length)
  const slider = $("forkTime")
  slider.max = total
  let frame,
    playing = false
  function show(n) {
    players.forEach((p) => p.advance(n))
    slider.value = n
    $("forkTick").textContent = "Tick " + n
  }
  function pause() {
    playing = false
    cancelAnimationFrame(frame)
    $("playFork").textContent = "▶ Replay"
  }
  $("playFork").onclick = () => {
    if (playing) return pause()
    const from = +slider.value === total ? 0 : +slider.value
    const start = performance.now()
    playing = true
    $("playFork").textContent = "Ⅱ Pause"
    function draw(now) {
      const n = Math.min(total, from + Math.floor(Math.max(0, now - start) * 0.06))
      show(n)
      if (n === total) pause()
      else frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
  }
  slider.oninput = () => {
    pause()
    show(+slider.value)
  }
  $("getLoss").onclick = () => download(players[0].bytes, "miss.qvr")
  $("getWin").onclick = () => download(players[1].bytes, "hit.qvr")
  $("forkEvidence").textContent =
    "At tick " +
    at +
    ", release the arrow and let the Lead bot finish. " +
    "The same round goes from " +
    runs[0].hits +
    " hit to " +
    runs[1].hits +
    ". Both replays verified."
  const task =
    "In a clean Rend checkout, reproduce Quiver’s loss on seed 2. Fork the recording at tick " +
    at +
    " and compare the two verified outcomes. Explain how the bot could aim ahead of a moving ring without changing the hit rules.\n\n" +
    commands
  $("agentTask").textContent = task
  $("copyTask").onclick = async () => {
    try {
      await navigator.clipboard.writeText(task)
      $("copyTask").textContent = "Copied ✓"
    } catch {
      $("protocol").open = true
      const selection = getSelection()
      selection.removeAllRanges()
      selection.selectAllChildren($("agentTask"))
      $("copyTask").textContent = "Task selected"
    }
  }
  // Open on the last frames, so visitors see the loss and win immediately.
  show(total)
  for (const name of ["forkTime", "playFork", "getLoss", "getWin", "copyTask"]) $(name).disabled = false
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) pause()
  }).observe($("duet"))
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause()
  })
}
near("mission", () =>
  start().catch((error) => {
    $("forkEvidence").textContent = error.message
  }),
)
