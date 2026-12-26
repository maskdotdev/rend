// The same input as tools/shade/painter.mjs, drawn by WebGL 2 in Chromium. The state is that of platform/web/renderer.mjs,
// written again here so that the two can be told apart. Needs Playwright in .rend/qa.
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url)), { resolve } = createRequire(import.meta.url)

/** Gives `use` a function like painter() and the name of the GPU. */
export async function withChromium(use) {
  const { default: { chromium } } = await import(resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const gpu = await page.evaluate(() => {
      const gl = window.gl = document.createElement("canvas").getContext("webgl2", { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true })
      gl.disable(gl.DITHER)
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.clearColor(0, 0, 0, 1)
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
      for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribIPointer(i, 4, gl.UNSIGNED_INT, 48, 16 * i); gl.vertexAttribDivisor(i, 1) }
      return gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL)
    })
    const code = data => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64")
    async function painter({ width, height, vertex, fragment, lake, atlas, smooth = false, material = [0, 1, 1, 0] }) {
      const join = parts => parts.map(({ text }) => text).join("\n")
      const send = ({ width, height, data }) => ({ width, height, data: code(data) })
      const setup = { width, height, vertex: join(vertex), fragment: join(fragment), pictures: [send(lake), send(atlas)], smooth, material }
      return async frame => {
        const text = await page.evaluate(({ width, height, vertex, fragment, pictures, smooth, material, frame }) => {
          const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))
          gl.canvas.width = width
          gl.canvas.height = height
          gl.viewport(0, 0, width, height)
          const program = gl.createProgram()
          // #define lines must follow the version, and the header is the one renderer.mjs adds.
          for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
            const shader = gl.createShader(kind)
            gl.shaderSource(shader, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + source)
            gl.compileShader(shader)
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error("Chromium refused it: " + gl.getShaderInfoLog(shader))
            gl.attachShader(program, shader)
          }
          ;["aRect", "aSource", "aStyle"].forEach((name, i) => gl.bindAttribLocation(program, i, name))
          gl.linkProgram(program)
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error("Chromium refused it: " + gl.getProgramInfoLog(program))
          gl.useProgram(program)
          const words = new Uint32Array(bytes(frame).buffer), at = name => gl.getUniformLocation(program, name)
          const textures = pictures.map(({ width, height, data }, i) => {
            const texture = gl.createTexture(), filter = smooth && !i ? gl.LINEAR : gl.NEAREST
            gl.activeTexture(gl.TEXTURE0 + i)
            gl.bindTexture(gl.TEXTURE_2D, texture)
            for (const [name, value] of [["MIN_FILTER", filter], ["MAG_FILTER", filter], ["WRAP_S", gl.CLAMP_TO_EDGE], ["WRAP_T", gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, gl["TEXTURE_" + name], value)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes(data))
            return texture
          })
          gl.uniform1i(at("uLake"), 0)
          gl.uniform1i(at("uAtlas"), 1)
          gl.uniform4fv(at("uMaterial"), material)
          gl.uniform1f(at("uTime"), words[1] / 60)
          gl.uniform2f(at("uStage"), words[36], words[37])
          gl.clear(gl.COLOR_BUFFER_BIT)
          gl.bufferData(gl.ARRAY_BUFFER, words.subarray(40), gl.STREAM_DRAW)
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, words[32])
          const out = new Uint8Array(width * height * 4)
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out)
          const wrong = gl.getError()
          if (wrong) throw Error("WebGL error " + wrong)
          for (const texture of textures) gl.deleteTexture(texture)
          gl.deleteProgram(program)
          let result = ""
          for (let i = 0; i < out.length; i += 32768) result += String.fromCharCode(...out.subarray(i, i + 32768))
          return btoa(result)
        }, { ...setup, frame: code(frame) })
        // GL counts rows from the bottom.
        const upside = Buffer.from(text, "base64"), pixels = Buffer.alloc(upside.length), row = 4 * width
        for (let y = 0; y < height; y++) upside.copy(pixels, y * row, (height - 1 - y) * row, (height - y) * row)
        return pixels
      }
    }
    return await use(painter, gpu)
  } finally { await browser.close() }
}

/**
 * The largest and the average difference of a color channel, and the share of pixels off by more than one level. With a
 * `width`, `moved` is the share of pixels that instead have the color of their neighbor in `a`. That happens where the edge
 * between two texels falls on the middle of a pixel. GL leaves the side to the driver, and drivers disagree.
 */
export function differ(a, b, width = 0) {
  const by = (i, k) => Math.max(Math.abs(a[k] - b[i]), Math.abs(a[k + 1] - b[i + 1]), Math.abs(a[k + 2] - b[i + 2]))
  let most = 0, sum = 0, off = 0, moved = 0
  for (let i = 0; i < a.length; i += 4) {
    const worst = by(i, i)
    if (worst > 1 && width && [i - 4, i + 4, i - 4 * width, i + 4 * width].some(k => k >= 0 && k < a.length && by(i, k) <= SHADE)) { moved++; continue }
    for (let c = 0; c < 3; c++) sum += Math.abs(a[i + c] - b[i + c])
    most = Math.max(most, worst)
    if (worst > 1) off++
  }
  const pixels = a.length / 4
  return { most, mean: sum / (pixels * 3), off: off / pixels, moved: moved / pixels }
}
const SHADE = 6 // levels, since what lies under a sprite changes a little from pixel to pixel
