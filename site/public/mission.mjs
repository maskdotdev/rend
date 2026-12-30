import { $, near } from "./common.mjs"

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
