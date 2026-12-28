// Draws the list of rend.Canvas with WebGL 2, at the size of its canvas. docs/drawing.md describes the list and the
// rules for every pixel. engine/shaders/quads.vert and quads.frag come with the game's artwork.

const SCHEMA = 5, CLOCK = 1, WALL = 17, COUNT = 32, LIGHTS = 33, LIT = 34, DUSK = 35, WIDTH = 36, HEIGHT = 37, BOXES = 38
const FIRST = 40, WORDS = 8, BYTES = WORDS * 4
const FRAMES = 3 // the card may still read the list of an earlier picture, so every picture in a row has its own
const LEVELS = 3 // smaller copies of the atlas
const COARSE = 4 // the light has a pixel for this many of the screen, along each side

// A game's own materials get a program of their own. A card reserves room for the largest way through a program, so in one with
// everything each letter and sprite would pay for them. A game can part them once more for the same reason, with REND_SPLIT.
const OWN = "#define REND_MATERIAL 1\n", ONLY = OWN + "#define REND_ONLY_MATERIAL 1\n", KIND = 7, MATERIALS = 128
const VARIANTS = "#define REND_VARIANTS 1\n", SIMPLE = "#define REND_SIMPLE 1\n"
const SPLIT = /^#define REND_SPLIT (\d+)$/m, HALVES = ["#define REND_BELOW 1\n", "#define REND_ABOVE 1\n"]

const HEAD = "#version 300 es\nprecision highp float; precision highp int;\nprecision highp sampler2D;\n"
// The light covers the whole picture. 0.5 in it leaves a color alone and 1 doubles it.
const COVER = `${HEAD}out vec2 vAt; void main() { vAt = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(vAt * 2.0 - 1.0, 0.0, 1.0); }`
const LAY = `${HEAD}uniform sampler2D uLight; in vec2 vAt; out vec4 oColor; void main() { oColor = vec4(textureLod(uLight, vAt, 0.0).rgb, 1.0); }`

const STILL = FIRST + 4096 * WORDS // a longer list never stands still, and to compare it would cost more than it saves
const NEAR = 64 // how many sprites and letters a material may pass at most

/** Orders quads for the programs that draw them, since each change between two programs costs a draw call. Plates and the words
 *  on them take turns in most lists. A material moves in front of the words since the last one if it touches none of them, which
 *  leaves the picture as it is. `program(kind)` gives a number, 0 for sprites, letters and shapes. */
export function sorter(program) {
  const early = [], late = [], boxes = new Int32Array(NEAR * 4 + 4), OWN_BOX = NEAR * 4
  const plan = { words: new Uint32Array(0), runs: [], start, part } // the quads in their new order, and [program, count, program, count, …]
  let end = 0, first = 0, edge = 0

  // Where a quad can show, in 256ths of a stage pixel. A turned one counts as if it were turned by an eighth.
  function box(words, at, to) {
    const x = words[at] << 8 >> 8, y = words[at + 1] << 8 >> 8
    let w = (words[at + 2] & 65535 | words[at] >>> 24 << 16) + edge, h = (words[at + 2] >>> 16 | words[at + 1] >>> 24 << 16) + edge
    if (words[at + KIND] >>> 16) w = h = w + h
    boxes[to] = x - w; boxes[to + 1] = y - h; boxes[to + 2] = x + w; boxes[to + 3] = y + h
  }
  function touches(words, at) {
    box(words, at, OWN_BOX)
    const left = boxes[OWN_BOX], top = boxes[OWN_BOX + 1], right = boxes[OWN_BOX + 2], bottom = boxes[OWN_BOX + 3]
    for (let i = late.length * 4 - 4; i >= 0; i -= 4) if (left < boxes[i + 2] && right > boxes[i] && top < boxes[i + 3] && bottom > boxes[i + 1]) return true
    return false
  }
  function run(words, list, which) {
    if (!list.length) return
    const { runs, words: out } = plan
    if (runs.length > first && runs.at(-2) === which) runs[runs.length - 1] += list.length
    else runs.push(which, list.length)
    for (const at of list) for (let i = 0; i < WORDS; i++) out[end++] = words[at + i]
    list.length = 0
  }
  /** Begins a new list with room for so many quads. `pixels` of the screen make one of the stage. */
  function start(count, pixels) {
    if (plan.words.length < count * WORDS) plan.words = new Uint32Array((count + (count >> 1)) * WORDS)
    plan.runs.length = end = 0
    edge = Math.ceil(256 / pixels) // soft edges reach this much further
  }
  /** Adds the quads of a part that has to stay together. */
  function part(words, from, to) {
    let own = 0
    first = plan.runs.length
    for (let at = FIRST + from * WORDS, last = FIRST + to * WORDS; at < last; at += WORDS) {
      const which = program(words[at + KIND] & 255)
      if (!which) {
        if (late.length < NEAR) box(words, at, late.length * 4)
        late.push(at)
        continue
      }
      if (early.length && which !== own || late.length > NEAR || touches(words, at)) { run(words, early, own); run(words, late, 0) }
      own = which
      early.push(at)
    }
    run(words, early, own)
    run(words, late, 0)
  }
  return plan
}

