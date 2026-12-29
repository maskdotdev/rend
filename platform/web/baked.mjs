// Optional permanent GPU pages. Their deflated bytes live outside game
// memory. Never retain an expanded bitmap or a second copy of the blocks.
export function bakedAtlas(inflate) {
  return async function prepare(gl, bytes, index, sharp, open) {
    const tag = document.getElementById("atlas" + index)
    if (!tag || !gl.getExtension("WEBGL_compressed_texture_s3tc")) return open(bytes)
    const levels = sharp ? 1 : 4
    async function upload() {
      if (!gl.getExtension("WEBGL_compressed_texture_s3tc")) throw Error("The restored context cannot read BC3")
      const zipped = Uint8Array.fromBase64 ? Uint8Array.fromBase64(tag.textContent) :
        Uint8Array.from(atob(tag.textContent), c => c.charCodeAt(0))
      const size = Number(tag.dataset.bytes)
      if (!Number.isInteger(size) || size < 28 || size > 4096*4096*85/64+28) throw Error("Invalid GPU atlas length")
      const raw = await inflate(zipped, new Uint8Array(size))
      const head = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      const width = head.getUint32(4,true), height = head.getUint32(8,true)
      if (head.getUint32(0) !== 0x52475431 || head.getUint32(12,true) !== 1 || head.getUint32(16,true) !== levels ||
          !width || !height || width%32 || height%32 || Math.max(width,height)>4096 ||
          size !== 28 + width*height*(sharp ? 1 : 85/64)) throw Error("Invalid GPU atlas")
      const previous = gl.getParameter(gl.TEXTURE_BINDING_2D)
      const gpu = gl.createTexture()
      try {
        gl.bindTexture(gl.TEXTURE_2D, gpu)
        gl.texStorage2D(gl.TEXTURE_2D, levels, 0x83f3, width, height)
        let at = 24
        for (let i=0; i<levels; i++) {
          const w = width>>i, h = height>>i
          const step = (65536 / w) & ~3
          for (let y = 0; y < h; y += step) {
            const n = Math.min(step, h - y)
            gl.compressedTexSubImage2D(gl.TEXTURE_2D, i, 0, y, w, n, 0x83f3, raw, at, w*n)
            at += w*n
          }
        }
        if (!gpu || gl.getError() !== gl.NO_ERROR) throw Error("The browser refused a GPU atlas")
        return { width, height, gpu, restore:upload, close:()=>gl.deleteTexture(gpu) }
      } catch (error) {
        gl.deleteTexture(gpu)
        throw error
      } finally { gl.bindTexture(gl.TEXTURE_2D,previous) }
    }
    try { return await upload() } catch { return open(bytes) }
  }
}
