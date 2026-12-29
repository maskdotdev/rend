// The stopwatch of tests/pixels/mip-time.mjs and benchmarks/opening/.
// These functions run inside an ordinary exported page of tests/games/walk.
// Each must stand on its own, because a timing page carries their source.

export function installMeter({ completion, delay, production }) {
  const gl = WebGL2RenderingContext.prototype
  const set = gl.texParameteri, store = gl.texStorage2D
  window.meter = {}
  let delivered
  window.pressed = new Promise(resolve => { delivered = resolve })
  function press() {
    meter.input = window.begin = performance.now()
    meter.inputLate = Math.max(0, meter.input - meter.attached - delay)
    for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code: "Space" }))
    delivered()
  }
  function attached() {
    meter.attached = performance.now()
    // Schedule here so a main-thread stall cannot postpone the start of
    // the interval until after the driver returns control to Playwright.
    if (delay) setTimeout(press, delay)
    else press()
  }
  if (production) {
    // Walk registers its keydown handler before keyup. Both must be
    // installed for an immediate press to travel through the real player.
    const listen = window.addEventListener
    window.addEventListener = function(type) {
      const result = listen.apply(this,arguments)
      if (type === "keyup" && meter.title !== undefined) {
        delete window.addEventListener
        attached()
      }
      return result
    }
  } else {
    Object.defineProperty(window,"rendTest",{ configurable:true, set(value) {
      Object.defineProperty(window,"rendTest",{ configurable:true, writable:true, value })
      attached()
    } })
  }
  // Observe only the player's own first link and status check. The driver
  // can still defer other work until the first draw or shader use.
  if (completion) {
    // Include the initial context even when the HTML opens it before
    // the player loads. Reacquiring that context must not reset the clock.
    const open = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(kind) {
      if (this.id !== "game" || kind !== "webgl2" || meter.contextStart !== undefined)
        return open.apply(this, arguments)
      meter.contextStart = performance.now()
      const result = open.apply(this, arguments)
      meter.contextCall = performance.now() - meter.contextStart
      return result
    }
    const link = gl.linkProgram, query = gl.getProgramParameter, extension = gl.getExtension
    let first, linked, status
    gl.getExtension = function(name) {
      const result = extension.apply(this, arguments)
      if (name === "KHR_parallel_shader_compile" && meter.polls === undefined) {
        status = result?.COMPLETION_STATUS_KHR
        meter.polls = 0
      }
      return result
    }
    gl.linkProgram = function(program) {
      const result = link.apply(this, arguments)
      if (linked === undefined) {
        first = program
        meter.link = linked = performance.now()
      }
      return result
    }
    gl.getProgramParameter = function(program, key) {
      if (program === first && key === status) meter.polls++
      if (program !== first || key !== this.LINK_STATUS) return query.apply(this, arguments)
      const start = performance.now()
      const result = query.apply(this, arguments)
      meter.linkGap = start - linked
      meter.linkWait = performance.now() - start
      first = null
      return result
    }
  }
  function watch(context, key, origin, also = []) {
    const fence = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0)
    if (!fence) throw Error("Cannot fence " + key)
    context.flush()
    function poll() {
      const result = context.clientWaitSync(fence, 0, 0)
      if (result === context.TIMEOUT_EXPIRED) return setTimeout(poll, 4)
      context.deleteSync(fence)
      if (result !== context.ALREADY_SIGNALED && result !== context.CONDITION_SATISFIED) {
        meter.error = "Cannot confirm " + key
        return
      }
      const elapsed = performance.now() - origin
      meter[key] = elapsed
      for (const other of also) meter[other] = elapsed
      if (key === "titleGpu") {
        meter.contextGpu = meter.titleGpu - meter.contextStart
        meter.afterDraw = meter.titleGpu - meter.title
      } else if (key === "spriteGpu") {
        meter.navigationToSprite = meter.input + meter.spriteGpu
        meter.requestToSprite = meter.inputLate + meter.spriteGpu
      }
    }
    setTimeout(poll, 4)
  }
  function title(context, kind, started) {
    meter.title = performance.now()
    meter.path = kind
    meter.titleSize = [context.canvas.width,context.canvas.height]
    if (completion) {
      meter.drawCall = meter.title - started
      watch(context, "titleGpu", 0)
    }
  }
  // Walk's title is exactly one screen of #102030. Never fence a
  // preliminary black clear, a partial rectangle or a dummy draw.
  const color = gl.clearColor, clear = gl.clear, enable = gl.enable, disable = gl.disable
  let solid = false, clipped = false
  gl.enable = function(cap) {
    if (cap === this.SCISSOR_TEST) clipped = true
    return enable.apply(this, arguments)
  }
  gl.disable = function(cap) {
    if (cap === this.SCISSOR_TEST) clipped = false
    return disable.apply(this, arguments)
  }
  gl.clearColor = function(r,g,b,a) {
    solid = r === 16/255 && g === 32/255 && b === 48/255 && a === 1
    return color.apply(this, arguments)
  }
  gl.clear = function(mask) {
    const opening = meter.title === undefined && solid && !clipped && (mask & this.COLOR_BUFFER_BIT)
    const start = opening && performance.now()
    const answer = clear.apply(this, arguments)
    if (opening) title(this, "clear", start)
    return answer
  }
  // Walk always uploads two ordered quads. Page one is the large
  // picture in the left half. The other slot can become ready first.
  let left = false, both = false
  const upload = gl.bufferSubData
  gl.bufferSubData = function(target,offset,words,start,length) {
    if (target === this.ARRAY_BUFFER && offset === 0) {
      if (start !== 40 || length !== 16 || words[0] !== 5 || words[32] !== 2) throw Error("Unexpected Walk draw list")
      left = (words[47] & 255) === 1 && (words[46] >>> 20 & 15) === 1
      both = left && (words[55] & 255) === 1 && (words[54] >>> 20 & 15) === 2
    }
    return upload.apply(this,arguments)
  }
  const draw = gl.drawArraysInstanced
  gl.drawArraysInstanced = function () {
    const started = meter.title === undefined && performance.now()
    const answer = draw.apply(this, arguments)
    if (meter.title === undefined) title(this, "quads", started)
    // An upload is not a draw. Fence the first real pair after the
    // finest level passed its upload check. A shared draw gets one fence.
    if (!window.begin || !left || meter.detailDrawn !== undefined) return answer
    const first = meter.sprite === undefined
    const pair = both && meter.bothDrawn === undefined
    const detail = both && meter.lod0 !== undefined
    if (!first && !pair && !detail) return answer
    const drawn = performance.now() - begin
    if (first) {
      meter.sprite = drawn
      meter.spriteSize = [this.canvas.width,this.canvas.height]
      if (!production && rendTest.snapshot()[3] !== 1) throw Error("Unrecorded first sprite")
      if (meter.preview !== undefined) meter.afterPreview = meter.sprite - meter.preview
    }
    if (pair) meter.bothDrawn = drawn
    if (detail) meter.detailDrawn = drawn
    if (completion) {
      const keys = []
      if (first) keys.push("spriteGpu")
      if (pair) keys.push("pairGpu")
      if (detail) keys.push("detailGpu")
      watch(this, keys.shift(), begin, keys)
    }
    return answer
  }
  gl.texStorage2D = function (target, levels, format, width, height) {
    if (window.begin && width === height && width >= 256 && width === 128*(1 << levels)) {
      meter.width = width
      meter.previewLevel = levels-1
      meter.format = format
      meter.storage = performance.now() - begin
    }
    return store.apply(this, arguments)
  }
  const error = gl.getError
  let checking
  gl.texParameteri = function (target, key, level) {
    const answer = set.apply(this, arguments)
    if (window.begin && key === this.TEXTURE_MIN_LOD) {
      if (level === meter.previewLevel) meter.submitted = performance.now() - begin
      checking = level
    }
    return answer
  }
  // Observe the production check. Injecting a flush, readback or error
  // query in the timed path would synchronize the browser with the GPU.
  gl.getError = function () {
    const start = performance.now()
    const code = error.apply(this, arguments)
    if (checking !== undefined) {
      if (code) throw Error("Texture upload refused")
      meter["lod" + checking] = performance.now() - begin
      if (checking === meter.previewLevel) {
        meter.preview = meter["lod" + checking]
        meter.sync = performance.now() - start
      }
      checking = undefined
    }
    return code
  }
}

