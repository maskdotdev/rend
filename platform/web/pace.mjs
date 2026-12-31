// The stopwatch in the pages of ./rend pace. The game plays itself, and after a warm-up this measures every picture for
// a while: when the display asked for it and how long the page worked on its ticks, on drawing and on showing it. Then
// it sends one list with the pixels that this device made of it, for a comparison with the CPU. The answers go to the
// computer that served the page. No other page contains this.
const { warm, seconds, touch } = Object.fromEntries(new URLSearchParams(location.search)), WARM = Number(warm ?? 3) * 1000, LONG = Number(seconds ?? 20) * 1000

// Nobody sees the console of a phone. What goes wrong here goes to the computer that served the page, which prints it.
let told = 0
function tell(text) {
  if (told++ < 20) fetch("trouble", { method: "POST", headers: { "Content-Type": "text/plain" }, body: String(text).slice(0, 4000) }).catch(() => {})
}
for (const kind of ["error", "warn"]) {
  const print = console[kind]
  console[kind] = (...what) => { tell(what.map(one => one?.message ?? one).join(" ")); print.apply(console, what) }
}
addEventListener("error", event => tell(event.message))
addEventListener("unhandledrejection", ({ reason }) => tell(reason?.message ?? reason))

/** `stage` has the width and height of the game's own picture. `look()` gives the list and the pixels of the picture that was
 *  just drawn, or nothing. `replay()` says how far a recording came, `ticks()` how many ticks the page has run, and
 *  `quick()` whether a worker keeps the time. `stock()` says what painted pieces and a library have on the card. */
