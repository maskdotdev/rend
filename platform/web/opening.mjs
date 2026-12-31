// Only adaptive web pages import this bridge. The plan and polling budget
// belong to Blood. All handles, timers and surface dimensions stay here.
import { fit } from "./quads.mjs"

// The packer places this self-contained function ahead of the game bundle.
// The inert script tag owns the decoder until the player takes it.
export function startDecoder(tag) {
  let url = URL.createObjectURL(new Blob([tag.textContent], { type:"text/javascript" }))
  tag.textContent = ""
  function release() {
    if (url) URL.revokeObjectURL(url)
    url = null
  }
  try {
    const worker = tag.worker = new Worker(url)
    // WebKit may still be reading the blob when the constructor returns.
    worker.addEventListener("message", event => {
      if (event.data === 0) event.stopImmediatePropagation()
      release()
    }, { once:true })
    worker.onerror = event => { tag.failure = event.message || "Cannot start the picture decoder" }
    tag.close = () => { release(); worker.terminate(); tag.close = null }
  } catch (error) { release(); throw error }
}

export function firstFrame(game, words, scratch, redraw, signal) {
  function paint(quads) {
    const { gl } = quads
    const across = gl.drawingBufferWidth, down = gl.drawingBufferHeight
    const [x,y,w,h] = fit(across,down,words[36],words[37])
    const count = game.rend_opening(words.byteOffset,words.length,scratch,40,w,h)
    if (!count) return
    // Only the commands survive. Rebind after memory growth for a
    // later refresh or a synchronous capture.
    function replay() {
      const plan = new Uint32Array(game.memory.buffer,scratch,5*count)
      const whole = !x && !y && !plan[0] && !plan[1] && plan[2] === across && plan[3] === down
      gl.disable(gl.DITHER)
      if (!whole) {
        gl.clearColor(0,0,0,1)
        gl.clear(gl.COLOR_BUFFER_BIT)
      }
      if (!whole) gl.enable(gl.SCISSOR_TEST)
      for (let i=0; i<plan.length; i+=5) {
        if (i || !whole) {
          if (whole && i === 5) gl.enable(gl.SCISSOR_TEST)
          gl.scissor(x+plan[i],down-y-plan[i+3],plan[i+2]-plan[i],plan[i+3]-plan[i+1])
        }
        const rgba = plan[i+4]
        gl.clearColor((rgba>>>24)/255,(rgba>>>16&255)/255,(rgba>>>8&255)/255,1)
        gl.clear(gl.COLOR_BUFFER_BIT)
      }
      if (!whole || count > 1) gl.disable(gl.SCISSOR_TEST)
    }
    replay()
    gl.flush()
    // Linux WebKit can present the preceding buffer (WebKit 324549).
    // The picture may outlive its link job, even a very fast one.
    const attributes = navigator.platform.startsWith("Linux") && navigator.vendor.startsWith("Apple") && gl.getContextAttributes()
    if (attributes) {
      quads.held = replay
      function refresh(frame) {
        const current = quads.held === replay
        const action = game.rend_opening_refresh(frame, attributes.preserveDrawingBuffer, attributes.antialias,
          current && !signal.aborted, gl.isContextLost(), document.hidden, across, down, gl.drawingBufferWidth, gl.drawingBufferHeight)
        if (action === 1) return requestAnimationFrame(() => refresh(frame + 1))
        if (action === 3) return document.addEventListener("visibilitychange", () => refresh(0), { once:true, signal })
        if (current) quads.held = undefined
        if (action === 2) replay()
      }
      refresh(0)
    }
    return replay
  }

  function monitor(gl) {
    const ext = gl.getExtension("KHR_parallel_shader_compile")
    return async (program, current, painted) => {
      if (!current() || (!ext && !painted)) return
      // A fence reports queue progress, never shader readiness. On drivers
      // without KHR, keep the opening interactive until earlier commands
      // have drained. The eventual link check can still block.
      const fence = !ext && gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0)
      if (fence) gl.flush()
      try {
        for (let i=0; current(); i++) {
          const delay = game.rend_link_wait(i,ext || fence ? 1 : 0)
          await new Promise(resolve => setTimeout(resolve,delay))
          if (!current()) return
          if (ext) {
            if (gl.getProgramParameter(program,ext.COMPLETION_STATUS_KHR)) return
          } else if (!fence || gl.clientWaitSync(fence,0,0) !== gl.TIMEOUT_EXPIRED) return
        }
      } finally {
        if (fence && (current() || gl.isSync(fence))) gl.deleteSync(fence)
      }
    }
  }

  function begin(quads, vertex, fragment, simple, fail) {
    const { gl } = quads
    if (gl.isContextLost()) return
    const replay = simple && paint(quads), wait = monitor(gl)
    let job = quads.begin(vertex, fragment, simple)
    let changed = false
    // Submit before decoding. Wait for the driver only after textures
    // are ready, and discard a superseded or lost context's job.
    async function install() {
      while (job) {
        await wait(job.program, job.current, !!state.replay)
        if (!job.current()) {
          // A loss and restore can both happen during image decoding.
          // The restored context has already selected its full shader.
          job = state.replay = undefined
          simple = false
          return
        }
        if (job.install()) {
          job = state.replay = undefined
          if (changed) redraw()
          return
        }
        if (!simple || gl.isContextLost()) return
        simple = false
        job = quads.begin(vertex, fragment, false)
      }
    }
    const state = {
      replay,
      // Only the original package is in this module's memory. Keep
      // every bitmap when the game can switch between backdrops.
      blank(file, atlas, rooms) {
        if (!atlas && rooms > 1) return
        const side = game.rend_black_page(file.byteOffset, file.length)
        if (side === (atlas ? 8 : 1) &&
            fragment.includes(atlas ? "#define REND_BLACK_ATLAS 1\n" : "#define REND_BLACK_BACK 1\n")) {
          return { width:side, height:side, unused:true, close() {} }
        }
      },
      commit() {
        if (!state.replay) return install()
        install().catch(fail)
      },
      // Keep just the last picture until a link can replace it. After
      // the first effect the full shader remains active for all lists.
      waiting(nextSimple) {
        if (!job && !nextSimple && simple) {
          simple = false
          job = quads.begin(vertex, fragment, false)
          if (job) install().catch(fail)
        }
        if (!job) return false
        changed = true
        return true
      },
    }
    return state
  }
  return { words, begin }
}