export async function play({ progressive, completion, production }) {
  await window.pressed
  while (performance.now() - begin < 10000 && failure.hidden) {
    await new Promise(requestAnimationFrame)
    if (meter.error) throw Error(meter.error)
    if (!production) {
      const state = rendTest.snapshot()
      if (state[1]) meter.room ??= performance.now() - begin
      if (state[3] === 1) meter.ready ??= performance.now() - begin
      if (state[2] === 2 && state[3] === 1 && state[4] === 2) meter.arrival ??= performance.now() - begin
    }
    if ((production || meter.arrival !== undefined) && meter.bothDrawn !== undefined &&
        (!progressive || meter.lod0) && (!completion || (meter.titleGpu && meter.spriteGpu &&
        meter.pairGpu && (!progressive || meter.detailGpu)))) {
      // Keep these paired per launch. Subtracting independently sorted
      // medians would give a different refinement interval.
      if (completion) {
        meter.requestToPair = meter.inputLate + meter.pairGpu
        meter.navigationToPair = meter.input + meter.pairGpu
        if (progressive) {
          meter.requestToDetail = meter.inputLate + meter.detailGpu
          meter.navigationToDetail = meter.input + meter.detailGpu
          meter.pairToDetail = meter.detailGpu - meter.pairGpu
        }
      }
      return meter
    }
  }
  throw Error("Did not finish loading both places: " + (failure.textContent || JSON.stringify(meter)))
}