/** The largest picture of the stage's shape that fits, as left, top, width and height from the top left. */
export function fit(across, down, width, height) {
  const w = Math.max(1, Math.min(across, Math.floor(down * width / height))), h = Math.max(1, Math.min(down, Math.floor(across * height / width)))
  return [(across - w) >> 1, (down - h) >> 1, w, h]
}

// One ordinary picture or a packed list. Reject the whole directory before decoding anything.
export function backgroundPages(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const invalid = () => { throw Error("Invalid background list") }
  if (bytes.length < 4) invalid()
  if (view.getUint32(0) !== 0x52424731) return [bytes] // RBG1
  if (bytes.length < 8) invalid()
  const count = view.getUint32(4, true), pages = []
  let at = 8 + count * 4
  if (!count || count > 64 || at > bytes.length) invalid()
  for (let i = 0; i < count; ++i) {
    const n = view.getUint32(8 + i * 4, true)
    if (!n || at + n > bytes.length) invalid()
    pages.push(bytes.subarray(at, at + n))
    at += n
  }
  if (at !== bytes.length) invalid()
  return pages
}

// A game can omit the background. An explicit directory must be complete before any page goes live.
export function backgroundImages(back) {
  if (back == null) return [back]
  if (Array.isArray(back) && (!back.length || back.length > 64)) throw Error("Invalid background list")
  const pages = Array.isArray(back) ? [...back] : [back]
  for (const page of pages) {
    if (!Number.isInteger(page?.width) || !Number.isInteger(page.height) || page.width < 1 || page.height < 1) {
      throw Error("Missing or empty background page")
    }
  }
  return pages
}

/** A single PNG starts with 137 and a WebP with 82. Several start with their count and the byte length of each. */
export function atlasPages(bytes) {
  if (bytes[0] === 137 || bytes[0] === 82) return [bytes]
  const table = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const count = bytes.length >= 4 && table.getUint32(0, true)
  let at = 4 + count * 4
  if (count < 2 || count > 14 || at > bytes.length) throw Error("Invalid atlas page count. Rebuild the artwork.")
  const pages = []
  for (let i = 0; i < count; i++) {
    const size = table.getUint32(4 + i * 4, true)
    if (!size || at + size > bytes.length) throw Error("Missing atlas page " + i + ". Rebuild the artwork.")
    pages.push(bytes.subarray(at, at += size))
  }
  if (at !== bytes.length) throw Error("Unexpected bytes after the atlas pages. Rebuild the artwork.")
  return pages
}

export function quadContext(canvas, preserve = false) {
  return canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false,
    preserveDrawingBuffer: preserve, powerPreference: "high-performance" })
}

