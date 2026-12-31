// Draws the list of rend.Canvas with WebGL 2, at the size of its canvas. docs/drawing.md describes the list and the
// rules for every pixel. engine/shaders/quads.vert and quads.frag come with the game's artwork.

// Fixed exports omit unused paths. A direct import keeps the full renderer.
const BACKGROUNDS = import.meta.rendBackgrounds !== false, CLIPS = import.meta.rendClips !== false
const CUSTOM = import.meta.rendMaterials !== false, PICTURES = import.meta.rendPictures !== false
const PIECES = import.meta.rendPieces !== false
// Painted pieces of the one game on this page. A game without them does not ship a word about it.
let pieces
export function showPieces(painted) { pieces = painted }
// And the pictures that it shows by name.
const LIBRARY = import.meta.rendLibrary !== false
let library
export function showLibrary(named) { library = named }
const ADAPTIVE = import.meta.rendVariants !== false, BAKED = import.meta.rendBaked !== false
const REPEATS = import.meta.rendRepeats !== false

const SCHEMA = 5, CLOCK = 1, WALL = 17, COUNT = 32, LIGHTS = 33, LIT = 34, DUSK = 35, WIDTH = 36, HEIGHT = 37, BOXES = 38
const FIRST = 40, WORDS = 8, BYTES = WORDS * 4
const FRAMES = 3 // the card may still read the list of an earlier picture, so every picture in a row has its own
const LEVELS = 3 // smaller copies of the atlas
const COARSE = 4 // the light has a pixel for this many of the screen, along each side

// A game's own materials get a program of their own. A card reserves room for the largest way through a program, so in one with
// everything each letter and sprite would pay for them. A game can part them once more for the same reason, with REND_SPLIT.
const OWN = "#define REND_MATERIAL 1\n", ONLY = OWN + "#define REND_ONLY_MATERIAL 1\n", KIND = 7, MATERIALS = 128
const NUMBERS = { premultiplyAlpha: "none", colorSpaceConversion: "none" }
const VARIANTS = "#define REND_VARIANTS 1\n", SIMPLE = "#define REND_SIMPLE 1\n"
const SPLIT = /^#define REND_SPLIT (\d+)$/m, HALVES = ["#define REND_BELOW 1\n", "#define REND_ABOVE 1\n"]

const HEAD = "#version 300 es\nprecision highp float; precision highp int;\nprecision highp sampler2D;\n"
// The light covers the whole picture. 0.5 in it leaves a color alone and 1 doubles it.
const COVER = `${HEAD}out vec2 vAt; void main() { vAt = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(vAt * 2.0 - 1.0, 0.0, 1.0); }`
const LAY = `${HEAD}uniform sampler2D uLight; in vec2 vAt; out vec4 oColor; void main() { oColor = vec4(textureLod(uLight, vAt, 0.0).rgb, 1.0); }`

// Two pixels of red 255, green 128 and blue 64, the first with alpha 0 and the second with 1, in a PNG that asks for another gamma.
const PROBE = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAABGdBTUEAADqYUFilQgAAAA9JREFUeNpj+N/gwADEjAAS/gOAsbGfTwAAAABJRU5ErkJggg=="

const STILL = FIRST + 4096 * WORDS // a longer list never stands still, and to compare it would cost more than it saves
const NEAR = 64 // how many sprites and letters a material may pass at most

/** Whether the card gets the numbers in a file from an ImageBitmap. A browser that multiplies them by alpha or changes them for
 *  the screen does not say so, and one that hides what a page reads back counts as such.
 *  Nothing when the card is gone, because that says nothing about the browser. */
