// Draws the list of rend.Canvas with WebGL 2, at the size of its canvas. docs/drawing.md describes the list and the
// rules for every pixel. engine/shaders/quads.vert and quads.frag come with the game's artwork.

const SCHEMA = 5, CLOCK = 1, COUNT = 32, LIGHTS = 33, LIT = 34, DUSK = 35, WIDTH = 36, HEIGHT = 37, BOXES = 38
const FIRST = 40, WORDS = 8, BYTES = WORDS * 4
const FRAMES = 3 // the card may still read the list of an earlier picture, so every picture in a row has its own
const LEVELS = 3 // smaller copies of the atlas
const COARSE = 4 // the light has a pixel for this many of the screen, along each side

// A game's own materials get a program of their own. A card reserves room for the largest way through a program, so in one with
// everything each letter and sprite would pay for them.
const OWN = "#define REND_MATERIAL 1\n", ONLY = OWN + "#define REND_ONLY_MATERIAL 1\n", KIND = 7, MATERIALS = 128

const HEAD = "#version 300 es\nprecision highp float; precision highp int;\nprecision highp sampler2D;\n"
// The light covers the whole picture. 0.5 in it leaves a color alone and 1 doubles it.
const COVER = `${HEAD}out vec2 vAt; void main() { vAt = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(vAt * 2.0 - 1.0, 0.0, 1.0); }`
const LAY = `${HEAD}uniform sampler2D uLight; in vec2 vAt; out vec4 oColor; void main() { oColor = vec4(textureLod(uLight, vAt, 0.0).rgb, 1.0); }`

/** The largest picture of the stage's shape that fits, as left, top, width and height from the top left. */
export function fit(across, down, width, height) {
  const w = Math.max(1, Math.min(across, Math.floor(down * width / height))), h = Math.max(1, Math.min(down, Math.floor(across * height / width)))
  return [(across - w) >> 1, (down - h) >> 1, w, h]
}