export function createPace(canvas, stage, look, replay, ticks, quick = () => false, stock) {
  const names = ["tick", "draw", "show"], rows = [], spent = { tick: 0, draw: 0, show: 0 }, note = document.createElement("output")
  const held = [], uploads = { all: 0, most: 0 }
  let first = -1, looked = false, measured = -1, last = 0, from = 0, hidden = false, done = false, shown, before = 0, simulated = 0, opened, lost = 0
  document.getElementById("app").append(note)
  note.style.cssText = "top:0;left:0;padding:.5em;background:#0009"
  // A phone shows a wide picture whole only sideways, a tall one only upright, and either without the bars of its browser, which
  // takes a finger to ask for.
  const shape = (w, h) => w > 1.2 * h ? 1 : h > 1.2 * w ? -1 : 0, wide = () => shape(stage.width, stage.height)
  const handheld = matchMedia("(pointer: coarse)").matches // nobody turns the screen of a computer
  // Many phones show more pictures while somebody touches them. This finger is for the screen alone, so the game never hears of it.
  const swiping = handheld && touch !== undefined, fingers = new Set()
  let asked = !handheld, touched = 0
  const say = text => { if (note.textContent !== text) note.textContent = text }
  if (!asked) {
    const button = document.createElement("button")
    button.textContent = "Tap to measure"
    button.style.cssText = "position:absolute;inset:0;margin:auto;width:14em;height:5em;font:inherit;font-size:1.3em"
    button.onclick = async () => {
      button.remove()
      asked = true
      if (swiping) {
        const glass = document.createElement("div")
        glass.style.cssText = "position:fixed;inset:0;z-index:9;touch-action:none"
        for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "touchend", "click", "contextmenu"]) glass.addEventListener(name, event => {
          event.preventDefault()
          event.stopPropagation()
          if (name === "pointerdown") fingers.add(event.pointerId)
          if (name === "pointerup" || name === "pointercancel") fingers.delete(event.pointerId)
        }, { passive: false })
        document.body.append(glass)
      }
      try { await document.documentElement.requestFullscreen(); await screen.orientation.lock(wide() < 0 ? "portrait" : "landscape") } catch { /* not every browser can */ }
    }
    document.getElementById("app").append(button)
  }
  addEventListener("visibilitychange", () => { hidden = true })
  canvas.addEventListener("webglcontextlost", () => { lost++; tell("The browser took the graphics card away.") })

  // One row for each change in what was missing, and one every half second. It belongs to the picture before, which has the number
  // of the rows so far. pace_stream.blood names the columns.
  function take() {
    const { pieces: p = {}, library: l = {} } = stock(), time = performance.now(), row = held.at(-1), numbers = [measured < 0 ? 0 : rows.length + 1, Math.round(time),
      p.empty, p.unfinished, l.missing, l.unsharp, p.used, l.used, p.sent, l.sent, p.held, p.card, l.card, performance.memory?.usedJSHeapSize].map(n => n ?? 0)
    if (row && time - row[1] < 500 && [2, 3, 4, 5].every(i => row[i] === numbers[i]) && !row[0] === !numbers[0]) return
    held.push([...numbers, ...[uploads.all, uploads.most].map(n => Math.round(n * 1000) / 1000)])
    uploads.all = uploads.most = 0
  }

  // Some browsers say how long the graphics card itself worked.
  const gl = canvas.getContext("webgl2"), timer = gl?.getExtension("EXT_disjoint_timer_query_webgl2"), waiting = [], card = []
  let query
  function read() {
    while (waiting.length && gl.getQueryParameter(waiting[0], gl.QUERY_RESULT_AVAILABLE)) {
      const found = waiting.shift()
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) card.push(gl.getQueryParameter(found, gl.QUERY_RESULT) / 1e6)
      gl.deleteQuery(found)
    }
  }

  async function finish() {
    const name = gl?.getExtension("WEBGL_debug_renderer_info")
    const result = { rows, card, hidden, ...stock && { stock: held, lost }, ...swiping && { touched }, ticks: simulated, ...!handheld && { startup: { firstPicture: opened, clock: "navigation to the end of the first draw" } }, quick: quick(), replay: replay(), pictured: !!shown, size: [canvas.width, canvas.height], screen: [screen.width, screen.height], ratio: devicePixelRatio,
      gpu: name ? gl.getParameter(name.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER) }
    try {
      const reply = await fetch("result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(result) })
      note.textContent = await reply.text()
      if (!shown || !reply.ok) return
      // The size of the picture, the length of the list, both.
      const head = Uint32Array.of(canvas.width, canvas.height, shown.list.length)
      note.textContent += " Now comparing the picture."
      const seen = await fetch("picture", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Blob([head, shown.list, shown.pixels]) })
      note.textContent = note.textContent.replace("Now comparing the picture.", await seen.text())
    } catch { note.textContent = "Done, but the computer did not take the answer." }
  }

  return {
    /** The display asks for a picture. `now` is its time for that. `quads` belongs to the picture before. */
    picture(now, quads) {
      if (done) {
        if (shown === undefined) { shown = null; finish() } // the last picture was the same as the one before, so nothing was drawn
        return
      }
      if (stock) take()
      const turn = handheld && shape(innerWidth, innerHeight) * wide() < 0
      if (first < 0 && (turn || !asked)) {
        say(!asked ? `This takes about ${Math.ceil((WARM + LONG) / 60000)} min.` : wide() > 0 ? "Please hold the phone sideways." : "Please hold the phone upright.")
        return false // Do not consume a recording while the player is getting ready.
      }
      if (first < 0) say(swiping ? "Measuring. Keep moving a finger over the screen until the numbers appear." : "Measuring. Please keep this page open.")
      if (query) { gl.endQuery(timer.TIME_ELAPSED_EXT); gl.deleteQuery(query); query = undefined } // nothing was shown
      if (timer) read()
      if (first < 0) first = now
      // A slow callback can overshoot warm-up. Start the clock at the actual first measured picture.
      if (measured >= 0) {
        if (fingers.size) touched++
        rows.push([now - last, ...names.map(name => spent[name]), quads].map(n => Math.round(n * 1000) / 1000))
        if (now - measured >= LONG) { done = true; simulated = ticks() - before; return }
      } else if (now - first >= WARM) { measured = now; before = ticks() }
      last = now
      for (const name of names) spent[name] = 0
      from = performance.now()
      // It has to end with this picture's last command, or it would count the wait for the next one.
      if (timer && measured >= 0 && waiting.length < 4) gl.beginQuery(timer.TIME_ELAPSED_EXT, query = gl.createQuery())
    },
    /** The page began to send pictures to the card at `begun`, before the time of the steps below. */
    uploaded(begun) {
      const ms = performance.now() - begun
      uploads.all += ms
      uploads.most = Math.max(uploads.most, ms)
    },
    /** The page finished one step of its work. */
    mark(name) {
      // A picture can only be read back before the browser takes it, so the last one is read as soon as it is drawn.
      if (done && name === "show" && shown === undefined) {
        shown = look() || null
        return void finish()
      }
      // A black screen draws quickly too, so half-way through the warm-up it looks at one picture.
      if (name === "show" && first >= 0 && measured < 0 && !looked && performance.now() - first > WARM / 2) {
        looked = true
        const { pixels } = look() || {}, colors = pixels && new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length >> 2)
        if (colors?.every(color => color === colors[0])) tell("The whole picture has one color, #" + [...pixels.subarray(0, 3)].map(n => n.toString(16).padStart(2, "0")).join("") + ".")
      }
      const now = performance.now()
      if (name === "show") opened ??= Math.round(now * 10) / 10
      spent[name] += now - from
      from = now
      if (name === "show" && query) { gl.endQuery(timer.TIME_ELAPSED_EXT); waiting.push(query); query = undefined }
    },
  }
}