async function plain(gl) {
  const found = new Uint8Array(8)
  let image
  try {
    image = await createImageBitmap(new Blob([Uint8Array.from(atob(PROBE), one => one.charCodeAt())], { type: "image/png" }), NUMBERS)
  } catch { return false } // it has no ImageBitmap or refuses these options
  let unit, made, target
  try {
    unit = gl.getParameter(gl.ACTIVE_TEXTURE)
    gl.activeTexture(gl.TEXTURE13)
    gl.bindTexture(gl.TEXTURE_2D, made = gl.createTexture())
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target = gl.createFramebuffer())
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made, 0)
    gl.readPixels(0, 0, 2, 1, gl.RGBA, gl.UNSIGNED_BYTE, found)
  } catch { /* what it found so far decides */ } finally {
    image.close()
    gl.deleteFramebuffer(target ?? null)
    gl.deleteTexture(made ?? null)
    if (unit) gl.activeTexture(unit)
  }
  return gl.isContextLost() ? undefined : found.join() === "255,128,64,0,255,128,64,1"
}

// A hard opaque solid exactly covering the stage can become the attachment clear.
// The center and half-size are identical in 1/256ths. Upper size bits share x and y.
function stageFill(words, at, width, height) {
  const x = width * 128, y = height * 128
  return words[at + KIND] === 0 && !words[at + 6] && (words[at + 5] & 255) === 255 &&
    x < 0x800000 && y < 0x800000 &&
    words[at] === x + (x >>> 16) * 0x1000000 && words[at + 1] === y + (y >>> 16) * 0x1000000 &&
    words[at + 2] === ((x & 65535) | y << 16) >>> 0 ? words[at + 5] : 0
}

// Same eight probes as quad_glows in quad_art.h. Sampling only chooses a strip
// length. Each glow still has to pass the exact size, turn and clip tests in GLSL.
export function denseGlows(words, count, width, height, w, h) {
  if (count < 128) return false
  let found = 0
  for (let i = 1; i < 16; i += 2) {
    const at = FIRST + Math.floor(i * count / 16) * WORDS
    if ((words[at + KIND] & ~0x100) !== 3 || words[at + 6]) continue
    const x = words[at + 2] & 65535 | words[at] >>> 24 << 16, y = words[at + 2] >>> 16 | words[at + 1] >>> 24 << 16
    if (x * w >= width * 128 * 40 && y * h >= height * 128 * 40 && ++found === 4) return true
  }
  return false
}

/** Orders quads for the programs that draw them, since each change between two programs costs a draw call. Plates and the words
 *  on them take turns in most lists. A material moves in front of the words since the last one if it touches none of them, which
 *  leaves the picture as it is. `program(kind)` gives a number, 0 for sprites, letters and shapes. */
