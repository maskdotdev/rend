// Only adaptive web pages import this bridge. The plan and polling budget
// belong to Blood. All handles, timers and surface dimensions stay here.
import { fit } from "./quads.mjs"

export function firstFrame(game, words, scratch, redraw) {
  function paint(gl) {
    const across = gl.drawingBufferWidth, down = gl.drawingBufferHeight
    const [x,y,w,h] = fit(across,down,words[36],words[37])
    const count = game.rend_opening(words.byteOffset,words.length,scratch,40,w,h)
    if (!count) return
    // Retain the command, not a second surface. Rebind after memory
    // growth if a non-preserving canvas asks for a synchronous capture.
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
    return replay
  }

  function monitor(gl) {
    const ext = gl.getExtension("KHR_parallel_shader_compile")
    return async (program, current, painted) => {
      // Without the extension there is no readiness query. Give an
      // already painted frame a chance to present before joining the link.
      if (!ext && !painted) return
      for (let i=0; current() && !gl.isContextLost(); i++) {
        const delay = game.rend_link_wait(i,ext ? 1 : 0)
        await new Promise(resolve => setTimeout(resolve,delay))
        if (!ext || !current() || gl.isContextLost() ||
            gl.getProgramParameter(program,ext.COMPLETION_STATUS_KHR)) return
      }
    }
  }
  return { words, paint, monitor, redraw }
}
