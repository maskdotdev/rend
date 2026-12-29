// Draws single frames of a game with its own presenter and artwork. No player, input loop or save runs here. A headless browser
// opens this page for ./rend replay --sheet and --frame when only a browser knows the game's shader, and tools/pixels/pictures.mjs
// does it for checks that compare the renderers.

import { packetPresenter } from "./packet-presenter.mjs"
import { quadPresenter } from "./quads.mjs"

const PART = 16 << 20 // bytes that ./rend takes in one request

/** `assets` is the packed block of the game. `picture/N` beside the page has a picture that arrives during a run. */
export async function darkroom(canvas, { width, height, quads, sprites, large, assets, first, places }) {
  canvas.width = width
  canvas.height = height
  // An isolated draw may come from anywhere in a run. Decode the named files directly,
  // independently of the streaming player's worker and uploads.
  const pages = []
  const pictures = places && { sample(gl, program) {
    for (let i = first; i < first + places; i++) gl.uniform1i(program["uPage" + i] ?? null, i + 2)
  }, attach(gl, texture) {
    for (let i = first; i < first + places; i++) {
      const unit = i + 2
      let held = 0, page
      pages.push(async list => {
        const id = list[18 + i]
        if (!id || id === held) return
        const answer = await fetch("picture/" + id)
        if (!answer.ok) throw Error(`Unknown picture ${id}. Check pictures.files.`)
        const bitmap = await createImageBitmap(await answer.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "premultiply" })
        if (page) gl.deleteTexture(page)
        page = texture(unit, bitmap, 3)
        held = id
        bitmap.close()
        renderer.wake()
      })
    }
  } }
  // The presenter draws nothing for a list like the last one, so between two pictures the canvas has to keep the first.
  let lost = false
  const renderer = quads ? quadPresenter(canvas, { pictures, preserve: true, lost() { lost = true } })
    : packetPresenter(width, height, sprites, large)
  const context = quads ? null : canvas.getContext("2d", { alpha: false, willReadFrequently: true })
  ;(await renderer.prepare(assets)).commit()
  async function draw(list) {
    if (pages.length) await Promise.all(pages.map(load => load(list)))
    renderer.draw(list, context)
  }
  const resize = (width, height) => {
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
  }
  const gl = quads && canvas.getContext("webgl2")
  // A card that is gone draws nothing, which must never pass for a picture.
  function check() {
    if (lost || gl.isContextLost()) throw Error("The browser took the graphics card away")
    if (gl.drawingBufferWidth !== canvas.width || gl.drawingBufferHeight !== canvas.height) throw Error(`WebGL has no room for ${canvas.width} x ${canvas.height} pixels`)
    const error = gl.getError()
    if (error) throw Error(`WebGL could not draw or read the picture (error ${error})`)
  }
  // Pictures may be asked for before the last one is there. They still share one canvas.
  let turn = Promise.resolve()
  const inTurn = work => (...args) => {
    const next = turn.then(() => work(...args))
    turn = next.catch(() => {})
    return next
  }
  let piece = "" // of the stage, when the canvas holds nothing else
  // The light is a small picture of its own, which a piece of the stage needs whole.
  if (gl) {
    const bind = gl.bindFramebuffer
    gl.bindFramebuffer = (target, frame) => {
      bind.call(gl, target, frame)
      if (piece) gl[frame ? "disable" : "enable"](gl.SCISSOR_TEST)
    }
  }
  let found, turned
  const info = gl && gl.getExtension("WEBGL_debug_renderer_info")
  return { gl, draw, check, gpu: gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : "",
    /** The whole stage in RGBA. */
    present: inTurn(async list => {
      if (piece) {
        piece = ""
        gl.disable(gl.SCISSOR_TEST)
        renderer.wake()
      }
      resize(width, height)
      await draw(list)
      if (!gl) return new Uint8Array(context.getImageData(0, 0, width, height).data.buffer)
      const pixels = renderer.read()
      check()
      return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)
    }),
    /** A piece of the stage of a game with quads, on a canvas that is `zoom` times as large. The card fills no pixel outside of it. */
    enlarge: inTurn(async (list, { x, y, w, h, zoom }) => {
      const across = list[36], down = list[37], wide = w * zoom, high = h * zoom, row = wide * 4
      const place = [x * zoom, (down - y - h) * zoom, wide, high]
      if (piece !== String(place)) {
        piece = String(place)
        gl.enable(gl.SCISSOR_TEST)
        gl.scissor(...place)
        renderer.wake()
        found = new Uint8Array(row * high)
        turned = new Uint8Array(row * high)
      }
      resize(across * zoom, down * zoom)
      await draw(list)
      gl.readPixels(...place, gl.RGBA, gl.UNSIGNED_BYTE, found)
      for (let line = 0; line < high; line++) turned.set(found.subarray(line * row, (line + 1) * row), (high - 1 - line) * row)
      check()
      return turned
    }) }
}

/** Draws what ./rend asks for until it hangs up. Every request has the last picture in RGBA, and its answer the next list behind
 *  the piece of the stage as x, y, width, height and zoom, or zeros for all of it. */
export async function develop(canvas, options) {
  const send = async (path, body) => {
    const answer = await fetch(path, { method: "POST", body })
    if (!answer.ok) throw Error(await answer.text())
    return answer
  }
  try {
    const assets = new Uint8Array(await (await fetch("art")).arrayBuffer())
    const room = await darkroom(canvas, { ...options, assets })
    let body = room.gpu
    for (;;) {
      const words = new Uint32Array(await (await send("next", body)).arrayBuffer())
      const [x, y, w, h, zoom] = words, list = words.subarray(5)
      body = zoom ? await room.enlarge(list, { x, y, w, h, zoom }) : await room.present(list)
      for (; body.length > PART; body = body.subarray(PART)) await send("part", body.subarray(0, PART))
    }
  } catch (error) { await send("wrong", String(error?.message ?? error)) }
}