export function sorter(program) {
  const early = [], late = [], boxes = new Int32Array(NEAR * 4 + 4), OWN_BOX = NEAR * 4
  const plan = { words: new Uint32Array(0), runs: [], start, part, direct } // the quads in their new order, and [program, count, program, count, …]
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
  // A long stretch of shapes cannot be crossed by a material. When a whole
  // layer already has one contiguous material run there, upload the source
  // buffer directly, without scratch storage, overlap tests or reordering.
  function direct(words, count) {
    if (count <= NEAR) return false
    const last = FIRST + count * WORDS
    let at = FIRST
    while (at < last && !(words[at + KIND] & MATERIALS)) at += WORDS
    const before = (at - FIRST) / WORDS
    if (before && before <= NEAR) return false
    const own = at < last ? program(words[at + KIND] & 255) : 0
    while (at < last && program(words[at + KIND] & 255) === own) at += WORDS
    const after = (last - at) / WORDS
    for (; at < last; at += WORDS) if (words[at + KIND] & MATERIALS) return false
    plan.runs.length = 0
    if (before) plan.runs.push(0, before)
    if (own) plan.runs.push(own, count - before - after)
    if (after) plan.runs.push(0, after)
    return true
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

function materialUniforms(gl, each, words, width, height, w, h) {
  gl.useProgram(each.program)
  gl.uniform2f(each.uStage, width, height)
  gl.uniform2f(each.uScreen, w, h)
  if (each.uTime) gl.uniform1f(each.uTime, words[CLOCK] / 60)
}

// A game that groups its own layers needs no overlap checks, sorted copy or run
// buffer. Upload once, then submit every contiguous range in the author's order.
export function orderedMaterials(gl, quads, programs) {
  function upload(words, count, lit, lights, width, height, w, h) {
    materialUniforms(gl, programs[1], words, width, height, w, h)
  }
  function scene(from, beforeDusk, glows, words, end) {
    let own = 0 // Each layer begins and ends with the built-in program active.
    for (let i = from; i < end; i++) {
      const next = words[FIRST + i * WORDS + KIND] & MATERIALS
      if (next === own) continue
      quads(from, i - from, glows && !own)
      gl.useProgram(programs[next ? 1 : 0].program)
      from = i
      own = next
    }
    quads(from, end - from, glows && !own)
    if (own) gl.useProgram(programs[0].program)
  }
  return { ways: ["", ONLY], upload, scene }
}

// This entire path drops out of fixed pages without custom materials. Keep its
// buffers with the programs they serve. A failed reload must leave both intact.
export function materials(gl, quads, programs, fragment) {
  const split = Number(SPLIT.exec(fragment)?.[1] ?? Infinity)
  const ways = split < Infinity ? ["", ...HALVES.map(half => ONLY + half)] : ["", ONLY]
  const plan = sorter(kind => kind < MATERIALS ? 0 : kind < MATERIALS + split ? 1 : 2)
  let dark = 0
  function upload(words, count, lit, lights, width, height, w, h) {
    for (let i = 1; i < programs.length; i++) materialUniforms(gl, programs[i], words, width, height, w, h)
    dark = 0
    if (!lit && plan.direct(words, count)) return null
    plan.start(count, w / width)
    plan.part(words, 0, lit)
    dark = plan.runs.length
    plan.part(words, lit, count)
    if (count) gl.bufferSubData(gl.ARRAY_BUFFER, 0, plan.words, 0, count * WORDS)
    if (lights) gl.bufferSubData(gl.ARRAY_BUFFER, count * BYTES, words, FIRST + count * WORDS, lights * WORDS)
    return plan.words
  }

  function scene(from, beforeDusk, glows) {
    const end = beforeDusk ? dark : plan.runs.length
    for (let i = beforeDusk ? 0 : dark; i < end; i += 2) {
      gl.useProgram(programs[plan.runs[i]].program)
      quads(from, plan.runs[i + 1], glows && !plan.runs[i])
      from += plan.runs[i + 1]
    }
    gl.useProgram(programs[0].program)
  }
  return { ways, upload, scene, runs: plan.runs }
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

// The pictures that repeat stand before the backgrounds.
export function repeatedPages(bytes) {
  const pages = [], view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (bytes.length < 8 || view.getUint32(0) !== 0x52505231) return { pages, rest: bytes } // RPR1
  const count = view.getUint32(4, true)
  let at = 8 + count * 4
  if (!count || count > 8 || at > bytes.length) throw Error("Invalid list of pictures that repeat")
  for (let i = 0; i < count; i++) pages.push(bytes.subarray(at, at += view.getUint32(8 + i * 4, true)))
  if (at > bytes.length) throw Error("Invalid list of pictures that repeat")
  return { pages, rest: bytes.subarray(at) }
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

export function createQuads(canvas, options) { return renderer(canvas, options, materials) }

function renderer(canvas, { preserve, pictures, gl = quadContext(canvas, preserve) } = {}, arrange) {
  if (!gl) return null
  let opening, replaceProgram, program, programs = [], custom, cover, lists, textures, light, backgrounds, page, turn = 0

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
  // With a Blood hint submit just that variant. Without one submit the
  // regular shader and all passes needed by the game's own materials.
  function begin(vertex, fragment, simple) {
    if (gl.isContextLost()) return
    const head = header()
    const shader = source => submit(head + vertex, head + source, ["aPlace", "aStyle"])
    if (ADAPTIVE && simple !== undefined) {
      const job = shader((simple ? SIMPLE : "") + fragment)
      opening = job
      return {
        program: job.made,
        current: () => job === opening && !gl.isContextLost(),
        install() {
          opening = undefined
          let linked
          try { linked = finish(job) }
          catch (error) {
            if (!simple && !gl.isContextLost()) throw error
            return false
          }
          replaceProgram(linked)
          return true
        },
      }
    }
    // An ordinary page can link all of its material passes together.
    // Defer every status and uniform query until the images are decoded.
    const painted = fragment.startsWith(OWN), rest = painted ? fragment.slice(OWN.length) : fragment
    if (painted && !arrange) throw Error("Rebuild the player for custom materials.")
    const programs = [], paint = CUSTOM && painted ? arrange(gl, quads, programs, rest) : null
    opening = { jobs: (paint?.ways ?? [""]).map(way => shader(way + rest)), programs, paint }
  }
  function discard() {
    if (opening) for (const job of opening.jobs ?? [opening]) gl.deleteProgram(job.made)
    opening = undefined
  }

  function texture(unit, image, levels) {
    if (ADAPTIVE && image?.unused) return null
    const made = (BAKED && image?.gpu) || gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, made)
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    if (image && !(BAKED && image.gpu)) {
      gl.texStorage2D(gl.TEXTURE_2D, levels + 1, gl.RGBA8, image.width, image.height)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image)
      if (levels) gl.generateMipmap(gl.TEXTURE_2D)
    }
    return made
  }

  // Layers of one texture take one of the 16 places that a shader has at least. 12 belongs to a library, 14 and 15 to painted pieces.
  function repeated(images) {
    const made = gl.createTexture(), kind = gl.TEXTURE_2D_ARRAY, side = images[0].width
    gl.activeTexture(gl.TEXTURE13)
    gl.bindTexture(kind, made)
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR) // It repeats and is smooth by itself.
    gl.texStorage3D(kind, Math.log2(side) + 1, gl.RGBA8, side, side, images.length)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE) // Only an element heeds it, and no other picture is one.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false) // The same, for a context that somebody else has used.
    images.forEach((image, i) => gl.texSubImage3D(kind, 0, 0, 0, i, side, side, 1, gl.RGBA, gl.UNSIGNED_BYTE, image))
    gl.generateMipmap(kind)
    return made
  }

  /** Takes the game's shaders and decoded pictures. All pictures need premultiplied colors, except `back.repeats`. */
  function load({ vertex, fragment, atlas, back, sharp }) {
    // Check every page before replacing a live program. Avoid a synchronous driver
    // query on the first frame of each room.
    if (!Array.isArray(atlas)) atlas = [atlas]
    const pages = BACKGROUNDS ? backgroundImages(back) : back
    const most = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    if (gl.isContextLost()) throw Error("The browser took the graphics card away while the game was loading")
    for (const image of [...atlas, ...pages]) {
      if (image && Math.max(image.width, image.height) > most) {
        throw Error(`This graphics card takes pictures of ${most} pixels a side at most, and the game has one of ${image.width} x ${image.height}`)
      }
    }
    if (!opening) begin(vertex, fragment)
    const next = opening?.programs ?? []
    const paint = opening?.paint
    if (opening?.jobs) {
      try {
        while (opening.jobs.length) next.push(finish(opening.jobs.shift()))
      } catch (error) {
        for (const linked of next) gl.deleteProgram(linked.program)
        discard()
        throw error
      }
      opening = undefined
    }
    for (const old of Object.values(textures ?? {})) gl.deleteTexture(old)
    for (const old of programs) gl.deleteProgram(old.program)
    programs = next
    custom = paint
    program = next[0]
    const strips = vertex.startsWith("const int GLOW_STRIP = 4;")
    if (program) {
      program.strips = strips
      program.clips = CLIPS && gl.getUniformBlockIndex(program.program, "Clips") !== gl.INVALID_INDEX
    }
    backgrounds = pages
    page = 0
    textures = { back: texture(1, backgrounds[0], 0) }
    for (let i = 0; i < atlas.length; i++) textures[i] = texture(i ? i + 2 : 0, atlas[i], sharp ? 0 : LEVELS) // 1 is the background and 2 the light
    if (REPEATS && back?.repeats?.length) textures.repeats = repeated(back.repeats)
    function use(each, old) {
      gl.useProgram(each.program)
      for (let i = 0; i < atlas.length; i++) gl.uniform1i((i ? each["uPage" + i] : each.uAtlas) ?? null, i ? i + 2 : 0)
      PICTURES && pictures?.sample(gl, each, old)
      gl.uniform1i(each.uBack ?? null, 1)
      if (REPEATS) gl.uniform1i(each.uRepeats ?? null, 13)
      PIECES && pieces?.sample(each)
      LIBRARY && library?.sample(each)
    }
    PIECES && pieces?.attach(gl)
    LIBRARY && library?.attach(gl)
    for (const each of next) use(each)
    // Only an initial link submitted before image decoding can install
    // variants. Other pages and a restored context load the full program.
    replaceProgram = ADAPTIVE && opening ? made => {
      use(made, program)
      if (program) gl.deleteProgram(program.program)
      made.strips = strips
      programs[0] = program = made
    } : null
    PICTURES && pictures?.attach(gl, texture)
    gl.disable(gl.DITHER)
    gl.enable(gl.BLEND)
    lists ??= Array.from({ length: FRAMES }, () => {
      const vao = gl.createVertexArray(), buffer = gl.createBuffer()
      gl.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      for (const at of [0, 1]) {
        // A clear can leave the lighting pass as the first draw on this list.
        gl.vertexAttribIPointer(at, 4, gl.UNSIGNED_INT, BYTES, at * 16)
        gl.enableVertexAttribArray(at)
        gl.vertexAttribDivisor(at, 1)
      }
      return { vao, buffer, room: 0 }
    })
    // WebGL needs the whole block bound even for a picture without clips. Its default binding is zero.
    if (CLIPS && program?.clips) for (const list of lists) {
      if (list.clips) continue
      list.clips = gl.createBuffer()
      gl.bindBuffer(gl.UNIFORM_BUFFER, list.clips)
      gl.bufferData(gl.UNIFORM_BUFFER, 255 * 16, gl.DYNAMIC_DRAW)
    }
  }

  function quads(from, count, glows = false) {
    if (!count) return
    gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, BYTES, from * BYTES)
    gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_INT, BYTES, from * BYTES + 16)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, glows ? 4 : 0, glows ? 8 : 4, count)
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
    if (words.length < FIRST || words[0] !== SCHEMA || FIRST + all * WORDS > words.length || !width || !height) throw Error("The game drew no valid picture")
    const boxes = words[BOXES], end = FIRST + all * WORDS
    if (boxes > 255 || end + 4 * boxes > words.length || boxes && !program.clips) throw Error("Check the clip boxes and enable presentation.clips.")
    const index = words[WALL] & 0xffff
    if (index >= backgrounds.length) throw Error("Missing background page")
    if (BACKGROUNDS && index !== page) {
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
    const sorted = CUSTOM ? custom?.upload(words, count, lit, lights, width, height, w, h) : null
    if (!sorted && all) gl.bufferSubData(gl.ARRAY_BUFFER, 0, words, FIRST, all * WORDS)
    if (CLIPS && program.clips) {
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, list.clips)
      if (boxes) gl.bufferSubData(gl.UNIFORM_BUFFER, 0, words, end, boxes * 4)
    }

    gl.useProgram(program.program)
    gl.uniform2f(program.uStage, width, height)
    if (lit) shine(count, lights, dusk, w, h)
    gl.uniform2f(program.uScreen, w, h)
    gl.viewport(left, down - top - h, w, h)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    // Clears include the bars. Only replace a fill on a surface with none,
    // and look at the first quad in final draw order, after material sorting.
    const fill = count && w === across && h === down && stageFill(sorted ?? words, sorted ? 0 : FIRST, width, height)
    const start = fill ? 1 : 0
    const glows = program.strips && denseGlows(words, count, width, height, w, h)
    gl.clearColor((fill >>> 24) / 255, (fill >>> 16 & 255) / 255, (fill >>> 8 & 255) / 255, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (CUSTOM && fill && custom?.runs) custom.runs[1]--
    if (lit) {
      if (CUSTOM && custom) custom.scene(start, true, glows, words, lit)
      else quads(start, lit - start, glows)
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
    const from = lit || start
    if (CUSTOM && custom) custom.scene(from, false, glows, words, count)
    else quads(from, count - from, glows)
  }

  /** After the browser took the card away and gave it back, nothing that was made on it is left. */
  function forget() {
    if (PICTURES) pictures?.lost()
    if (PIECES) pieces?.lost()
    if (LIBRARY) library?.lost()
    opening = replaceProgram = program = custom = cover = lists = textures = light = backgrounds = undefined
    programs = []
  }

  function destroy() {
    discard()
    for (const old of programs) gl.deleteProgram(old.program)
    if (cover) gl.deleteProgram(cover.program)
    for (const t of Object.values(textures ?? {})) gl.deleteTexture(t)
    if (light) { gl.deleteTexture(light.made); gl.deleteFramebuffer(light.target) }
    for (const { vao, buffer, clips } of lists ?? []) {
      gl.deleteVertexArray(vao)
      gl.deleteBuffer(buffer)
      if (CLIPS && clips) gl.deleteBuffer(clips)
    }
    forget()
  }

  /** Whether a material of the game moves by itself. */
  const timed = () => programs.some(each => each.uTime)

  return { gl, begin, discard, load, draw, timed, forget, destroy }
}