export function createQuads(canvas, { preserve, pictures, gl = quadContext(canvas, preserve) } = {}) {
  if (!gl) return null
  let specialize, program, own = [], split, cover, lists, textures, light, backgrounds, page, turn = 0 // `own` are the programs for materials, those from `split` on in the second

  function submit(vertex, fragment, inputs) {
    const made = gl.createProgram(), shaders = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].map(([type, text]) => {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, text)
      gl.compileShader(shader)
      gl.attachShader(made, shader)
      gl.deleteShader(shader) // The program owns the shader from here.
      return shader
    })
    inputs.forEach((name, at) => gl.bindAttribLocation(made, at, name))
    gl.linkProgram(made)
    return { made, shaders }
  }

  function finish({ made, shaders }) {
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) {
      if (gl.isContextLost()) throw Error("The browser took the graphics card away while the game was loading")
      const logs = [...shaders.map(shader => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(made)].map(log => (log ?? "").replace(/\0/g, "").trim())
      gl.deleteProgram(made)
      throw Error("A shader does not compile. " + logs.filter(Boolean).join("\n").replace(/\b0:(\d+)/g, (_, line) => `line ${line - 3}`))
    }
    const uniforms = {}
    for (let i = gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i--;) {
      const { name } = gl.getActiveUniform(made, i)
      uniforms[name] = gl.getUniformLocation(made, name)
    }
    return { program: made, ...uniforms }
  }

  function link(vertex, fragment, inputs) {
    return finish(submit(vertex, fragment, inputs))
  }

  const header = () => gl.getParameter(gl.SUBPIXEL_BITS) === 4 ? HEAD + "#define REND_SUBPIXEL_4 1\n#line 4\n" : HEAD
  let opening
  function begin(vertex, fragment, simple, monitor, painted) {
    if (simple === undefined || !fragment.startsWith(VARIANTS) || gl.isContextLost() || (program && !specialize)) return
    const wait = monitor?.(gl), head = header()
    function start() {
      const job = submit(head + vertex, head + (simple ? SIMPLE : "") + fragment, ["aPlace", "aStyle"])
      job.head = head
      opening = job
      return job
    }
    let job = start()
    // Decoding and texture setup can run before this is called. A lost
    // context or an abandoned load invalidates this particular program.
    return async () => {
      while (job === opening) {
        if (wait) await wait(job.made, () => job === opening, painted)
        if (job !== opening || gl.isContextLost()) return false
        opening = undefined
        let linked
        try { linked = finish(job) }
        catch (error) {
          if (gl.isContextLost()) return false
          if (!simple) throw error
          simple = false
          job = start()
          continue
        }
        specialize(simple, linked)
        return true
      }
      return false
    }
  }
  function discard() {
    if (opening) gl.deleteProgram(opening.made)
    opening = undefined
  }

  function texture(unit, image, levels) {
    if (image?.unused) return null
    const made = image?.gpu ?? gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, made)
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    if (image && !image.gpu) {
      gl.texStorage2D(gl.TEXTURE_2D, levels + 1, gl.RGBA8, image.width, image.height)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image)
      if (levels) gl.generateMipmap(gl.TEXTURE_2D)
    }
    return made
  }

  /** Takes the game's shaders and decoded pictures. All pictures need premultiplied colors. */
  function load({ vertex, fragment, atlas, back, sharp }) {
    // Check every page before replacing a live program. Avoid a synchronous driver
    // query on the first frame of each room.
    if (!Array.isArray(atlas)) atlas = [atlas]
    const pages = backgroundImages(back)
    const most = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    if (gl.isContextLost()) throw Error("The browser took the graphics card away while the game was loading")
    for (const image of [...atlas, ...pages]) {
      if (image && Math.max(image.width, image.height) > most) {
        throw Error(`This graphics card takes pictures of ${most} pixels a side at most, and the game has one of ${image.width} x ${image.height}`)
      }
    }
    const head = opening?.head ?? header()
    const painted = fragment.startsWith(OWN), rest = painted ? fragment.slice(OWN.length) : fragment, parted = Number(SPLIT.exec(rest)?.[1] ?? Infinity)
    const ways = ["", ...(painted ? parted < Infinity ? HALVES.map(half => ONLY + half) : [ONLY] : [])]
    const variants = fragment.startsWith(VARIANTS)
    const compile = way => link(head + vertex, head + way + rest, ["aPlace", "aStyle"])
    const next = []
    try {
      if (!variants) for (const way of ways) next.push(compile(way))
    } catch (error) {
      for (const linked of next) gl.deleteProgram(linked.program)
      throw error
    }
    for (const old of Object.values(textures ?? {})) gl.deleteTexture(old)
    for (const old of [program, ...own]) if (old) gl.deleteProgram(old.program)
    ;[program, ...own] = next
    split = MATERIALS + parted
    if (program) program.clips = gl.getUniformBlockIndex(program.program, "Clips") !== gl.INVALID_INDEX
    backgrounds = pages
    page = 0
    textures = { back: texture(1, backgrounds[0], 0) }
    for (let i = 0; i < atlas.length; i++) textures[i] = texture(i ? i + 2 : 0, atlas[i], sharp ? 0 : LEVELS) // 1 is the background and 2 the light
    function use(each, old) {
      gl.useProgram(each.program)
      for (let i = 0; i < atlas.length; i++) gl.uniform1i((i ? each["uPage" + i] : each.uAtlas) ?? null, i ? i + 2 : 0)
      pictures?.sample(gl, each, old)
      gl.uniform1i(each.uBack ?? null, 1)
    }
    for (const each of next) use(each)
    // Blood certifies the first list. Once we need the full program it
    // stays active, even if the next frame is simple again.
    specialize = variants ? (simple, made) => {
      if (!made && simple) {
        try { made = compile(SIMPLE) }
        catch (error) { if (gl.isContextLost()) throw error }
      }
      if (!made) { made = compile(""); simple = false }
      if (!simple) specialize = null
      use(made, program)
      if (program) gl.deleteProgram(program.program)
      program = made
    } : null
    pictures?.attach(gl, texture)
    gl.disable(gl.DITHER)
    gl.enable(gl.BLEND)
    lists ??= Array.from({ length: FRAMES }, () => {
      const vao = gl.createVertexArray(), buffer = gl.createBuffer()
      gl.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      for (const at of [0, 1]) {
        gl.enableVertexAttribArray(at)
        gl.vertexAttribDivisor(at, 1)
      }
      return { vao, buffer, room: 0 }
    })
    // WebGL needs the whole block bound even for a picture without clips. Its default binding is zero.
    if (program?.clips) for (const list of lists) {
      if (list.clips) continue
      list.clips = gl.createBuffer()
      gl.bindBuffer(gl.UNIFORM_BUFFER, list.clips)
      gl.bufferData(gl.UNIFORM_BUFFER, 255 * 16, gl.DYNAMIC_DRAW)
    }
  }

  function quads(from, count) {
    if (!count) return
    gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, BYTES, from * BYTES)
    gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_INT, BYTES, from * BYTES + 16)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
  }

  const plan = sorter(kind => kind < MATERIALS ? 0 : kind < split ? 1 : 2)
  /** Draws a part of the list, each run of quads with the program that knows them. `runs` says which of the plan's they are. */
  function scene(from, count, runs, last) {
    if (!own.length) return quads(from, count)
    for (let i = runs; i < last; i += 2) {
      gl.useProgram((plan.runs[i] ? own[plan.runs[i] - 1] : program).program)
      quads(from, plan.runs[i + 1])
      from += plan.runs[i + 1]
    }
    gl.useProgram(program.program)
  }

  // The dark is drawn first, into a small picture of its own.
  function shine(from, count, dusk, w, h) {
    // A picture that is no whole number of these pixels stretches them a little.
    const across = Math.ceil(w / COARSE), down = Math.ceil(h / COARSE)
    if (light?.across !== across || light.down !== down) {
      if (light) { gl.deleteTexture(light.made); gl.deleteFramebuffer(light.target) }
      const made = texture(2, null, 0), target = gl.createFramebuffer()
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGB10_A2, across, down)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made, 0)
      light = { made, target, across, down }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, light.target)
    gl.viewport(0, 0, across, down)
    // 0x80 leaves a color alone, which is half of what the light can hold.
    const part = shift => { const c = dusk >>> shift & 255; return c <= 128 ? c / 256 : 0.5 + (c - 128) / 254 }
    gl.clearColor(part(24), part(16), part(8), 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.uniform2f(program.uScreen, across, down)
    gl.blendColor(0.5, 0.5, 0.5, 0.5)
    gl.blendFunc(gl.CONSTANT_COLOR, gl.ONE)
    quads(from, count)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  /** Draws one list. `words` may be a view of the game's own memory. It is read before this returns. */
  function draw(words, simple = false) {
    if (gl.isContextLost()) return
    const count = words[COUNT], lights = words[LIGHTS], all = count + lights, width = words[WIDTH], height = words[HEIGHT]
    if (words.length < FIRST || words[0] !== SCHEMA || FIRST + all * WORDS > words.length || !width || !height) throw Error("The game drew no valid picture")
    if (specialize && (!program || !simple)) specialize(simple)
    const boxes = words[BOXES], end = FIRST + all * WORDS
    if (boxes > 255 || end + 4 * boxes > words.length || boxes && !program.clips) throw Error("Check the clip boxes and enable presentation.clips.")
    const index = words[WALL] & 0xffff
    if (index !== page) {
      if (index >= backgrounds.length) throw Error("Missing background page")
      const next = backgrounds[index], last = backgrounds[page]
      if (next.width === last.width && next.height === last.height) {
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, textures.back)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, next)
      } else {
        const made = texture(1, next, 0)
        gl.deleteTexture(textures.back)
        textures.back = made
      }
      page = index
    }
    const across = gl.drawingBufferWidth, down = gl.drawingBufferHeight, [left, top, w, h] = fit(across, down, width, height)
    const list = lists[turn = (turn + 1) % FRAMES]
    gl.bindVertexArray(list.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, list.buffer)
    if (list.room < all || !list.room) {
      list.room = Math.max(256, all + (all >> 1)) // a crowd that grows does not ask for more memory every time
      gl.bufferData(gl.ARRAY_BUFFER, list.room * BYTES, gl.DYNAMIC_DRAW)
    }
    const dusk = words[DUSK], lit = dusk ? Math.min(words[LIT], count) : 0
    let dark = 0 // where the runs of what lies in the dark end
    if (own.length) {
      plan.start(count, w / width)
      plan.part(words, 0, lit)
      dark = plan.runs.length
      plan.part(words, lit, count)
      if (count) gl.bufferSubData(gl.ARRAY_BUFFER, 0, plan.words, 0, count * WORDS)
      if (lights) gl.bufferSubData(gl.ARRAY_BUFFER, count * BYTES, words, FIRST + count * WORDS, lights * WORDS)
    } else if (all) gl.bufferSubData(gl.ARRAY_BUFFER, 0, words, FIRST, all * WORDS)
    if (program.clips) {
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, list.clips)
      if (boxes) gl.bufferSubData(gl.UNIFORM_BUFFER, 0, words, end, boxes * 4)
    }

    for (const each of own) {
      gl.useProgram(each.program)
      gl.uniform2f(each.uStage, width, height)
      gl.uniform2f(each.uScreen, w, h)
      if (each.uTime) gl.uniform1f(each.uTime, words[CLOCK] / 60)
    }
    gl.useProgram(program.program)
    gl.uniform2f(program.uStage, width, height)
    if (lit) shine(count, lights, dusk, w, h)
    gl.uniform2f(program.uScreen, w, h)
    gl.viewport(left, down - top - h, w, h)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    scene(0, lit, 0, dark)
    if (lit) {
      if (!cover) {
        cover = link(COVER, LAY, [])
        gl.useProgram(cover.program)
        gl.uniform1i(cover.uLight, 2)
      } else gl.useProgram(cover.program)
      gl.blendFunc(gl.DST_COLOR, gl.SRC_COLOR) // twice the color times the light
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.useProgram(program.program)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    }
    scene(lit, count - lit, dark, plan.runs.length)
  }

  /** After the browser took the card away and gave it back, nothing that was made on it is left. */
  function forget() { pictures?.lost(); opening = specialize = program = cover = lists = textures = light = backgrounds = undefined; own = [] }

  function destroy() {
    discard()
    for (const old of [program, ...own]) if (old) gl.deleteProgram(old.program)
    if (cover) gl.deleteProgram(cover.program)
    for (const t of Object.values(textures ?? {})) gl.deleteTexture(t)
    if (light) { gl.deleteTexture(light.made); gl.deleteFramebuffer(light.target) }
    for (const { vao, buffer, clips } of lists ?? []) { gl.deleteVertexArray(vao); gl.deleteBuffer(buffer); if (clips) gl.deleteBuffer(clips) }
    forget()
  }

  /** Whether a material of the game moves by itself. */
  const timed = () => own.some(each => each.uTime) || !!program?.uTime

  return { gl, begin, discard, load, draw, timed, forget, destroy }
}