// Run the same acceptance checks in Playwright and in the offline probe.
export function checkSample(times, kind, completion, production, surface) {
  function check(pass, reason) { if (!pass) throw Error(reason) }
  check(surface[0] === !production && surface[1] === !production, "Unexpected test mode or preserved canvas")
  check(times.title <= times.attached && times.attached <= times.input && times.sprite >= times.storage, "Invalid opening order")
  check(times.bothDrawn >= times.sprite, "Missing sprite pair")
  if (completion) {
    check(times.contextCall >= 0 && times.contextGpu >= times.contextCall, "Missing context timing")
    check(times.drawCall >= 0 && times.afterDraw >= 0, "Missing draw timing")
    check(times.linkGap >= 0 && times.linkWait >= 0, "Missing shader timing")
    if (kind === "adaptive") check(times.path === "clear" && times.title <= times.link, "Expected a real title before linking")
    check(times.titleGpu >= times.title && times.spriteGpu >= times.sprite, "Incomplete GPU work")
    check(times.pairGpu >= times.bothDrawn, "Missing completed pair")
    if (kind !== "whole") check(times.detailDrawn >= times.lod0 && times.detailGpu >= times.detailDrawn,
      "Missing completed pair at final detail")
    check(times.navigationToSprite === times.input + times.spriteGpu, "Invalid navigation timing")
    check(times.requestToSprite === times.inputLate + times.spriteGpu, "Invalid input timing")
  }
  check(times.format, "Supply a 2048 × 2048 picture")
  check(times.width === (kind === "adaptive" ? (times.format === 0x83f3 ? 1024 : 512) : 2048), "Unexpected physical texture size")
  if (kind !== "whole") check(times.preview > 0 && times.lod0 >= times.preview, "Missing preview or refinement")
}
