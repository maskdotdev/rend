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
near("build", () =>
  start().catch((error) => {
    $("forkEvidence").textContent = error.message
  }),
)

// Show the actual consequence of a single input. Both runs begin with
// the same 264 steps, and each link replays the exact run in the player.
async function forkFox() {
  const { cartridge, timeline } = await import("./arcade.mjs")
  const { ACTION } = await import("./buttons.mjs")
  const canvas = $("foxBranch")
  const fox = await cartridge(canvas, "foxfire")
  const run = timeline(fox)
  const card = $("lastHeart")
  const decision = 264
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  let frame
  function paint() {
    fox.draw()
    const { tick, hearts } = fox.world
    $("foxTick").textContent = "Tick " + tick
    $("heartCount").textContent = hearts + (hearts === 1 ? " life left" : " lives left")
    $("heartCount").classList.toggle("lost", !hearts)
  }
  function choose(move) {
    cancelAnimationFrame(frame)
    run.reset()
    run.advance(decision)
    if (fox.world.hearts !== 1) throw Error("The saved run no longer reaches the same decision.")
    if (move) run.hold(ACTION)
    $("viewBranch").hidden = true
    card.dataset.branch = "running"
    $("jump").setAttribute("aria-pressed", String(move))
    $("noJump").setAttribute("aria-pressed", String(!move))
    $("forkText").textContent = move ? "Jumping at tick 264…" : "Running past tick 264…"
    const start = performance.now()
    function draw(now) {
      const end = decision + 41
      const target = reduced.matches ? end : Math.min(end, decision + Math.floor((now - start) * 0.026))
      if (target > fox.world.tick) run.advance(target - fox.world.tick)
      paint()
      if (!fox.session.over && fox.world.tick < end) {
        frame = requestAnimationFrame(draw)
        return
      }
      const saved = fox.world.hearts !== 0
      card.dataset.branch = saved ? "saved" : "lost"
      $("forkText").textContent = saved
        ? "The fox cleared the thorns with one life left. Both runs were identical until the jump."
        : "The fox lost its last life at tick " + fox.world.tick + ". Try the same moment with a jump."
      $("viewBranch").href = "/play.html?game=foxfire#run=" + run.encode()
      $("viewBranch").hidden = false
    }
    frame = requestAnimationFrame(draw)
  }
  run.reset()
  run.advance(decision)
  paint()
  $("jump").onclick = () => choose(true)
  $("noJump").onclick = () => choose(false)
  $("jump").disabled = $("noJump").disabled = false
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault()
    cancelAnimationFrame(frame)
    $("jump").disabled = $("noJump").disabled = true
  })
  canvas.addEventListener("webglcontextrestored", async () => {
    await fox.prepare()
    paint()
    $("jump").disabled = $("noJump").disabled = false
  })
}
near("mission", () =>
  forkFox().catch(() => {
    $("forkText").textContent =
      "This interactive example needs WebGL 2. You can also replay the command-line example in Studio."
    $("foxTick").textContent = "Preview unavailable"
  }),
)
