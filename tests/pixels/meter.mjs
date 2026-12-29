// Counts the textures of the route game inside its page. Runs before the game
// and is passed to it as text, so it must not use anything from this module.
// The bytes are what the page asked for, not observed GPU memory.
export function installMeter() {
  const gl = WebGL2RenderingContext.prototype, wrap = (name, make) => { gl[name] = make(gl[name]) }
  const all = new Set(), BLOCK = [0x83f3,0x9278,0x93b0]
  let units = new Map(), unit = 0, phase, last
  const meter = window.meter = { bytes:0, peak:0, moved:0, wasted:0, made:0, phases:[], live:() => all.size, trace:[] }
  const bound = () => units.get(unit)
  const area = (t, from) => { let n = 0; for (let l=from; l<t.levels; l++) n += Math.max(1,t.w>>l)*Math.max(1,t.h>>l)*t.unit; return n }
  wrap("activeTexture", old => function(u) { unit = u-this.TEXTURE0; return old.apply(this,arguments) })
  wrap("bindTexture", old => function(target, t) { if (target === this.TEXTURE_2D) units.set(unit,t); return old.apply(this,arguments) })
  wrap("texStorage2D", old => function(target, levels, format, w, h) {
    const t = bound()
    // Only pages of the route: square, at least the smallest usable base.
    if (w === h && w >= 256 && levels === Math.log2(w)-7) {
      t.page = { levels, w, h, unit:BLOCK.includes(format) ? 1 : 4, base:Math.log2(2048/w), lod:99, shown:99, put:[] }
      t.page.bytes = area(t.page,0)
      all.add(t)
      meter.made++
      meter.bytes += t.page.bytes
      meter.peak = Math.max(meter.peak,meter.bytes)
      if (phase) phase.peak = Math.max(phase.peak,meter.bytes)
    }
    return old.apply(this,arguments)
  })
  wrap("texParameteri", old => function(target, key, value) {
    if (key === this.TEXTURE_MIN_LOD && bound()?.page) bound().page.lod = value
    return old.apply(this,arguments)
  })
  const put = (level, bytes) => {
    const page = bound()?.page
    if (!page) return
    page.put[level] = (page.put[level] || 0)+bytes
    meter.moved += bytes
    if (phase) phase.moved += bytes
  }
  wrap("compressedTexSubImage2D", old => function(t, level, x, y, w, h, f, data, at, n) { put(level,n ?? data.byteLength); return old.apply(this,arguments) })
  wrap("texSubImage2D", old => function(t, level, x, y, w, h) { put(level,w*h*4); return old.apply(this,arguments) })
  const waste = page => page.put.reduce((sum,n,level) => sum+(page.base+level < page.shown ? n : 0),0)
  wrap("deleteTexture", old => function(t) {
    if (all.delete(t)) {
      meter.bytes -= t.page.bytes
      const n = waste(t.page)
      meter.wasted += n
      if (phase) phase.wasted += n
    }
    for (const [u,each] of units) if (each === t) units.set(u,null)
    return old.apply(this,arguments)
  })
  // A lost card has nothing left to delete.
  addEventListener("webglcontextlost",() => { all.clear(); units.clear(); meter.bytes = 0; meter.levels = null },true)
  // What the two places show in the frame that was just submitted.
  wrap("drawArraysInstanced", old => function() {
    const result = old.apply(this,arguments)
    meter.levels = meter.units?.map(u => {
      const page = units.get(u)?.page
      if (!page || page.lod === 99) return 9
      const level = page.base+page.lod
      page.shown = Math.min(page.shown,level)
      return level
    })
    meter.drawn?.(meter.levels)
    return result
  })
  requestAnimationFrame(function frame(now) {
    if (phase && last) {
      const ms = now-last
      phase.gaps.push(ms)
      const world = window.rendTest.snapshot(), levels = meter.levels ?? [9,9]
      // Foxfire shows one of its two places and calls each stretch of the way a stop.
      if (meter.room) { const stop = Math.floor(world[0]/meter.room); phase.frames.push([ms,stop,levels[stop%2]]) }
      else phase.frames.push([ms,world[1],...levels])
    }
    last = now
    requestAnimationFrame(frame)
  })
  meter.begin = name => {
    phase = { name, moved:0, wasted:0, peak:meter.bytes, gaps:[], frames:[] }
    meter.phases.push(phase)
  }
  meter.end = () => { phase = null }
}

/** Runs in the page once it plays. The program names the sampler units of the two places. */
export function findUnits() {
  const gl = document.getElementById("game").getContext("webgl2")
  const draw = WebGL2RenderingContext.prototype.drawArraysInstanced
  gl.drawArraysInstanced = function() {
    const program = this.getParameter(this.CURRENT_PROGRAM), at = [1,2].map(i => this.getUniformLocation(program,"uPage"+i))
    if (at.every(Boolean)) { meter.units = at.map(each => this.getUniform(program,each)); delete this.drawArraysInstanced }
    return draw.apply(this,arguments)
  }
}