/** The player's side of the renderer. It opens the block of artwork that tools/pixels/packet-art.mjs packs. `lost()`
 *  hears that the picture is gone for now and `restored()` that it can be drawn again. */
export function quadPresenter(canvas, options) { return present(canvas, options, atlasPages, backgroundPages, materials) }

// Fixed exports with only the built-in shapes and sprites can leave the entire
// material sorter out of the download. Previews may gain a material on reload.
export function pagedPresenter(canvas, options, arrange) { return present(canvas, options, atlasPages, backgroundPages, arrange) }

// A single PNG or WebP needs neither directory reader.
function single(bytes) {
  if (bytes[0] !== 137 && bytes[0] !== 82) throw Error("Expected a single picture")
  return [bytes]
}
export function singlePagePresenter(canvas, options, arrange) { return present(canvas, options, single, single, arrange) }

function present(canvas, { display, preserve, gl, lost, restored, fail, pictures, baked } = {}, sheetsOf, backgroundsOf, arrange) {
  const quads = renderer(canvas, { preserve, pictures, gl }, arrange)
  if (!quads) throw Object.assign(Error(`${display ?? "This game"} needs WebGL 2, which this browser does not offer. ` +
    "Turn on hardware acceleration in its settings, or try a current version of another browser."), { plain: true })
  let shown, ready = false, startup
  // The list on the canvas, how long it is and for which size it was drawn. While a game stands still, every list is like the one
  // before. The canvas then keeps its picture and the graphics card sleeps.
  const still = new Uint32Array(STILL)
  let length = 0, across = 0, down = 0
  function again(words) {
    if (!length || across !== canvas.width || down !== canvas.height) return false
    for (let i = 0; i < length; i++) if (words[i] !== still[i] && (i !== CLOCK || quads.timed())) return false
    return true
  }
  function remember(words) {
    const used = FIRST + (words[COUNT] + words[LIGHTS]) * WORDS + words[BOXES] * 4
    if (used > STILL) return
    still.set(words.subarray(0, used))
    length = used
    across = canvas.width
    down = canvas.height
  }
  // True for a GPU submission, false for an unchanged list. While a different
  // shader links, null leaves both the last picture and its hit targets intact.
  function draw(words, simple = false, resize) {
    if (!ready) return false
    const same = again(words)
    if (same && (!ADAPTIVE || !resize)) return false
    if (ADAPTIVE && startup?.waiting(simple)) return same ? false : null
    length = 0
    // Retire a deferred clear only on submission. An unchanged list or
    // a pending resize above still leaves the opening on the surface.
    if (ADAPTIVE && quads.held) quads.held = undefined
    if (ADAPTIVE) resize?.()
    quads.draw(words)
    remember(words)
    return true
  }
  const picture = bytes => createImageBitmap(new Blob([bytes], { type: bytes[0] === 82 ? "image/webp" : "image/png" }),
    { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" })
  // Alpha is a number like the others here, so nothing may be multiplied by it. An ImageBitmap opens beside the player and is quick
  // to hand over. In WebKit on Linux it has been multiplied, whatever its options say, and a color under a small alpha is lost.
  // There an element is read from its file again for the card, which takes longer. Its `decode` would only add to that.
  let exact // asked until a card has answered, and only for a game with such pictures
  const asked = () => exact ??= plain(quads.gl).then(answer => { if (answer === undefined) exact = undefined; return answer })
  /** Nothing when the card is gone before it could answer. */
  async function numbers(file) {
    let answer
    while ((answer = await asked()) === undefined) if (quads.gl.isContextLost()) return
    // An element says nothing about damaged pixels, so a file that an exact browser refuses never gets a second chance.
    if (answer) return createImageBitmap(file, NUMBERS)
    const image = new Image(), url = URL.createObjectURL(file)
    image.close = () => image.removeAttribute("src")
    try {
      await new Promise((done, failed) => {
        image.onload = done
        image.onerror = () => failed(Error("A picture that repeats does not open. A Content-Security-Policy needs img-src blob:"))
        image.src = url
      })
    } catch (error) { image.close(); throw error } finally { URL.revokeObjectURL(url) }
    return image
  }
  const closing = images => images?.forEach(image => image?.close())
  // The card has its own copy afterwards, or there is none. A new card needs them once more, and until then only their files stay.
  function fill(art, repeats) {
    art.back.repeats = repeats
    try { quads.load(art) } finally {
      closing(repeats)
      art.opened = art.back.repeats = undefined
    }
  }
  async function reopen(art) {
    const opened = await Promise.allSettled(art.numbers.map(numbers)), failed = opened.find(result => result.status === "rejected")
    const images = opened.flatMap(result => result.value ?? [])
    if (images.length === opened.length && art === shown && !quads.gl.isContextLost()) return images
    closing(images)
    if (failed) throw failed.reason
  }
  function close(art) {
    art?.atlas.forEach(image => image.close())
    art?.back.forEach(image => image.close())
    if (REPEATS) closing(art?.opened)
  }
  async function prepare(bytes, simple, first) {
    if (bytes.length < 44) throw Error("Invalid artwork for quads")
    const info = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 44, 44)
    if (info.getUint32(0) !== 0x52504131 || info.getUint32(8, true) !== 3) throw Error("Invalid artwork for quads")
    let at = info.getUint32(4, true)
    const parts = [12, 16, 20, 24].map(size => bytes.subarray(at, at += info.getUint32(size, true)))
    if (at > bytes.length - 44) throw Error("Truncated artwork for quads")
    const text = part => new TextDecoder().decode(part)
    const sharp = info.getUint32(28, true)
    if (sharp > 1) throw Error("Invalid atlas filter")
    const sheets = sheetsOf(parts[2])
    const repeats = REPEATS && repeatedPages(parts[3])
    if (REPEATS) parts[3] = repeats.rest
    const files = [...sheets, ...backgroundsOf(parts[3])]
    if (REPEATS) files.push(...repeats.pages.map(page => new Blob([page], { type: "image/png" })))
    const vertex = text(parts[0]), fragment = text(parts[1])
    // The packet's shader marker and the real Blood list must both agree.
    // A successful clear is the actual first frame, including letterboxing.
    if (ADAPTIVE) quads.held = undefined
    const start = ADAPTIVE && !shown && first && fragment.startsWith(VARIANTS) ? first.begin(quads, vertex, fragment, simple, fail) : undefined
    if (!shown && (!ADAPTIVE || !start)) {
      quads.begin(vertex, fragment)
      quads.gl.flush()
    }
    if (ADAPTIVE && start?.replay) remember(first.words)
    // Only one deflated atlas may occupy staging memory at a time.
    let previous = BAKED && Promise.resolve()
    const decoded = await Promise.allSettled(files.map(!ADAPTIVE && !BAKED && !REPEATS ? picture : (file, i) => {
      if (REPEATS && i >= files.length - repeats.pages.length) return numbers(file)
      const blank = ADAPTIVE && start?.blank(file, i < sheets.length, REPEATS ? files.length - sheets.length - repeats.pages.length : files.length - sheets.length)
      if (blank) return blank
      if (!BAKED || !baked || i >= sheets.length) return picture(file)
      previous = previous.then(() => baked(quads.gl, file, i, sharp, picture))
      return previous
    }))
    const failed = decoded.find(result => result.status === "rejected")
    if (failed) {
      if (ADAPTIVE) quads.held = undefined
      quads.discard()
      for (const result of decoded) result.value?.close()
      throw failed.reason
    }
    const images = decoded.map(result => result.value)
    const atlas = images.slice(0, sheets.length), back = images.slice(sheets.length)
    const next = { vertex, fragment, atlas, back, sharp }
    if (REPEATS) {
      next.opened = back.splice(back.length - repeats.pages.length)
      next.numbers = files.slice(files.length - repeats.pages.length)
    }
    return { abort() {
      if (ADAPTIVE) quads.held = undefined
      quads.discard()
      close(next)
    }, commit() {
      const old = shown
      if (!ADAPTIVE || !start?.replay) length = 0
      // The card may be back already, but it was gone when the page asked how to open these.
      const late = REPEATS && next.opened.includes(undefined)
      // Without a card everything waits for `webglcontextrestored` below.
      if (late) ready = false
      else try { if (REPEATS) fill(next, next.opened); else quads.load(next); ready = true } catch (error) {
        quads.discard()
        if (!quads.gl.isContextLost()) { close(next); throw error }
        ready = false
      }
      shown = next
      close(old)
      if (late && !quads.gl.isContextLost()) onRestore()
      if (ADAPTIVE) {
        if (!ready || !start) quads.held = undefined
        startup = ready ? start : undefined
        return startup?.commit()
      }
    } }
  }
  // The browser can take the picture away at any time, for example when a laptop changes its graphics card.
  const onLost = event => {
    event.preventDefault()
    ready = false
    length = 0
    startup = undefined
    if (ADAPTIVE) quads.held = undefined
    quads.forget()
    lost?.()
  }
  const onRestore = async () => {
    const art = shown
    if (art) try {
      if (BAKED) for (let i = 0; i < art.atlas.length; i++) {
        if (!art.atlas[i].restore) continue
        const page = await art.atlas[i].restore()
        if (art !== shown || quads.gl.isContextLost()) { page.close(); return }
        art.atlas[i] = page
      }
      if (REPEATS) {
        const repeats = await reopen(art)
        if (!repeats) return
        fill(art, repeats)
      } else quads.load(art)
      ready = true
      restored?.()
    } catch (error) { fail?.(error) }
  }
  canvas.addEventListener("webglcontextlost", onLost)
  canvas.addEventListener("webglcontextrestored", onRestore)
  /** The picture on the canvas as RGBA from the top left. Without `preserve` only right after a draw. */
  function read() {
    if (!preserve && length) {
      if (ADAPTIVE) quads.held = undefined
      if (ADAPTIVE && startup?.replay) startup.replay()
      else quads.draw(still.subarray(0, length))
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
    startup = undefined
    if (ADAPTIVE) quads.held = undefined
    close(shown)
    shown = undefined
    quads.destroy()
  }
  /** Something that no list says has changed, such as the pixels of a loaded picture. */
  const wake = () => { length = 0 }
  return { prepare, read, draw, wake, destroy }
}
