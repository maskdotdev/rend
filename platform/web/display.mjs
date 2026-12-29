// When the next picture is due. Chrome on Android gives a page at most 60 pictures a second on a faster display, except
// while a finger moves. It does not hold back a worker, so there a worker listens to the display, and the game draws into
// a canvas that was handed over, which shows a picture without waiting for the page. Any other browser keeps its own pace.
// A phone may still slow its screen down itself, such as three seconds after the last touch.
// The worker tells of each refresh once at most, however often it was asked.
const BEATS = "let asked; const beat = now => { asked = 0; postMessage(performance.timeOrigin + now) }; onmessage = () => { asked ||= requestAnimationFrame(beat) }"
const AHEAD = 3 // how many pictures the graphics card may have to do. createQuads has as many lists
const SPAN = 240, MISSED = 8 // of so many pictures this many may miss their refresh
const STILL = 60 // after so many refreshes without a new picture the page's own pace is enough
const CHECK = 1000, STUCK = 500, REST = 20_000 // ms

// The early bootstrap must leave transferable canvases untouched until followDisplay runs.
export function workerDisplay(canvas) { return !!canvas.transferControlToOffscreen && /Android.+Chrome\//.test(navigator.userAgent) }

/** `surface` is the canvas to draw on and to size, `ask(frame)` calls back once like requestAnimationFrame, and `drawn()`
 *  hears of every new picture. */
export function followDisplay(canvas, held = workerDisplay(canvas)) {
  let clock
  if (held && canvas.transferControlToOffscreen) try {
    clock = new Worker("data:text/javascript," + encodeURIComponent(BEATS))
  } catch { /* this site allows no workers */ }
  if (!clock) return { surface: canvas, ask: frame => requestAnimationFrame(frame), stop: id => cancelAnimationFrame(id), drawn() {}, quick: () => false }

  const surface = canvas.transferControlToOffscreen(), busy = []
  let quick = true, broken = false, due = false, silent = 0, next, gl
  let still = 0, before = 0, fastest = Infinity, beats = 0, missed = 0, rest = REST, back = 0

  function ask() {
    if (due || !next || document.hidden) return
    due = true
    quick = !broken && still < STILL && performance.now() >= back
    if (quick) clock.postMessage(0)
    else requestAnimationFrame(beat)
  }
  /** Whether the card still has every picture to do that it may have. */
  function full() {
    if (gl?.isContextLost()) busy.length = 0
    while (busy.length && (performance.now() - busy[0].at > STUCK || gl.getSyncParameter(busy[0].fence, gl.SYNC_STATUS) !== gl.UNSIGNALED)) gl.deleteSync(busy.shift().fence)
    return busy.length >= AHEAD
  }
  function beat(now) {
    silent = 0
    if (!due) return
    if (!next || document.hidden) { due = false; return }
    still++
    if (quick && now - before > 4) fastest = Math.min(fastest, now - before)
    before = now
    const skip = full(), frame = next
    if (!skip) {
      next = undefined
      frame(now)
    }
    if (quick) judge(skip || performance.now() - now > fastest)
    due = false // only now, so that a frame that took too long costs a refresh and never draws two pictures for one
    ask()
  }
  // Who cannot quite keep up with a fast display looks better at the page's even pace than with a gap here and there. It
  // may only have been a room that loaded, so try again, each time after a longer while.
  function judge(late) {
    if (late) missed++
    const slow = missed > MISSED
    if (!slow && ++beats < SPAN) return
    if (slow) {
      back = performance.now() + rest
      rest *= 2
    } else if (!missed) rest = REST
    beats = missed = 0
    fastest = Infinity
  }
  function lost() {
    if (broken) return
    clock.terminate()
    broken = true
    due = false
    ask()
  }
  clock.onmessage = ({ data }) => { if (quick) beat(data - performance.timeOrigin) }
  clock.onerror = event => { event.preventDefault(); lost() }
  // A page that was busy for long may hear its timer before the worker's answer, so one silent check proves nothing.
  setInterval(() => { if (quick && due && !document.hidden && ++silent > 2) lost() }, CHECK)
  document.addEventListener("visibilitychange", () => {
    silent = 0
    if (quick) due = false // a hidden page's question may have got lost, while its own frames come back by themselves
    ask()
  })

  return {
    surface,
    ask(frame) { next = frame; ask() },
    stop() { next = undefined },
    drawn() {
      still = 0
      gl ??= surface.getContext("webgl2")
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      if (fence) busy.push({ fence, at: performance.now() })
      gl.flush() // or the card never hears of the fence while the picture stays the same
    },
    quick: () => quick,
  }
}
