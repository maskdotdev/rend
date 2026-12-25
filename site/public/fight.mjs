import { $, fmt, game, binary, download, paint } from "./common.mjs"
async function ready() {
  const world = await game("riftfall"),
    { Tape, openTape, worldHash } = world.codec
  const original = openTape(await binary("/loss.rfr")),
    cut = original.length - 6
  const thumb = $("thumbnail").getContext("2d")
  function draw() {
    paint($("scene"), world)
    thumb.drawImage($("scene"), 0, 0, thumb.canvas.width, thumb.canvas.height)
  }
  function prefix(n, record, player = world) {
    player.reset(original.seed, original.profile, original.version)
    for (let i = 0; i < n; i++) {
      const input = original.at(i)
      player.tick(...input)
      if (record) record.append(...input)
    }
  }
  prefix(original.length)
  if (worldHash(world.s) !== original.finalHash || world.outcome() !== "loss") throw Error("Recording mismatch")
  const dirs = [
    [5, "Northwest", -45],
    [4, "North", 0],
    [6, "Northeast", 45],
    [1, "West", -90],
    null,
    [2, "East", 90],
    [9, "Southwest", -135],
    [8, "South", 180],
    [10, "Southeast", 135],
  ]
  const buttons = [],
    reduced = matchMedia("(prefers-reduced-motion: reduce)")
  let job = 0,
    current = null,
    branchTicks = 6
  function tryDodge(dir) {
    prefix(cut)
    world.tick(32 | dir[0])
    let length = 1
    while (length < 600 && world.outcome() === "running") {
      world.tick(16)
      length++
    }
    return { length, won: world.outcome() === "win" }
  }
  function display(status, index, label, delta) {
    $("status").textContent = status
    $("count").textContent = fmt(index)
    $("health").textContent = world.observe().health + " HP"
    $("label").textContent = label
    $("delta").textContent = delta
    $("scrub").value = Math.min(180, Math.max(0, index - cut + 180))
    $("needle").style.left =
      (index <= cut
        ? (65.7 * (index - cut + 180)) / 180
        : 65.7 + 34.3 * Math.min(1, (index - cut) / branchTicks)) + "%"
    draw()
  }
  function prompt(title, desc) {
    $("headline").textContent = title
    $("hint").textContent = desc
  }
  function clear() {
    job++
    $("forks").hidden = true
    $("forks").replaceChildren()
    $("scene").removeAttribute("aria-hidden")
    $("search").disabled = false
    $("share").hidden = $("save").hidden = $("end").hidden = $("command").hidden = true
    current = null
    buttons.forEach((b) => b.classList.remove("active"))
  }
  function pause() {
    clear()
    prefix(cut)
    display("Try a dodge", cut, "Last chance", "6 ticks")
    prompt(
      "Pick a dodge.",
      "Rend paused a losing fight just before the last hit. Pick a direction to dodge. Only one saves the knight.",
    )
  }
  function open(focus = true) {
    $("intro").hidden = true
    $("stage").hidden = false
    $("frameLink").setAttribute("aria-label", "Back to the illustration")
    $("play").classList.add("playing")
    if (focus) $("headline").focus({ preventScroll: true })
    if (
      $("play").getBoundingClientRect().top < document.querySelector(".mast").offsetHeight - 4 ||
      matchMedia("(max-width:850px)").matches
    )
      $("play").scrollIntoView({ block: "start", behavior: "instant" })
  }
  function close() {
    pause()
    $("stage").hidden = true
    $("intro").hidden = false
    $("frameLink").setAttribute("aria-label", "Open the replay at this frame")
    $("play").classList.remove("playing")
    $("challenge").focus({ preventScroll: true })
  }
  function run(dir) {
    clear()
    const id = job
    const record = dir ? new Tape(original.seed, original.profile, original.version) : null
    branchTicks = dir ? tryDodge(dir).length : original.length - cut
    let i = dir ? cut : cut - 120
    prefix(i, record)
    if (dir) dir.button.classList.add("active")
    prompt(
      dir ? dir[1] + "." : "Original run.",
      dir ? "The knight dodges and holds attack." : "Watch the last two seconds of the recorded fight.",
    )
    const start = performance.now()
    function update(time) {
      if (id !== job) return
      const goal = (dir ? cut : cut - 120) + Math.floor(Math.max(0, time - start) * 0.06)
      while (i < goal && world.outcome() === "running") {
        if (i >= cut + 600 || (!dir && i >= original.length)) throw Error("Unexpected replay length")
        const input = dir ? [i === cut ? dir[0] | 32 : 16, 0, 0] : original.at(i)
        world.tick(...input)
        if (record) record.append(...input)
        i++
      }
      if (world.outcome() === "running") {
        display(dir ? "Playing" : "Replay", i, dir ? "Dodge" : "Original", dir ? dir[1] : "Playing")
        requestAnimationFrame(update)
        return
      }
      const win = world.outcome() === "win",
        hp = world.observe().health
      if (!dir && worldHash(world.s) !== original.finalHash) throw Error("Replay mismatch")
      display(win ? "Victory" : "Defeat", i, dir ? dir[1] : "Original", hp + " HP")
      $("verdict").textContent = win ? "Victory." : "Defeat."
      $("receipt").textContent = (dir ? dir[1] + " dodge" : "Original recording") + " / " + hp + " HP left"
      $("end").hidden = false
      if (dir) {
        dir.button.classList.add(win ? "won" : "tried")
        current = { bytes: record.encode(world.s), name: "riftfall-46-" + dir[1].toLowerCase() + ".rfr" }
        $("share").hidden = $("save").hidden = false
        $("share").textContent = "Copy local link"
        prompt(
          win ? "You won." : "Close call.",
          win
            ? dir[1] + " won with " + hp + " HP left. Save your winning replay. The original is still here."
            : "You dodged the charge, but the next hit killed you. Try a different direction.",
        )
      } else
        prompt("Defeat.", "Try a different dodge just before the last hit. The knight will keep attacking.")
    }
    requestAnimationFrame(update)
  }
  for (const dir of dirs) {
    if (!dir) {
      $("compass").insertAdjacentHTML(
        "beforeend",
        '<span class="center"><svg viewBox="0 0 32 32"><path fill="currentColor" d="M16 2 30 16 16 30 2 16Z"/><path fill="#f6f5ee" d="M16 10 22 16 16 22 10 16Z"/></svg></span>',
      )
      continue
    }
    const b = document.createElement("button")
    b.setAttribute("aria-label", "Dodge " + dir[1].toLowerCase())
    b.title = dir[1]
    b.innerHTML =
      '<svg style="transform:rotate(' +
      dir[2] +
      'deg)" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.3" fill="none"><path d="M12 22V3M3 12l9-9 9 9"/></svg>'
    b.onclick = () => run(dir)
    dir.button = b
    $("compass").append(b)
    buttons.push(b)
  }
  // Replay the same prefix in eight isolated games, then diverge on one
  // input. Paint through a single full-size buffer so only the small previews
  // stay on the page. Any other replay action cancels the group via job.
  async function compareDodges() {
    pause()
    const id = job
    const grid = $("forks")
    const scratch = document.createElement("canvas")
    scratch.width = $("scene").width
    scratch.height = $("scene").height
    $("search").disabled = true
    $("status").textContent = "Testing"
    $("label").textContent = "Branches"
    $("delta").textContent = "8 running"
    prompt("Testing…", "Eight copies of the same fight. One different input in each.")
    const branches = []
    for (const dir of dirs) {
      if (!dir) {
        const middle = document.createElement("div")
        middle.className = "forkLabel"
        middle.innerHTML = "<strong>8 dodges</strong><span>3× speed</span>"
        grid.append(middle)
        continue
      }
      const player = await game("riftfall")
      if (id !== job) return
      prefix(cut, null, player)
      const tile = document.createElement("button")
      tile.type = "button"
      tile.setAttribute("aria-label", "Play " + dir[1].toLowerCase() + " dodge")
      tile.innerHTML = '<canvas width="384" height="216"></canvas><span>' + dir[1] + "</span><b></b>"
      tile.onclick = () => run(dir)
      grid.append(tile)
      branches.push({ dir, player, tile, ctx: tile.firstElementChild.getContext("2d"), tick: 0 })
    }
    $("scene").setAttribute("aria-hidden", "true")
    grid.hidden = false
    function preview(ctx, player) {
      paint(scratch, player)
      ctx.drawImage(scratch, 176, 109, 656, 369, 0, 0, 384, 216)
    }
    const start = performance.now()
    function update(now) {
      if (id !== job) return
      const target = reduced.matches ? 600 : Math.min(600, 1 + Math.floor((now - start) * 0.18))
      const finished = []
      for (const branch of branches) {
        const { dir, player, tile, ctx } = branch
        if (!branch.done) {
          while (branch.tick < target && player.outcome() === "running") {
            player.tick(branch.tick === 0 ? 32 | dir[0] : 16)
            branch.tick++
            // Hold the same instant on each tile when the run ends. The end
            // screens obscure the knight and the eight different trajectories.
            if (branch.tick === 18) {
              preview(ctx, player)
              branch.dodge = ctx.getImageData(0, 0, 384, 216)
            }
          }
          if (player.outcome() !== "running" || branch.tick >= 600) {
            if (branch.dodge) ctx.putImageData(branch.dodge, 0, 0)
            else preview(ctx, player)
            branch.done = true
            branch.won = player.outcome() === "win"
            const status = branch.won ? "won" : "tried"
            dir.button.classList.add(status)
            tile.classList.add(status)
            const label = branch.won
              ? "Win · " + player.observe().health + " HP"
              : "Lost at " + (branch.tick / 60).toFixed(1) + "s"
            tile.lastElementChild.textContent = label
            tile.setAttribute("aria-description", label)
          } else preview(ctx, player)
        }
        if (branch.done) finished.push(branch)
      }
      if (finished.length < branches.length) return requestAnimationFrame(update)
      const wins = finished.filter((b) => b.won)
      grid.querySelector(".forkLabel").innerHTML =
        "<strong>" + wins.length + " win" + (wins.length === 1 ? "" : "s") + "</strong><span>0.3 sec in</span>"
      $("search").disabled = false
      $("status").textContent = "8 tested"
      $("label").textContent = "Wins"
      $("delta").textContent = wins.length + " of 8"
      prompt(
        wins.length + " of 8 wins.",
        wins.map((b) => b.dir[1]).join(", ") +
          " wins. A perfect dodge avoids the first hit, but the boss can still kill you. Pick a move to watch.",
      )
      // Keep the eight final canvases, release the simulations.
      for (const branch of branches) branch.player = null
    }
    requestAnimationFrame(update)
  }
  $("search").onclick = () =>
    compareDodges().catch((e) => {
      pause()
      prompt("Try again.", "The comparison could not finish. You can still play each dodge.")
      console.error(e)
    })
  $("save").onclick = () => {
    if (!current) return
    download(current.bytes, current.name)
    $("command").textContent = "./rend replay riftfall ~/Downloads/" + current.name
    $("command").hidden = false
  }
  $("retry").onclick = () => {
    pause()
    buttons[0].focus({ preventScroll: true })
  }
  $("challenge").onclick = () => {
    pause()
    open()
  }
  $("frameLink").onclick = () => {
    if (!$("stage").hidden) return close()
    const currentInput = Number($("scrub").value)
    if (currentInput < 180) $("scrub").oninput()
    else $("challenge").click()
  }
  $("watch").onclick = () => {
    open()
    run(null)
  }
  $("share").onclick = async () => {
    const url = location.origin + "/?dodge=" + current.name.split("-").at(-1).split(".")[0] + "#play"
    try {
      await navigator.clipboard.writeText(url)
      $("share").textContent = "Link copied"
    } catch {
      $("command").textContent = url
      $("command").hidden = false
    }
  }
  $("scrub").oninput = () => {
    if ($("stage").hidden) open(false)
    clear()
    const at = cut - 180 + Number($("scrub").value)
    prefix(at)
    display("Paused", at, "To defeat", ((original.length - at) / 60).toFixed(1) + " sec")
    prompt("Pick a dodge.", "Pick a direction and Rend will replay your dodge just before the last hit.")
  }
  $("again").onclick = () => run(null)
  $("back").onclick = close
  $("home").onclick = close
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("stage").hidden) close()
  })
  pause()
  for (const id of ["challenge", "watch", "frameLink", "scrub"]) $(id).disabled = false
  const choice = new URLSearchParams(location.search).get("dodge")
  const selected = dirs.find((d) => d && d[1].toLowerCase() === choice)
  if (choice === "choose") {
    open()
  } else if (selected) {
    open()
    run(selected)
  } else if (!reduced.matches && (!location.hash || location.hash === "#play" || location.hash === "#top")) {
    // Play the actual lead-in once and freeze at the last dodge.
    const id = job,
      begin = performance.now()
    let at = cut - 102
    prefix(at)
    const approach = (now) => {
      if (id !== job) return
      const elapsed = Math.max(0, now - begin)
      const goal =
        cut - 102 + Math.min(84, Math.floor(elapsed * 0.06)) + Math.max(0, Math.floor((elapsed - 1400) * 0.026))
      while (at < Math.min(goal, cut)) world.tick(...original.at(at++))
      if (at === cut) return display("Try a dodge", cut, "Last chance", "6 ticks")
      display("Replay", at, "To defeat", ((original.length - at) / 60).toFixed(1) + " sec")
      requestAnimationFrame(approach)
    }
    requestAnimationFrame(approach)
  }
}
ready().catch((e) => {
  $("status").textContent = "Unavailable"
  $("challenge").disabled = true
  $("challenge").title = "Riftfall could not load. Refresh to try again."
  console.error(e)
})