/** The player's side of the renderer. It opens the block of artwork that tools/pixels/packet-art.mjs packs. `lost()`
 *  hears that the picture is gone for now and `restored()` that it can be drawn again. */
export function quadPresenter(canvas, { display, preserve, gl, lost, restored, fail, pictures, baked } = {}) {
  const quads = createQuads(canvas, { preserve, pictures, gl })
  if (!quads) throw Object.assign(Error(`${display ?? "This game"} needs WebGL 2, which this browser does not offer. ` +
    "Turn on hardware acceleration in its settings, or try a current version of another browser."), { plain: true })
  let shown, ready = false, pending, upgrade, nextSize
  // The list on the canvas, how long it is and for which size it was drawn. While a game stands still, every list is like the one
  // before. The canvas then keeps its picture and the graphics card sleeps.
  const still = new Uint32Array(STILL)
  let length = 0, across = 0, down = 0, simpleList = false
  function again(words) {
    if (!length || across !== canvas.width || down !== canvas.height) return false
    for (let i = 0; i < length; i++) if (words[i] !== still[i] && (i !== CLOCK || quads.timed())) return false
    return true
  }
  function remember(words, simple) {
    simpleList = simple
    const used = FIRST + (words[COUNT] + words[LIGHTS]) * WORDS + words[BOXES] * 4
    if (used > STILL) return
    still.set(words.subarray(0, used))
    length = used
    across = canvas.width
    down = canvas.height
  }
  function backgroundLink(install, redraw, replay) {
    const task = { replay, changed: !replay }
    pending = task
    install().then(installed => {
      if (!installed || task !== pending) return
      pending = undefined
      if (task.changed) redraw()
    }).catch(fail)
  }
  function draw(words, simple = false) {
    if (!ready) return
    if (again(words)) {
      if (!nextSize) return
      if (pending) { pending.changed = true; return }
    }
    // Only presentation waits. The next refresh after linking uses the
    // current world, never a queue of obsolete frames or game inputs.
    if (pending) { pending.changed = true; return false }
    if (!simple && upgrade) {
      const { monitor, redraw } = upgrade
      upgrade = undefined
      const install = quads.begin(shown.vertex, shown.fragment, false, monitor, false)
      if (install) { backgroundLink(install, redraw); return false }
    }
    length = 0
    if (nextSize) {
      [canvas.width,canvas.height] = nextSize
      nextSize = undefined
    }
    quads.draw(words, simple)
    remember(words, simple)
  }
  const picture = bytes => createImageBitmap(new Blob([bytes], { type: bytes[0] === 82 ? "image/webp" : "image/png" }),
    { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" })
  function close(art) {
    art?.atlas.forEach(image => image.close())
    art?.back.forEach(image => image.close())
  }
  async function prepare(bytes, simple, blackPage, first) {
    if (bytes.length < 44) throw Error("Invalid artwork for quads")
    const info = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 44, 44)
    if (info.getUint32(0) !== 0x52504131 || info.getUint32(8, true) !== 3) throw Error("Invalid artwork for quads")
    let at = info.getUint32(4, true)
    const parts = [12, 16, 20, 24].map(size => bytes.subarray(at, at += info.getUint32(size, true)))
    if (at > bytes.length - 44) throw Error("Truncated artwork for quads")
    const text = part => new TextDecoder().decode(part)
    const sharp = info.getUint32(28, true)
    if (sharp > 1) throw Error("Invalid atlas filter")
    const sheets = atlasPages(parts[2])
    const files = [...sheets, ...backgroundPages(parts[3])]
    const vertex = text(parts[0]), fragment = text(parts[1])
    // The packet's shader marker and the real Blood list must both agree.
    // A successful clear is the actual first frame, including letterboxing.
    const replay = !shown && simple && first && fragment.startsWith(VARIANTS) &&
      !quads.gl.isContextLost() && first.paint(quads.gl)
    if (replay) remember(first.words, simple)
    const install = !shown && quads.begin(vertex, fragment, simple, first?.monitor, !!replay)
    // Only one deflated atlas may occupy staging memory at a time.
    let previous = Promise.resolve()
    const decoded = await Promise.allSettled(files.map((file, i) => {
      // Only this initial package lives in the module owning blackPage.
      // Multiple backgrounds can be replaced in place and need bitmaps.
      if (blackPage && (i < sheets.length || files.length === sheets.length + 1)) {
        const side = blackPage(file.byteOffset, file.length)
        const atlas = i < sheets.length
        if (side === (atlas ? 8 : 1) && fragment.startsWith(VARIANTS) &&
            fragment.includes(atlas ? "#define REND_BLACK_ATLAS 1\n" : "#define REND_BLACK_BACK 1\n")) {
          return { width:side, height:side, unused:true, close() {} }
        }
      }
      if (!baked || i >= sheets.length) return picture(file)
      previous = previous.then(() => baked(quads.gl, file, i, sharp, picture))
      return previous
    }))
    const failed = decoded.find(result => result.status === "rejected")
    if (failed) {
      quads.discard()
      for (const result of decoded) result.value?.close()
      throw failed.reason
    }
    const images = decoded.map(result => result.value)
    const atlas = images.slice(0, sheets.length), back = images.slice(sheets.length)
    const next = { vertex, fragment, atlas, back, sharp }
    return { abort() { quads.discard(); close(next) }, commit() {
      const old = shown
      if (!replay) length = 0
      // Without a card everything waits for `webglcontextrestored` below.
      try { quads.load(next); ready = true } catch (error) {
        quads.discard()
        if (!quads.gl.isContextLost()) { close(next); throw error }
        ready = false
      }
      shown = next
      close(old)
      upgrade = ready && install && simple && first ? { monitor: first.monitor, redraw: first.redraw } : undefined
      if (!ready || !install) return
      if (!replay) return install()
      backgroundLink(install, first.redraw, replay)
    } }
  }
  // The browser can take the picture away at any time, for example when a laptop changes its graphics card.
  const onLost = event => { event.preventDefault(); ready = false; length = 0; pending = upgrade = undefined; quads.forget(); lost?.() }
  const onRestore = async () => {
    const art = shown
    if (art) try {
      for (let i = 0; i < art.atlas.length; i++) {
        if (!art.atlas[i].restore) continue
        const page = await art.atlas[i].restore()
        if (art !== shown || quads.gl.isContextLost()) { page.close(); return }
        art.atlas[i] = page
      }
      quads.load(art)
      ready = true
      restored?.()
    } catch (error) { fail?.(error) }
  }
  canvas.addEventListener("webglcontextlost", onLost)
  canvas.addEventListener("webglcontextrestored", onRestore)
  /** The picture on the canvas as RGBA from the top left. Without `preserve` only right after a draw. */
  function read() {
    if (!preserve && length) {
      if (pending?.replay) pending.replay()
      else quads.draw(still.subarray(0, length), simpleList)
    }
    const { gl } = quads, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, row = w * 4
    const found = new Uint8Array(row * h), turned = new Uint8ClampedArray(row * h)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, found)
    for (let y = 0; y < h; y++) turned.set(found.subarray(y * row, y * row + row), (h - 1 - y) * row)
    return turned
  }
  function destroy() {
    canvas.removeEventListener("webglcontextlost", onLost)
    canvas.removeEventListener("webglcontextrestored", onRestore)
    ready = false
    pending = upgrade = undefined
    close(shown)
    shown = undefined
    quads.destroy()
  }
  /** Something that no list says has changed, such as the pixels of a loaded picture. */
  const wake = () => { length = 0 }
  // Resizing a drawing buffer erases it. Keep the last visible frame
  // scaled by CSS until a replacement can actually be drawn.
  function resize(size) {
    nextSize = size[0] === canvas.width && size[1] === canvas.height ? undefined : size
    return !!nextSize
  }
  return { prepare, read, draw, wake, resize, destroy }
}