/** A single PNG starts with 137. Several start with their count and the byte length of each. */
export function atlasPages(bytes) {
  if (bytes[0] === 137) return [bytes]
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

export function createQuads(canvas, { preserve = false, pictures } = {}) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false,
    preserveDrawingBuffer: preserve, powerPreference: "high-performance" })
  if (!gl) return null
  let program, own, cover, lists, textures, light, turn = 0

  function link(vertex, fragment, inputs) {
    const made = gl.createProgram(), shaders = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].map(([type, text]) => {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, text)
      gl.compileShader(shader)
      gl.attachShader(made, shader)
      return shader
    })
    inputs.forEach((name, at) => gl.bindAttribLocation(made, at, name))
    gl.linkProgram(made)
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) {
      if (gl.isContextLost()) throw Error("The browser took the graphics card away while the game was loading")
      const logs = [...shaders.map(shader => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(made)].map(log => (log ?? "").replace(/\0/g, "").trim())
      throw Error("A shader does not compile. " + logs.filter(Boolean).join("\n").replace(/\b0:(\d+)/g, (_, line) => `line ${line - 3}`))
    }
    const uniforms = {}
    for (let i = gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i--;) {
      const { name } = gl.getActiveUniform(made, i)
      uniforms[name] = gl.getUniformLocation(made, name)
    }
    return { program: made, ...uniforms }
  }

  function texture(unit, image, levels) {
    const made = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, made)
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    if (image) {
      const most = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      if (Math.max(image.width, image.height) > most) throw Error(`This graphics card takes pictures of ${most} pixels a side at most, and the game has one of ${image.width} x ${image.height}`)
      gl.texStorage2D(gl.TEXTURE_2D, levels + 1, gl.RGBA8, image.width, image.height)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image)
      if (levels) gl.generateMipmap(gl.TEXTURE_2D)
    }
    return made
  }

  /** Takes the game's shaders and decoded pictures. All pictures need premultiplied colors. */
  function load({ vertex, fragment, atlas, back }) {
    const painted = fragment.startsWith(OWN), rest = painted ? fragment.slice(OWN.length) : fragment
    const next = [link(HEAD + vertex, HEAD + rest, ["aPlace", "aStyle"]), ...(painted ? [link(HEAD + vertex, HEAD + ONLY + rest, ["aPlace", "aStyle"])] : [])]
    for (const old of Object.values(textures ?? {})) gl.deleteTexture(old)
    for (const old of [program, own]) if (old) gl.deleteProgram(old.program)
    ;[program, own] = next
    program.clips = gl.getUniformBlockIndex(program.program, "Clips") !== gl.INVALID_INDEX
    cover ??= link(COVER, LAY, [])
    textures = { back: texture(1, back, 0) }
    for (let i = 0; i < atlas.length; i++) textures[i] = texture(i ? i + 2 : 0, atlas[i], LEVELS) // 1 is the background and 2 the light
    for (const each of next) {
      gl.useProgram(each.program)
      for (let i = 0; i < atlas.length; i++) gl.uniform1i((i ? each["uPage" + i] : each.uAtlas) ?? null, i ? i + 2 : 0)
      pictures?.sample(gl, each)
      gl.uniform1i(each.uBack ?? null, 1)
    }
    pictures?.attach(gl, texture)
    gl.useProgram(cover.program)
    gl.uniform1i(cover.uLight, 2)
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
    if (program.clips) for (const list of lists) {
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

  /** Draws a part of the list in order, each run of quads with the program that knows them. */
  function scene(words, from, to) {
    if (!own) return quads(from, to - from)
    const painted = at => (words[FIRST + at * WORDS + KIND] & 255) >= MATERIALS
    for (let at = from; at < to;) {
      const which = painted(at), first = at
      while (++at < to && painted(at) === which);
      gl.useProgram((which ? own : program).program)
      quads(first, at - first)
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
  function draw(words) {
    if (gl.isContextLost()) return
    const count = words[COUNT], lights = words[LIGHTS], all = count + lights, width = words[WIDTH], height = words[HEIGHT]
    if (words[0] !== SCHEMA || FIRST + all * WORDS > words.length || !width || !height) throw Error("The game drew no valid picture")
    const boxes = words[BOXES], end = FIRST + all * WORDS
    if (boxes > 255 || end + 4 * boxes > words.length || boxes && !program.clips) throw Error("Check the clip boxes and enable presentation.clips.")
    const across = gl.drawingBufferWidth, down = gl.drawingBufferHeight, [left, top, w, h] = fit(across, down, width, height)
    const list = lists[turn = (turn + 1) % FRAMES]
    gl.bindVertexArray(list.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, list.buffer)
    if (list.room < all || !list.room) {
      list.room = Math.max(256, all + (all >> 1)) // a crowd that grows does not ask for more memory every time
      gl.bufferData(gl.ARRAY_BUFFER, list.room * BYTES, gl.DYNAMIC_DRAW)
    }
    if (all) gl.bufferSubData(gl.ARRAY_BUFFER, 0, words, FIRST, all * WORDS)
    if (program.clips) {
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, list.clips)
      if (boxes) gl.bufferSubData(gl.UNIFORM_BUFFER, 0, words, end, boxes * 4)
    }

    if (own) {
      gl.useProgram(own.program)
      gl.uniform2f(own.uStage, width, height)
      gl.uniform2f(own.uScreen, w, h)
      if (own.uTime) gl.uniform1f(own.uTime, words[CLOCK] / 60)
    }
    gl.useProgram(program.program)
    gl.uniform2f(program.uStage, width, height)
    const dusk = words[DUSK], lit = dusk ? Math.min(words[LIT], count) : 0
    if (lit) shine(count, lights, dusk, w, h)
    gl.uniform2f(program.uScreen, w, h)
    gl.viewport(left, down - top - h, w, h)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    scene(words, 0, lit)
    if (lit) {
      gl.useProgram(cover.program)
      gl.blendFunc(gl.DST_COLOR, gl.SRC_COLOR) // twice the color times the light
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.useProgram(program.program)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    }
    scene(words, lit, count)
  }

  /** After the browser took the card away and gave it back, nothing that was made on it is left. */
  function forget() { pictures?.lost(); program = own = cover = lists = textures = light = undefined }

  return { gl, load, draw, forget }
}

/** The player's side of the renderer. It opens the block of artwork that tools/pixels/packet-art.mjs packs. `lost()`
 *  hears that the picture is gone for now and `restored()` that it can be drawn again. */
export function quadPresenter(canvas, { display, preserve, lost, restored, fail, pictures } = {}) {
  const quads = createQuads(canvas, { preserve, pictures })
  if (!quads) throw Object.assign(Error(`${display ?? "This game"} needs WebGL 2, which this browser does not offer. ` +
    "Turn on hardware acceleration in its settings, or try a current version of another browser."), { plain: true })
  let shown, ready = false
  const picture = bytes => createImageBitmap(new Blob([bytes], { type: bytes[0] === 82 ? "image/webp" : "image/png" }),
    { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" })
  async function prepare(bytes) {
    const info = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 44, 44)
    if (bytes.length < 44 || info.getUint32(0) !== 0x52504131 || info.getUint32(8, true) !== 3) throw Error("Invalid artwork for quads")
    let at = info.getUint32(4, true)
    const parts = [12, 16, 20, 24].map(size => bytes.slice(at, at += info.getUint32(size, true)))
    if (at > bytes.length - 44) throw Error("Truncated artwork. Rebuild the atlas pages.")
    const text = part => new TextDecoder().decode(part)
    const [back, ...atlas] = await Promise.all([parts[3], ...atlasPages(parts[2])].map(picture))
    const next = { vertex: text(parts[0]), fragment: text(parts[1]), atlas, back }
    return { abort() {}, commit() {
      shown = next
      // Without a card everything waits for `webglcontextrestored` below.
      try { quads.load(next); ready = true } catch (error) { if (!quads.gl.isContextLost()) throw error }
    } }
  }
  // The browser can take the picture away at any time, for example when a laptop changes its graphics card.
  canvas.addEventListener("webglcontextlost", event => { event.preventDefault(); ready = false; quads.forget(); lost?.() })
  canvas.addEventListener("webglcontextrestored", () => {
    if (shown) try { quads.load(shown); ready = true; restored?.() } catch (error) { fail?.(error) }
  })
  /** The picture on the canvas as RGBA from the top left. Without `preserve` only right after a draw. */
  function read() {
    const { gl } = quads, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, row = w * 4
    const found = new Uint8Array(row * h), turned = new Uint8ClampedArray(row * h)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, found)
    for (let y = 0; y < h; y++) turned.set(found.subarray(y * row, y * row + row), (h - 1 - y) * row)
    return turned
  }
  return { prepare, read, draw: words => { if (ready) quads.draw(words) }, destroy() {} }
}
