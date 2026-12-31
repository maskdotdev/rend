// Decode one file at a time, then transfer its levels without copying their bytes.
// Each worker gets exactly one decoder. The host transfers fetched bytes
// or supplies the offline base64 once, keyed by the original file number.
function decodePictures(options, start, baked) {
  const files = []
  function base64(encoded) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded)
    const text = atob(encoded), raw = new Uint8Array(text.length)
    for (let i = 0; i < raw.length; i++) raw[i] = text.charCodeAt(i)
    return raw
  }
  const decode = start(options, baked, base64)
  self.onmessage = async ({ data }) => {
    const { place, ticket, file, bitmap } = data
    if (place === undefined) { files[file] = data.bytes; return }
    try {
      if (!bitmap && !data.bytes) {
        data.bytes = base64(files[file]).buffer
      }
      await decode(data)
    } catch (error) {
      bitmap?.close()
      self.postMessage({ place, ticket, error: String(error) })
    }
  }
}

// Blood has already extracted alpha. Feed the browser inflater in small
// pieces to bound queued output. Do not publish until the checksum passes.
function masks() {
  return async ({ place, ticket, bytes }) => {
    let offset = 0
    const reader = new ReadableStream({
      pull(controller) {
        if (offset === bytes.byteLength) return controller.close()
        const n = Math.min(4096, bytes.byteLength - offset)
        controller.enqueue(new Uint8Array(bytes, offset, n))
        offset += n
      },
    }).pipeThrough(new DecompressionStream("deflate")).getReader()
    const header = new Uint8Array(8)
    let used = 0, width, height, mask
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        let from = 0
        if (!mask) {
          from = Math.min(value.length, header.length - used)
          header.set(value.subarray(0, from), used)
          used += from
          if (used < header.length) continue
          const head = new DataView(header.buffer)
          width = head.getUint16(4, true)
          height = head.getUint16(6, true)
          if (head.getUint32(0) !== 0x52384431 || !width || !height || width % 8 || height % 8 ||
              Math.max(width, height) > 4096) throw Error("Invalid font page")
          mask = new Uint8Array(width * height)
          used = 0
        }
        mask.set(value.subarray(from), used)
        used += value.length - from
      }
      if (!mask || used !== mask.length) throw Error("Incomplete font page")
    } catch (error) {
      await reader.cancel().catch(() => {})
      throw error
    }
    // Undo the row differences directly in the transferable R8 bytes.
    // Width is a multiple of eight. Sum four low seven-bit lanes
    // without carries between bytes, then restore their high bits.
    const words = new Uint32Array(mask.buffer), row = width >>> 2
    for (let i = row; i < words.length; i++) {
      const a = words[i], b = words[i - row]
      words[i] = ((a & 0x7f7f7f7f) + (b & 0x7f7f7f7f)) ^ ((a ^ b) & 0x80808080)
    }
    self.postMessage({ place, ticket, width, height, levels: [mask] }, [mask.buffer])
  }
}

function colors(options, baked, base64) {
  let onPage = false, boot, mip, at, capacity = 0
  async function compile() {
    const code = base64(options.strips)
    const stream = new Response(code).body.pipeThrough(new DecompressionStream("deflate"))
    return WebAssembly.compile(await new Response(stream).arrayBuffer())
  }
  // Overlap worker startup with play for opted-in games. Leave linear
  // memory and scratch unallocated until a real request or prediction.
  const prepared = options.early && compile()
  if (prepared) prepared.catch(() => {})
  async function start() {
    const module = await WebAssembly.instantiate(await (prepared || compile()))
    const api = module.exports
    // A prediction can arrive while the decoder is awaiting a bitmap copy.
    // Reserve its scratch before handing any views of memory to the browser.
    if (options.early) mip = api.blood_alloc(70000 + 262144,16)
    return api
  }
  return async ({ place, ticket, bytes, bitmap, format, base = 0, refine }) => {
    const kernel = await (boot ??= start())
    if (place === -1) return baked(kernel,mip,place,ticket,bytes,format)
    if (baked && bytes && new DataView(bytes).getUint32(0,true) === 0x32495052) {
      const needed = 70000 + 262144
      if (capacity < needed) {
        if (capacity) kernel.blood_free(at,capacity)
        at = kernel.blood_alloc(needed,16)
        capacity = needed
      }
      return baked(kernel,at,place,ticket,bytes,format,base)
    }
    if (bitmap) onPage = true
    else {
      const type = new Uint8Array(bytes)[0] === 82 ? "image/webp" : "image/png"
      const blob = new Blob([bytes], { type })
      // Some WebKit workers cannot open a blob from a local page. Remember a successful
      // fallback, so a damaged file alone never moves later work onto the player thread.
      if (!onPage) {
        try { bitmap = await createImageBitmap(blob, options) } catch {}
      }
      if (!bitmap) { self.postMessage({ place, ticket, blob, format }); return }
    }
    const { width, height } = bitmap
    let canvas, channel, frame
    try {
      if (!width || !height || width % 8 || height % 8 || Math.max(width, height) > 4096) {
        throw Error("Make both sides of the picture multiples of 8 up to 4096.")
      }
      // Up to 1 MiB of base pixels. Eight rows align every mip level.
      // Align every mip to 4x4, including level 3. Smaller or odd pages
      // retain the original upload path without padding their coordinates.
      if (width % 32 || height % 32) format = 0
      const align = format ? 32 : 8
      const step = Math.min(height, Math.floor(262144 / width / align) * align)
      const needed = step * width / 64 * 85 * 4
      if (needed > capacity) {
        if (capacity) kernel.blood_free(at, capacity)
        at = kernel.blood_alloc(needed, 16)
        capacity = needed
      }
      // A native copy writes into Blood memory, avoiding one ImageData
      // allocation per strip. Keep small pictures on the cheaper canvas path.
      let blue = 0, alpha = 0, context
      if (step < height && typeof VideoFrame !== "undefined") {
        try {
          frame = new VideoFrame(bitmap, { timestamp: 0 })
          if (frame.format === "BGRA") blue = 1
          else if (frame.format !== "RGBA") { frame.close(); frame = null }
        } catch {}
      }
      function read(x, y, w, h) {
        if (!canvas || canvas.width < w || canvas.height < h) {
          canvas = new OffscreenCanvas(w, h)
          context = canvas.getContext("2d", { willReadFrequently: true })
          context.globalCompositeOperation = "copy"
        }
        context.drawImage(bitmap, x, y, w, h, 0, 0, w, h)
        return context.getImageData(0, 0, w, h).data
      }
      // Two strips can fill the opening frame's MiB even across strip boundaries.
      // Stop drawing when the card is behind, including while the tab is hidden.
      let free = 2, wake, stopped = false
      const recycled = []
      if (step < height) {
        channel = new MessageChannel()
        channel.port1.onmessage = ({ data }) => {
          if (!data) stopped = true
          else recycled.push(data)
          free++
          wake?.()
          wake = null
        }
      }
      for (let y = 0; y < height; y += step) {
        if (!free) await new Promise(resolve => { wake = resolve })
        if (stopped) { self.postMessage({ place, ticket, cancelled: true }); return }
        free--
        const rows = Math.min(step, height - y), n = width * rows
        const size = n / 64 * 85
        const view = new Uint8Array(kernel.memory.buffer, at, size * 4)
        if (frame) {
          try {
            await frame.copyTo(view, { rect: { x: 0, y, width, height: rows }, layout: [{ offset: 0, stride: width * 4 }] })
            // The format names only the channel order. Check the first
            // informative pixel against the bitmap, once per image.
            if (!alpha) {
              const i = kernel.probe(at, n) - 1
              if (i >= 0) {
                const pixel = read(i % width, y + Math.floor(i / width), 1, 1)
                alpha = kernel.alpha(new Uint32Array(view.buffer, at, n)[i], blue, new Uint32Array(pixel.buffer)[0])
                if (!alpha) { frame.close(); frame = null }
              }
            }
          } catch { frame.close(); frame = null }
        }
        if (!frame) view.set(read(0, y, width, rows))
        const flags = frame ? blue | (alpha & 2) : 0
        if (!kernel.convert(at, size, width, rows, flags)) throw Error("Invalid picture strip")
        const stride = n * (format ? 1 : 4)
        const end = refine ? 3 : 4
        const skip = base === 2 ? stride*5/4 : base ? stride : 0
        const length = stride*(refine ? 84 : 85)/64 - skip
        if (format) {
          const written = refine ? kernel.rend_detail(at,size,width,rows,0,format,base) :
            kernel.blocks(at,size,width,rows,0,format)
          if (written !== length) throw Error("Invalid GPU blocks")
        }
        const buffer = recycled.pop() ?? new ArrayBuffer(length)
        const from = format ? 0 : skip
        new Uint8Array(buffer,0,length).set(view.subarray(from,from+length))
        const levels = []
        for (let level=base, offset=0; level<end; level++) {
          const bytes = stride >> (2*level)
          levels[level] = new Uint8Array(buffer,offset,bytes)
          offset += bytes
        }
        const port = y === 0 ? channel?.port2 : undefined
        self.postMessage({ place, ticket, width, height, y, rows, levels, port, format, more: y + rows < height },
          port ? [buffer, port] : [buffer])
      }
    } finally {
      frame?.close()
      bitmap.close()
      if (canvas) canvas.width = 0
      channel?.port1.close()
    }
  }
}

// RPI2 carries either all four levels or the three finer levels. A message holds one
// bounded record. Credits return with the transferred storage.
async function bakedBands(kernel, at, place, ticket, bytes, format, base = 0) {
  const view = new DataView(bytes)
  const u32 = offset => view.getUint32(offset, true)
  const width = u32(4), height = u32(8)
  const early = place === -1, reverse = u32(12) === 33
  if (early ? u32(0) !== 0x31504d52 || u32(12) !== 1 || u32(16) !== bytes.byteLength-24 :
      !(reverse || u32(12) === 17)) throw Error("Invalid GPU header")
  if (!width || !height || width%32 || height%32 || Math.max(width,height)>4096) {
    throw Error("Invalid baked picture")
  }
  // A portable web download contains BC3. Blood expands a single record
  // on other devices or after a driver refuses the compressed upload.
  const packed = format === 1, channel = !early && new MessageChannel(), spare = []
  const preview = early && new Uint8Array(width*height/64*(packed ? 1 : 4))
  let free = packed ? 16 : 2, wake, stopped = false, offset = early ? 24 : 16
  if (channel) channel.port1.onmessage = ({data}) => {
    if (!data) stopped = true
    else spare.push(data)
    free++
    wake?.()
    wake = null
  }
  try {
    for (const level of early ? [3] : reverse ? [2,1,0].slice(0,3-base) : [0,1,2,3]) {
      const w = width >> level, h = height >> level, step = (65536/w) & ~3
      for (let y = 0; y < h; y += step) {
        if (!early && !free) await new Promise(resolve => { wake = resolve })
        if (stopped) { self.postMessage({ place, ticket, cancelled: true }); return }
        if (!early) free--
        const rows = Math.min(step,h-y), n = u32(offset), crc = u32(offset+4)
        if (!n || n > 70000 || offset+8+n > bytes.byteLength) throw Error("Truncated GPU record")
        new Uint8Array(kernel.memory.buffer,at,n).set(new Uint8Array(bytes,offset+8,n))
        if (!kernel.unbake(at,n,at+70000,65536,w,rows,+!packed,crc)) throw Error("Damaged GPU record")
        const port = offset === 16 ? channel.port2 : undefined
        offset += 8+n
        const more = level !== (reverse ? base : 3) || y+rows !== h
        if (!more && !base && offset !== bytes.byteLength) throw Error("Trailing bytes in GPU picture")
        if (early) {
          const stride = w*(packed ? 1 : 4)
          preview.set(new Uint8Array(kernel.memory.buffer,at+70000,stride*rows),y*stride)
          if (!more) self.postMessage({ place,ticket,width,height,format:+packed,preview },[preview.buffer])
          continue
        }
        const buffer = spare.pop() ?? new ArrayBuffer(packed ? 65536 : 262144)
        const levels = []
        levels[level] = new Uint8Array(buffer,0,w*rows*(packed ? 1 : 4))
        levels[level].set(new Uint8Array(kernel.memory.buffer,at+70000,levels[level].length))
        self.postMessage({ place, ticket, width, height, y:y<<level, rows:rows<<level, levels, port,
          format:+packed, more, level, reverse, baked:true }, port ? [buffer,port] : [buffer])
      }
    }
  } finally { if (channel) channel.port1.close() }
}

// An adaptive page plays while the browser still reads the pictures below
// its player. Hand each one to the worker once, as soon as all of it is here.
// The parser adds whatever follows an element only after closing it.
function inlineArrivals({ areas, previews }, worker, signal) {
  const waiting = new Map()
  previews.forEach((id, i) => { if (id) waiting.set(-i-1, { id }) })
  areas.forEach((_, i) => waiting.set(i+1, { id:"picture" + (i+1) }))
  const observer = new MutationObserver(take)
  function take() {
    const parsed = document.readyState !== "loading"
    for (const [file, entry] of waiting) {
      const tag = document.getElementById(entry.id)
      if (!parsed && !tag?.nextSibling) continue
      waiting.delete(file)
      if (tag) {
        worker.postMessage({ file, bytes:tag.textContent })
        tag.remove()
      }
      entry.arrived?.()
    }
    if (!waiting.size) observer.disconnect()
  }
  if (document.readyState === "loading") {
    observer.observe(document.body, { childList:true })
    document.addEventListener("DOMContentLoaded", take, { once:true, signal })
    signal.addEventListener("abort", () => observer.disconnect(), { once:true })
  }
  take()
  // Nothing to wait for once a file is with the worker. A damaged page ends
  // every wait when it has been read, and the worker reports what is missing.
  return file => {
    const entry = waiting.get(file)
    return entry && (entry.wait ??= new Promise(resolve => { entry.arrived = resolve }))
  }
}

// Only one undemanded prefix. It never owns a texture, slot or arrival.
// Tickets for these messages are independent of the game's place tickets.
function predictions({ paths, previews, forecast }, worker, late) {
  let warm, serial = 0, started = false
  const pending = new Map()
  if (!paths && !late) previews.forEach((id, i) => {
    if (!id) return
    const tag = document.getElementById(id)
    worker.postMessage({ file: -i-1, bytes: tag.textContent })
    tag.remove()
  })

  function load(file, format, guess, reload) {
    const controller = new AbortController(), ticket = ++serial
    const { signal } = controller
    let timer
    const result = (async () => {
      try {
        let bytes
        // The rest of the page has as long as its download takes.
        const wait = late?.(-file)
        if (wait) await wait
        timer = setTimeout(() => controller.abort(), 30000)
        if (paths) {
          const response = await fetch(previews[file-1], { signal, priority: guess ? "low" : "auto", cache: reload ? "reload" : "default" })
          if (!response.ok) throw Error("Cannot fetch mip " + file)
          // Four 64 KiB block records at most, including deflate overhead.
          const limit = 24 + 4 * (70000 + 8)
          if (Number(response.headers.get("content-length")) > limit) {
            controller.abort()
            throw Error("Oversized mip")
          }
          bytes = await response.arrayBuffer()
          if (bytes.byteLength > limit) throw Error("Oversized mip")
        }
        if (signal.aborted) return
        return await new Promise(resolve => {
          pending.set(ticket, resolve)
          signal.addEventListener("abort", () => resolve(), { once:true })
          worker.postMessage({ place:-1, ticket, file:-file, bytes, format }, bytes ? [bytes] : [])
        })
      } catch (error) { return {error:String(error)} }
      finally { clearTimeout(timer); pending.delete(ticket) }
    })()
    return { controller, result, file, format }
  }
  return {
    late,
    receive(data) { pending.get(data.ticket)?.(data) },
    demand(file, format, retries) {
      if (warm?.file === file && warm.format === format && !retries) {
        const hit = warm
        warm = null
        return hit
      }
      return load(file, format, false, retries)
    },
    follow(from, slots, format, guess) {
      if (guess === undefined && (!forecast || (started && !from))) return
      started = true
      const file = guess ?? forecast[from || 0]
      const eligible = previews[file-1] && !slots.some(slot => slot.file === file)
      if (eligible && warm?.file === file && warm.format === format) return
      warm?.controller.abort()
      warm = null
      if (!eligible) return
      const task = warm = load(file, format, true, false)
      task.result.then(data => { if (!data?.preview && warm === task) warm = null })
    },
    clear() { warm?.controller.abort(); warm = null; started = false },
  }
}

// Only adaptive exports include the viewport and residency controller.
function residency(game, at, { areas, residencyMiB, forecast }, slots, listen, apply) {
  // Private presentation history. Rebind after memory growth. No reference
  // to a world, session, tape or worker buffer crosses this boundary.
  new Uint32Array(game.memory.buffer, at, 160).fill(0)
  let timer, wake, late = false, pressure = false, ready = false, hint = forecast?.[0] || 0
  // Complete textures which no place shows. Blood decides after every
  // change which of them fit, and only for as long as they do.
  let spares = []
  // A quiet call has no news about demand. It leaves a prediction alone.
  function submit(from, quiet) {
    if (from) hint = forecast?.[from] || 0
    const pixels = Math.min(33554432, innerWidth * innerHeight * devicePixelRatio ** 2)
    const plan = new Uint32Array(game.memory.buffer, at, 160)
    plan.set([slots.length,residencyMiB,pixels,+pressure,+(apply.format() === 1),hint])
    for (const { place, file } of slots) {
      plan[8+4*place] = file
      plan[9+4*place] = areas[file-1] || 0
    }
    for (const { page } of spares.splice(5)) apply.release(page)
    plan[128] = performance.now()
    plan[134] = spares.length
    spares.forEach(({ file, base }, i) => plan.set([file,areas[file-1],base], 140+4*i))
    const guess = game.rend_residency(at, 160)
    hint = 0
    late = false
    clearTimeout(wake)
    if (plan[129]) wake = setTimeout(quietly, plan[129])
    spares = spares.filter((spare, i) => {
      const answer = plan[143+4*i]
      if (!answer) apply.release(spare.page)
      else if (answer > 1) apply.adopt(slots[answer-2], spare)
      return answer === 1
    })
    // Release detail before promoting other slots.
    for (const reduce of [true,false]) for (const slot of slots) {
      const base = plan[10+4*slot.place]
      if (slot.file && slot.base !== base && (base > slot.base) === reduce) {
        // Overlap is only paid for what the plan knows about.
        slot.keep = !!(plan[136] >> slot.place & 1) && slot.publishedBase >= slot.base
        slot.base = base
        apply.request(slot)
      }
    }
    if (!quiet) apply.predict(guess)
  }
  // A hidden page starts no transfer. It catches up when it is seen again.
  function quietly() {
    if (!ready) return
    if (document.hidden) late = true
    else submit(0, true)
  }
  listen(document, "visibilitychange", () => { if (late && !document.hidden) quietly() })
  listen(window, "resize", () => {
    clearTimeout(timer)
    timer = setTimeout(quietly, 100)
  })
  // Hidden tabs can stop receiving frames. Never start replacement I/O
  // just because a tab is suspended. A driver refusal can lower the budget.
  function reduce() {
    if (pressure || !ready) return false
    pressure = true
    submit()
    return true
  }
  listen(window, "memorypressure", reduce)
  listen(window, "pageshow", () => {
    if (pressure && ready) { pressure = false; submit() }
  })
  const programs = []
  return {
    reduce,
    sample(program, old) {
      if (old) programs.splice(programs.indexOf(old), 1)
      programs.push(program)
    },
    publish(gl, name, base) {
      for (const each of programs) if (each[name]) {
        gl.useProgram(each.program)
        gl.uniform2f(each[name], (1 << base)-1, base)
      }
    },
    lost() { ready = false; programs.length = spares.length = 0 },
    spare(slot) { spares.unshift({ file:slot.file, base:slot.publishedBase, page:slot.page }) },
    // The other format may cost four times as much.
    clear() { for (const { page } of spares.splice(0)) apply.release(page) },
    follow(changed, from) {
      if (!ready || changed) submit(from)
      ready = true
    },
  }
}

// Leave the worker's single decode slot occupied while the preview draws.
// A cancellation retires that slot without opening the obsolete bitmap.
export async function yieldDetail(decide, slot, ticket, wanted) {
  let frames = 0, wait
  while ((wait = decide(wanted[slot.place] >>> 31, frames++))) {
    await new Promise(requestAnimationFrame)
    if (slot.ticket !== ticket) return false
    if (wait === 1) break
  }
  return true
}

// The packer bundles this entry separately. The browser can compile the
// Blood decoder while parsing the rest of the page and opening WebGL.
export function adaptiveDecoder(strips) {
  decodePictures({ early:true, strips, premultiplyAlpha:"premultiply", colorSpaceConversion:"none" }, colors, bakedBands)
  self.postMessage(0) // The bootstrap can release the script even if the first page never needs a picture.
}

function blockFormat(gl) {
  return gl.getExtension("WEBGL_compressed_texture_s3tc") ? 1 :
    gl.getExtension("WEBGL_compressed_texture_astc") ? 3 :
    gl.getExtension("WEBGL_compressed_texture_etc") ? 2 : 0
}

// Start only the authored prefix, while the game module is still opening.
// The first Blood plan adopts or cancels it. Like later predictions it
// cannot create a texture or send an arrival before a real demand.
export function primePictures(config, worker, gl, signal) {
  const late = config.paths ? undefined : inlineArrivals(config, worker, signal)
  const mips = predictions(config, worker, late)
  if (config.forecast?.[0] && gl && !document.hidden && !gl.isContextLost()) {
    worker.onmessage = ({ data }) => mips.receive(data)
    signal.addEventListener("abort", mips.clear, { once:true })
    mips.follow(0, [], config.blocks ? blockFormat(gl) : 0)
  }
  return mips
}

export function createAdaptive(project, listen, redraw, { game, at, worker, mips }) {
  return pictures(project, listen, redraw, worker, mips, residency.bind(null,game,at),
    game.rend_upload, yieldDetail.bind(null,game.rend_detail_wait))
}

export function createProgressive(project, listen, redraw) {
  const worker = launch(project, colors, bakedBands, true)
  return pictures(project, listen, redraw, worker, predictions(project.pictures, worker))
}

export function createBaked(project, listen, redraw) {
  return pictures(project, listen, redraw, launch(project, colors, bakedBands))
}

export function createPictures(project, listen, redraw) {
  return pictures(project, listen, redraw, launch(project, colors))
}

export function createMasks(project, listen, redraw) {
  return pictures(project, listen, redraw, launch(project, masks))
}

function launch(project, decoder, baked, early = false) {
  const options = { early, strips: project.pictures.strips, premultiplyAlpha: "premultiply", colorSpaceConversion: "none" }
  const script = "(" + decodePictures.toString() + ")(" + JSON.stringify(options) + "," + decoder.toString() + (baked ? "," + baked.toString() : "") + ")"
  const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }))
  const worker = new Worker(url)
  // WebKit can still be reading the script when the constructor returns.
  worker.addEventListener("message", () => URL.revokeObjectURL(url), { once: true })
  return worker
}

function pictures(project, listen, redraw, worker, mips, adaptive, schedule, detailWait) {
  // The presenter keeps the feedback words. The Blood call has scalar
  // arguments only and never sees the game, the tape or a decoder buffer.
  const grants = schedule && [schedule(0,0,0,0,0), schedule(0,0,0,0,1)]
  let previousUpload = 0, nextUpload = 0
  const { places, first, kind, fonts } = project.pictures
  const slots = Array.from({ length: places }, (_, place) => ({
    place, unit: first + place + 2, file: 0, ticket: 0, failures: 0,
  }))
  const warned = new Set()
  const batch = new Uint32Array(2 + 2 * places)
  batch[0] = kind
  let idleUpload, confirming
  let firstBatch = true, opened = false // the first arrival and the full set can differ
  function complete() {
    return slots.every(slot => slot.page || !slot.file) && slots.some(slot => slot.page)
  }
  let format = 0, paths = project.pictures.paths, wanted, gl, texture, blank, largest, decoding = false
  if (!paths && !mips?.late) {
    // Move the packed text once at startup. Copying several MB to the worker at a room change
    // would block the main thread. Only the worker unpacks it, on demand.
    for (let file = 1, tag; (tag = document.getElementById("picture" + file)); file++) {
      worker.postMessage({ file, bytes: tag.textContent })
      tag.remove()
    }
  }
  const policy = adaptive?.(project.pictures, slots, listen, {
    format: () => format, predict: guess => mips.follow(0,slots,format,guess),
    release: page => gl.deleteTexture(page),
    request(slot) {
      // The texture on screen may be the one the new plan wants.
      if (slot.done && slot.publishedBase === slot.base) cancel(slot)
      else request(slot)
    },
    adopt(slot, { page, base }) {
      slot.base = base
      slot.done = true
      publish(slot, { page, base })
      bind(slot, page)
      redraw()
    },
  })
  worker.onmessage = async ({ data }) => {
    const { place, ticket, blob } = data, slot = slots[place]
    if (place === -1) return mips.receive(data)
    if (blob && slot.ticket === ticket) {
      try {
        // A page-side bitmap decode can monopolize the next refresh.
        // Only yield for detail with a preview. The normal game loop
        // alone advances the clock and records picture arrivals.
        if (detailWait && slot.upload?.early && !await detailWait(slot, ticket, wanted)) {
          decoding = false
          decode()
          return
        }
        const bitmap = await createImageBitmap(blob, { premultiplyAlpha:"premultiply", colorSpaceConversion:"none" })
        if (slot.ticket === ticket) {
          worker.postMessage({ place, ticket, bitmap, format: data.format, base:slot.base, refine:!!policy && !!slot.upload?.early }, [bitmap])
          return
        }
        bitmap.close()
      } catch (error) { data.error = String(error) }
    }
    decoding = !!data.more
    if (slot.ticket !== ticket) {
      data.port?.postMessage(false)
    } else if (data.error || Math.max(data.width, data.height) > largest ||
      (!data.cancelled && (Boolean(data.reverse) !== Boolean(data.baked && slot.upload?.early) ||
        (slot.upload?.early && (slot.upload.width !== data.width || slot.upload.height !== data.height ||
          slot.upload.format !== data.format))))) {
      data.port?.postMessage(false)
      const resume = data.error && refinement(slot)
      cancel(slot)
      failed(slot, data.error || "Invalid picture dimensions or mip format.", resume)
    } else if (!data.cancelled) {
      slot.upload ||= { queue: [] }
      if (data.port) slot.upload.port = data.port
      slot.upload.detail = true
      if (!policy && slot.upload.early && !data.baked) data.levels.length = 3
      const job = slot.upload
      if (data.reverse && data.more && data.level - job.base >= job.lod) {
        // The retry starts at the coarsest level. Do not write a level in
        // view, or reduce its detail. Return its worker credit exactly once.
        const buffer = data.levels[data.level].buffer
        job.port.postMessage(buffer, [buffer])
      } else job.queue.push({ level: slot.base || 0, ...data, row: 0 })
    }
    decode()
  }

  // Fetch in parallel. Decode one at a time so abandoned work cannot pile up, and at most two ahead of the card.
  function decode() {
    if (decoding || slots.filter(slot => slot.upload?.detail).length > 1) return
    for (const slot of slots) {
      if (!slot.pending) continue
      const { place, ticket, file, bytes } = slot
      slot.pending = false
      slot.bytes = null
      decoding = true
      worker.postMessage({ place, ticket, file, bytes, base:slot.base, refine:!!policy && !!slot.upload?.early, format: slot.upload?.format ?? format }, bytes ? [bytes] : [])
      return
    }
  }

  function bind(slot, page) {
    gl.activeTexture(gl.TEXTURE0 + slot.unit)
    gl.bindTexture(gl.TEXTURE_2D, page)
  }

  function cancel(slot) {
    if (confirming?.slot === slot) {
      gl.deleteSync(confirming.fence)
      confirming = null
    }
    slot.ticket++
    slot.controller?.abort()
    clearTimeout(slot.timeout)
    clearTimeout(slot.retry?.timer)
    slot.upload?.port?.postMessage(false)
    slot.upload?.port?.close()
    if (slot.upload?.page && slot.upload.page !== slot.page) gl.deleteTexture(slot.upload.page)
    slot.pending = false
    slot.upload = slot.retry = slot.controller = slot.bytes = null
    decode()
  }

  // A synchronous error query during shader startup can stall the game.
  // Poll only one fence at a time so uploads cannot consume each other's
  // errors. Cancellation retires the fence along with its texture.
  function publish(slot, job) {
    if (slot.page && slot.page !== job.page) {
      gl.deleteTexture(slot.page)
      slot.done = false
    }
    slot.page = job.page
    slot.publishedBase = job.base
    policy?.publish(gl, "uMip"+(first+slot.place), job.base)
    if (job.base === 3) {
      slot.upload = null
      slot.done = true
    }
  }

  // A sharper texture stays until the replacement shows as much, or all it
  // has. Without the memory for both, the first complete level replaces it.
  function better(slot, job) {
    return !slot.keep || !slot.done || job.lod+job.base <= Math.max(slot.publishedBase, job.base)
  }

  function confirmMip() {
    const { slot, fence } = confirming
    const state = gl.clientWaitSync(fence, 0, 0)
    if (state === gl.TIMEOUT_EXPIRED) return false
    confirming = null
    gl.deleteSync(fence)
    const job = slot.upload
    const error = gl.getError()
    if (error !== gl.NO_ERROR || state === gl.WAIT_FAILED) {
      rejected(slot, job, error)
      return false
    }
    job.lod = 3-job.base
    if (better(slot, job)) publish(slot, job)
    bind(slot, slot.page)
    redraw()
    return true
  }

  function rejected(slot, job, error) {
    if (job.page === slot.page) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_LOD, job.lod)
    bind(slot, slot.page || blank)
    if (policy && error === gl.OUT_OF_MEMORY) {
      const { base } = slot
      cancel(slot)
      slot.base = undefined
      if (!policy.reduce()) {
        // Never answer a refusal with a request for every level.
        slot.base = base
        failed(slot, "Texture memory exhausted")
      }
    } else if (job.compressed) {
      format = 0
      if (policy) {
        cancel(slot)
        policy.clear()
        slot.base = undefined
        policy.follow(true)
      } else request(slot)
    }
    else { cancel(slot); failed(slot, "Texture upload refused") }
  }

  // A failed detail request can leave a valid preview on screen. Keep
  // its texture and complete levels, never the worker's buffers or credits.
  function refinement(slot) {
    const job = slot.upload
    if (!policy || !job?.early || !job.page || job.page !== slot.page || !job.lod) return
    const { page, base, compressed, format, width, height, lod } = job
    return { page, base, compressed, format, width, height, lod, early:true, queue:[] }
  }

  function failed(slot, error, resume = refinement(slot)) {
    clearTimeout(slot.timeout)
    slot.controller = null
    if (!warned.has(slot.file)) {
      warned.add(slot.file)
      console.warn("Cannot load picture " + slot.file + ". Retrying.", error)
    }
    const timer = setTimeout(() => request(slot, resume), Math.min(30000, 250 * 2 ** slot.failures++))
    slot.retry = { timer, resume }
  }

  async function request(slot, resume) {
    cancel(slot)
    const { ticket, file } = slot
    try {
      let bytes
      if (resume && resume.page === slot.page && resume.base === slot.base && resume.format === +(format === 1)) {
        slot.upload = resume
      } else if (mips && project.pictures.previews[file-1]) {
        const task = mips.demand(file, format, slot.failures)
        slot.controller = task.controller
        const data = await task.result
        if (slot.ticket !== ticket) return
        slot.controller = null
        if (!data || data.error || Math.max(data.width,data.height) > largest) throw Error(data?.error || "Invalid mip")
        const {width,height,preview} = data
        slot.upload = { early:true, width, height, format:data.format, queue:[
          { width, height, format:data.format, baked:true, coarse:true, level:3, row:0, more:true, levels:[,,,preview] }
        ] }
        // Spend an unused upload pass as soon as the preview is ready.
        // Never add a second allowance to a frame already moving bytes.
        if (idleUpload && !document.hidden && !gl.isContextLost()) {
          idleUpload.upload()
          if (slot.ticket !== ticket) return
        }
        redraw()
        if (slot.base === 3) return
      }
      if (paths) {
        const controller = slot.controller = new AbortController()
        slot.timeout = setTimeout(() => controller.abort(), 30000)
        const response = await fetch(paths[file - 1], { signal: controller.signal, cache: slot.failures ? "reload" : "default" })
        if (!response.ok) throw Error(response.url + " returned " + response.status)
        bytes = await response.arrayBuffer()
        if (slot.ticket !== ticket) return
        clearTimeout(slot.timeout)
        slot.controller = null
      }
      const wait = mips?.late?.(file)
      if (wait) {
        await wait
        if (slot.ticket !== ticket) return
      }
      slot.pending = true
      slot.bytes = bytes
      decode()
    } catch (error) { if (slot.ticket === ticket) failed(slot, error) }
  }

  function retry() {
    for (const slot of slots) if (slot.retry || slot.controller) request(slot, slot.retry?.resume || refinement(slot))
  }
  listen(window, "online pageshow", retry)
  listen(document, "visibilitychange", () => { if (!document.hidden) retry() })

  function change(slot, file) {
    if (!file || policy) cancel(slot)
    if (slot.page) {
      bind(slot, blank)
      if (slot.upload?.page === slot.page) slot.upload.page = null
      if (policy && slot.done) policy.spare(slot)
      else gl.deleteTexture(slot.page)
      slot.page = null
    }
    slot.done = false
    slot.file = file
    slot.failures = 0
    if (policy) slot.base = undefined
    else if (file) request(slot)
  }

  return {
    bind(buffer, at) {
      wanted = new Uint32Array(buffer, at + 4 * (project.history - places), places)
    },
    /** Tells a program where each place is. It has to be the current one. */
    sample(gl, program, old) {
      policy?.sample(program, old)
      for (const slot of slots) {
        const page = first + slot.place
        gl.uniform1i(program["uPage" + page] ?? null, slot.unit)
        // The replacement may still be loading at another resolution.
        if (policy && slot.page && slot.publishedBase) {
          gl.uniform2f(program["uMip" + page] ?? null, (1 << slot.publishedBase)-1, slot.publishedBase)
        }
      }
    },
    attach(context, make) {
      gl = context
      texture = make
      largest = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      if (project.pictures.blocks) format = blockFormat(gl)
      if (!blank) {
        blank = texture(slots[0].unit, null, 0)
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1)
      }
      for (const slot of slots) bind(slot, slot.page || blank)
      this.follow()
    },
    lost() {
      idleUpload = null
      policy?.lost()
      previousUpload = nextUpload = 0
      if (grants) grants.fill(0)
      mips?.clear()
      blank = null
      for (const slot of slots) {
        cancel(slot)
        slot.file = 0
        slot.page = null
        slot.done = false
      }
    },
    reload(next) {
      // The same file with new paint stays visible until its replacement is complete.
      const old = paths
      paths = next
      for (const slot of slots) {
        if (slot.file && next[slot.file - 1] !== old[slot.file - 1]) request(slot)
      }
    },
    follow() {
      // An adaptive player packs the first frame before attaching GL.
      // attach() follows the final requests with the actual GPU format.
      if (!gl) return
      let next, changed = false
      for (let i = 0; i < places; i++) {
        const file = wanted[i] & 0x3fffffff
        if (file !== slots[i].file) {
          changed = true
          change(slots[i], file)
          if (file) next = file
        }
      }
      if (policy) policy.follow(changed, next)
      else mips?.follow(next, slots, format)
    },
    // Only advance a whole frame early when it can show every opening
    // request. Ordinary ticks keep delivering individual arrivals.
    openingReady() { return firstBatch && complete() },
    queue(messages) {
      let n = 0
      for (let i = 0; i < places; i++) {
        if (wanted[i] >>> 31 && slots[i].page) {
          batch[2 + n++] = i
          batch[2 + n++] = slots[i].file
        }
      }
      if (n) {
        firstBatch = false
        batch[1] = n
        messages.add(batch, 2 + n)
      }
    },
    // Never wait for an impossible arrival. Blood checks the whole batch before any callback.
    waiting(batch) {
      let waiting = false
      for (let at = 0; batch && at < batch.length; at += 2 + batch[at + 1]) {
        if (batch[at] !== kind) continue
        for (let i = at + 2; i < at + 2 + batch[at + 1]; i += 2) {
          const slot = slots[batch[i]]
          if (!slot || !(wanted[slot.place] >>> 31) || slot.file !== batch[i + 1]) {
            throw Error("Replay names a picture that was not requested.")
          }
          if (!slot.page) waiting = true
        }
      }
      return waiting
    },
    // Share one allowance among the places. Adaptive pages rotate the
    // first slot so a large refinement cannot starve a small fallback.
    upload() {
      if (confirming && !confirmMip()) return
      if (mips) idleUpload = this
      opened ||= complete()
      let budget = (opened ? 256 : 1024) * 1024, until = 0
      let began = 0, kind = 0, granted = 0
      try {
        // Finish requested previews before spending this frame on detail.
        const firstSlot = nextUpload
        for (let pass = mips ? 0 : 1; pass < 2; pass++) for (let i = 0; i < places; i++) {
          const slot = slots[firstSlot ? (firstSlot+i)%places : i], job = slot.upload
          if (mips && !!job?.queue[0]?.coarse !== (pass === 0)) continue
          if (!job?.queue.length) continue
          if (!until) {
            idleUpload = null
            began = performance.now()
            until = began + (opened || schedule ? 1.5 : 4)
            if (schedule) {
              nextUpload = (slot.place+1)%places
              kind = +!!job.queue[0].format
              grants[kind] ||= schedule(0,0,0,0,kind)
              granted = budget = (grants[kind] & 31) * 65536
            } else if ((mips || project.pictures.bake) && job.queue[0].format) budget = 1024 * 1024
          } else if (!budget || performance.now() >= until) return
          // Keep the ordinary in-play allowance when a compressed page
          // finishes just before an RGBA fallback in another slot.
          if (schedule && kind !== +!!job.queue[0].format) return
          if (opened && !job.queue[0].format && budget > 256 * 1024) return
          if (!job.page) {
            const { levels, width, height, baked } = job.queue[0]
            job.base = slot.base || 0
            const count = (baked ? 4 : levels.length) - job.base
            job.page = texture(slot.unit, null, count - 1)
            const mode = job.queue[0].format
            job.compressed = mode === 1 ? 0x83f3 : mode === 2 ? 0x9278 : mode === 3 ? 0x93b0 : 0
            gl.texStorage2D(gl.TEXTURE_2D, count, job.compressed || (fonts ? gl.R8 : gl.RGBA8), width >> job.base, height >> job.base)
          } else bind(slot, job.page)
          while (job.queue.length) {
            const band = job.queue[0]
            const w = band.width >> band.level, h = (band.rows || band.height) >> band.level
            // Even on a slow device, only one small copy can overrun the time budget.
            const stride = w * (fonts || job.compressed ? 1 : 4)
            let rows = Math.min(h - band.row, Math.floor(Math.min(budget, 64 * 1024) / stride))
            if (job.compressed) rows &= ~3
            if (!rows || (budget !== granted && performance.now() >= until)) break
            const y = (band.y >> band.level) + band.row
            if (job.compressed) {
              gl.compressedTexSubImage2D(gl.TEXTURE_2D, band.level-job.base, 0, y, w, rows, job.compressed,
                band.levels[band.level], stride * band.row, stride * rows)
            } else gl.texSubImage2D(gl.TEXTURE_2D, band.level-job.base, 0, y, w, rows,
              fonts ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, band.levels[band.level], stride * band.row)
            budget -= rows * stride
            band.row += rows
            if (band.row !== h) continue
            band.row = 0
            if (++band.level !== band.levels.length) continue
            job.queue.shift()
            // Expose only complete levels, numbered from the physical base.
            const promote = band.coarse || (band.reverse && band.y+band.rows === band.height) || (job.early && !band.more)
            // A rejected refinement must leave the last complete mip usable.
            const lod = band.coarse ? 3-job.base : band.reverse ? band.level-1-job.base : 0
            if (promote) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_LOD, lod)
            if (band.coarse) {
              const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
              if (fence) {
                confirming = { slot, fence }
                bind(slot, slot.page || blank)
                gl.flush()
                // WebGL only signals a new sync after returning to the event
                // loop. Try once between frames, then only at frame cadence.
                setTimeout(() => {
                  if (confirming?.fence === fence && !document.hidden) confirmMip()
                }, 3)
                return
              }
            }
            if (promote || (!band.more && job.compressed)) {
              const error = gl.getError()
              if (error !== gl.NO_ERROR) return rejected(slot, job, error)
            }
            if (promote && band.more) {
              job.lod = lod
              if (slot.page !== job.page && better(slot, job)) publish(slot, job)
              redraw()
              if (band.coarse) break
            }
            if (band.more) {
              const buffer = band.levels[band.levels.length - 1].buffer
              job.port.postMessage(buffer, [buffer])
            } else {
              job.port?.close()
              if (slot.page !== job.page) publish(slot, job)
              slot.upload = slot.controller = null
              slot.done = true
              decode()
              redraw()
            }
          }
          if (slot.upload) {
            bind(slot, slot.page || blank)
            if (job.queue.length && !job.early) return
          }
        }
      } finally {
        if (schedule) {
          if (granted > budget) {
            const gap = previousUpload ? (began-previousUpload)*1000 : 0
            grants[kind] = schedule(grants[kind], granted-budget, (performance.now()-began)*1000, gap, kind)
            previousUpload = began
          } else previousUpload = 0
        }
      }
    },
  }
}

const TILES = import.meta.rendTiles !== false, PACKED = import.meta.rendPacked !== false

// Fetches tiles, unpacks them and hands them to the painters, so none of that is done beside the game. It keeps every tile until
// the desk forgets it.
function bringTiles() {
  const held = new Map(), running = new Map(), painters = []

  async function read(body, most) {
    const parts = [], reader = body.getReader()
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > most) { reader.cancel(); return }
      parts.push(value)
    }
    if (parts.length === 1) return parts[0]
    const all = new Uint8Array(size)
    size = 0
    for (const part of parts) { all.set(part, size); size += part.length }
    return all
  }

  async function bring({ ticket, url, most }) {
    const stop = new AbortController(), late = setTimeout(() => stop.abort(), 30000)
    let bytes, how = 0, failed
    running.set(ticket, stop)
    try {
      const response = await fetch(url, { signal: stop.signal })
      if (response.status === 204 || response.status === 404) {
        bytes = new Uint8Array(0)
        response.body?.cancel()
      } else if (response.status !== 200) throw Error("the server said " + response.status)
      else {
        bytes = await read(response.body, most)
        // Some servers send packed files without saying so. WebKit cannot read a blob in the worker of a page from a file.
        if (bytes?.[0] === 0x1f && bytes[1] === 0x8b) bytes = await read(new Response(bytes).body.pipeThrough(new DecompressionStream("gzip")), most)
        if (!bytes) { how = 2; failed = "A tile is larger than its mostKiB" }
      }
    } catch (error) { how = 1; failed = "A tile did not come: " + (error?.message ?? error) }
    clearTimeout(late)
    // Nobody waits for one that was forgotten meanwhile.
    if (!running.delete(ticket)) return
    if (!how) held.set(ticket, bytes)
    self.postMessage({ tile: ticket, size: bytes?.length ?? 0, how, failed })
  }

  self.onmessage = ({ data, ports }) => {
    if (data.url) bring(data)
    else if (data.forget) {
      held.delete(data.forget)
      running.get(data.forget)?.abort()
      running.delete(data.forget)
    } else if (data.tiles) {
      const all = data.tiles.map(ticket => held.get(ticket)), spans = []
      let size = 0
      for (const one of all) { spans.push(size, one.length); size += one.length }
      const bytes = new Uint8Array(size)
      all.forEach((one, i) => bytes.set(one, spans[2 * i]))
      painters[data.painter].postMessage({ ticket: data.ticket, spans, bytes }, [bytes.buffer])
    } else painters[data.painter] = ports[0]
  }
}

// Runs in a worker and paints one piece at a time with the program of the game. A program that stopped or that keeps more than
// the project allows begins anew. What it needs is loaded once, when the first piece asks for it.
function paintPieces({ files, side: most, filesMiB, stateMiB, beside, tiles, blocks }) {
  const MIB = 1 << 20, BAND = 65536, ROOM = Math.min(BAND, most * most), MOST = 16, waiting = [], colors = [], softs = []
  const pause = new MessageChannel()
  let painter, stopped, awake, brought, bring
  pause.port1.onmessage = () => awake()

  async function unpack(file) {
    const [size, path] = files[file]
    let body
    if (path) {
      const response = await fetch(path)
      if (!response.ok) throw Error(path + " returned " + response.status)
      body = response.body
    } else {
      const encoded = await new Promise(done => { waiting[file] = done; self.postMessage({ file }) })
      const text = Uint8Array.fromBase64 ? null : atob(encoded)
      body = new Response(text === null ? Uint8Array.fromBase64(encoded) : Uint8Array.from(text, c => c.charCodeAt(0))).body
    }
    const raw = new Uint8Array(await new Response(body.pipeThrough(new DecompressionStream("deflate"))).arrayBuffer())
    if (raw.length !== size) throw Error("A file for the painter is damaged")
    return raw
  }

  // It is made ready while the first tiles are on their way.
  const compile = async () => WebAssembly.compile(await unpack(0))
  let compiled = compile()
  compiled.catch(() => compiled = undefined)

  async function begin() {
    const code = (await WebAssembly.instantiate(await (compiled ??= compile()), {})).exports
    code.__wasm_call_ctors()
    const allocate = size => {
      const at = code.blood_alloc(size, 16) >>> 0
      if (!at) throw Error("No memory for the painter")
      return at
    }
    const sizes = files.slice(1).map(([size]) => size), room = Math.min(filesMiB * MIB, sizes.reduce((a, b) => a + b, 0))
    const shelf = code.rend_shelf_size()
    const at = { shelf: allocate(shelf), sizes: allocate(4 * sizes.length + 4), wanted: allocate(4 * MOST), table: allocate(12 * MOST),
      asked: allocate(4 * MOST), order: allocate(code.rend_order_size()), room: allocate(room + 1), color: allocate(4 * ROOM), soft: beside ? allocate(ROOM) : 16 }
    if (tiles) at.spans = allocate(8 * 64)
    if (blocks && beside) at.packed = allocate(ROOM / 2)
    new Uint8Array(code.memory.buffer, at.shelf, shelf).fill(0)
    new Uint32Array(code.memory.buffer, at.sizes, sizes.length).set(sizes)
    return { code, at, room, box: code.rend_painter_new(), least: code.memory.buffer.byteLength }
  }

  // Puts the tiles of a job into memory, which grows with them.
  async function lay(ticket) {
    while (brought?.ticket !== ticket) await new Promise(done => { bring = done })
    const { spans, bytes } = brought, { code, at } = painter
    brought = undefined
    if (bytes.length > (painter.held ?? 0)) {
      const before = code.memory.buffer.byteLength, size = Math.max(65536, 2 ** Math.ceil(Math.log2(bytes.length)))
      if (painter.held) code.blood_free(at.tiled, painter.held)
      painter.held = 0
      at.tiled = code.blood_alloc(size, 16) >>> 0
      if (!at.tiled) throw Error("No memory for the tiles of a piece")
      painter.held = size
      // This is not what the painter keeps.
      painter.least += code.memory.buffer.byteLength - before
    }
    new Uint32Array(code.memory.buffer, at.spans, spans.length).set(spans)
    if (bytes.length) new Uint8Array(code.memory.buffer, at.tiled, bytes.length).set(bytes)
    return [at.spans, spans.length, at.tiled ?? 16, bytes.length]
  }

  // The painter names files until it has them all.
  async function gather(stage, laid) {
    const { code, at, room, box } = painter
    let count = 0
    for (let round = 0; round < 6; round++) {
      const more = code.rend_more(box, at.order, 1, stage, at.table, 3 * count, at.room, room, ...laid, at.asked, MOST) >>> 0
      if (!more) return count
      if (count + more > MOST) throw Error("A piece needs too many files")
      new Uint32Array(code.memory.buffer, at.wanted + 4 * count, more).set(new Uint32Array(code.memory.buffer, at.asked, more))
      count += more
      const missing = code.rend_shelf_place(at.shelf, 1, at.wanted, count, at.sizes, files.length - 1, at.room, room, at.table, 3 * MOST) >>> 0
      if (missing === 0xffffffff) throw Error("The files of a piece need more than pieces.filesMiB, or one has no such number")
      const table = new Uint32Array(code.memory.buffer, at.table, 3 * count).slice()
      await Promise.all(Array.from({ length: count }, async (_, i) => {
        if (missing >> i & 1) {
          const raw = await unpack(table[3 * i])
          new Uint8Array(code.memory.buffer, at.room + table[3 * i + 1], raw.length).set(raw)
        }
      }))
    }
    throw Error("The painter never has enough files")
  }

  // Lets a word that nobody wants this any more come in.
  const rest = () => new Promise(done => { awake = done; pause.port2.postMessage(0) })

  // Rows leave in buffers that come back once they are on the card.
  function send(from, size, room, pool) {
    let out = pool.pop()
    if (out?.byteLength !== room) out = new ArrayBuffer(room) // another card may pack in another way
    new Uint8Array(out).set(new Uint8Array(painter.code.memory.buffer, from, size))
    return out
  }

  async function paint({ ticket, stage, order, width, height, band, tiled, pack: [hue, side] }) {
    painter ??= await begin()
    await rest()
    if (stopped === ticket) return
    const { code, at, room, box } = painter
    new Uint32Array(code.memory.buffer, at.order, order.length).set(order)
    const laid = tiled ? await lay(ticket) : [16, 0, 16, 0]
    if (stopped === ticket) return
    const count = await gather(stage, laid)
    for (let y = 0; y < height; y += band) {
      if (y) await rest()
      if (stopped === ticket) return
      const rows = Math.min(band, height - y), pixels = rows * width
      const got = code.rend_paint(box, at.order, 1, stage, y, y + rows, at.table, 3 * count, at.room, room, ...laid, at.color, pixels, at.soft, beside ? pixels : 0)
      if (!got) return "The painter refused a piece"
      if ((hue || side && got === 2) && !code.rend_pack(at.color, ROOM, at.soft, beside ? pixels : 0, at.packed ?? 16, at.packed ? ROOM / 8 : 0, width, rows, hue, got === 2 ? side : 0)) {
        return "A piece has no blocks"
      }
      const whole = (width + 3 & ~3) * (rows + 3 & ~3)
      const color = hue ? send(at.color, whole, ROOM, colors) : send(at.color, 4 * pixels, 4 * ROOM, colors)
      const soft = got < 2 ? null : side ? send(at.packed, whole / 2, ROOM / 2, softs) : send(at.soft, pixels, ROOM, softs)
      // Which optional tiles that it did not get could still change the finished piece.
      const misses = tiles && stage === 3 && y + rows === height ? code.rend_misses(box, at.order, 1, at.table, 3 * count, at.room, room, ...laid) : undefined
      self.postMessage({ ticket, rows, color, soft, misses }, soft ? [color, soft] : [color])
    }
  }

  self.onmessage = async ({ data, ports }) => {
    if (ports.length) { ports[0].onmessage = ({ data }) => { brought = data; bring?.() }; return }
    if (data.stop) { stopped = data.stop; return }
    if (data.file !== undefined) return waiting[data.file](data.text)
    if (data.colors) {
      for (const [pool, more] of [[colors, data.colors], [softs, data.softs]]) {
        pool.push(...more)
        pool.length = Math.min(pool.length, 8)
      }
      return
    }
    let failed
    try { failed = await paint(data) } catch (error) {
      painter = null
      failed = String(error?.message ?? error)
    }
    if (painter && painter.code.memory.buffer.byteLength - painter.least > stateMiB * MIB) painter = null
    self.postMessage({ ticket: data.ticket, done: true, failed })
  }
}

/** Shows the pieces that a program of the game paints. The desk in the game's module decides what is painted and sent next. This
 *  has the painters, the way to the card and the two textures. `ask` calls the module. */
export function createPieces(config, ask, redraw, card) {
  const { side, memoryMiB, beside } = config, MIB = 1 << 20, NO_UPLOADS = 0xffffffff
  const DROP = 1, UPLOAD = 2, PAINT = 3, FETCH = 4, FORGET = 5, COLORS = 14, SOFT = 15, ORDER = 32 // bytes of a desk before its order
  const now = () => performance.now() >>> 0, painters = [], jobs = new Map(), warned = new Set()
  const options = { ...config, files: config.files.map(([size, path]) => path ? [size, new URL(path, location.href).href] : [size]) }
  let cells, ways // how the card keeps the colors and what lies beside: the number for the encoder, the format, bytes a pixel and its name
  const refused = new Set()
  let courier // brings the tiles
  let world, desk, buffer, act, gl, colors, soft, white, whole, spent = 0, last = 0, sent = 0, list = 0

  // An error is the game's fault, and the trial of a release goes by it.
  function warn(message, kind = "warn") {
    if (!warned.has(message)) console[kind]("Painted pieces: " + message)
    warned.add(message)
  }

  // Asks the card which blocks it knows. Without one the presenter says so later. The answer can change when the browser gives the card back.
  function choose(card) {
    const old = ways, knows = ([, , , name]) => PACKED && config.blocks && !refused.has(name) && card?.getExtension(name)
    // Phones know EAC well. Some also name BC4, but lose the card as soon as a texture is to have it.
    ways = [[[4, 0x8e8c, 1, "EXT_texture_compression_bptc"], [3, 0x93b0, 1, "WEBGL_compressed_texture_astc"]].find(knows) ?? [0, card?.RGBA8, 4],
      [[6, 0x9270, .5, "WEBGL_compressed_texture_etc"], [5, 0x8dbb, .5, "EXT_texture_compression_rgtc"]].find(knows) ?? [0, card?.R8, 1]]
    if (old && !ways.some((way, i) => way[0] !== old[i][0])) return
    cells = Math.min(256, Math.floor(memoryMiB * MIB / (side * side * (ways[0][2] + (beside ? ways[1][2] : 0)))))
    return old
  }
  const packed = () => (ways[0][0] ? 1 : 0) | (ways[1][0] ? 2 : 0)

  function begin(program, heard) {
    const url = URL.createObjectURL(new Blob(["(" + program + ")(" + JSON.stringify(options) + ")"], { type: "text/javascript" })), worker = new Worker(url)
    worker.onmessage = ({ data }) => heard(data)
    worker.addEventListener("message", () => URL.revokeObjectURL(url), { once: true })
    return worker
  }

  function launch(index) {
    const worker = begin(paintPieces, data => {
      const { ticket, file } = data
      if (file !== undefined) return worker.postMessage({ file, text: document.getElementById("piece" + file).textContent })
      const job = jobs.get(ticket)
      if (!data.done) {
        if (TILES && data.misses !== undefined) ask("rend_desk_misses", desk, 1, ticket, data.misses)
        if (job && ask("rend_desk_painted", desk, 1, ticket, data.rows, data.soft ? 1 : 0)) { job.colors.push(data.color); job.soft.push(data.soft) }
        return
      }
      ended(index, data.failed)
    }), painter = { worker, ticket: 0 }
    if (TILES && courier) {
      const { port1, port2 } = new MessageChannel()
      worker.postMessage({}, [port1])
      courier.postMessage({ painter: index }, [port2])
    }
    worker.onerror = event => {
      event.preventDefault()
      worker.terminate()
      painters[index] = undefined
      ended(index, event.message || "A painter stopped", painter.ticket)
    }
    return painters[index] = painter
  }

  function ended(index, failed, ticket = painters[index].ticket) {
    if (painters[index]) painters[index].ticket = 0
    if (failed) { warn(failed, "error"); jobs.delete(ticket) }
    ask("rend_desk_ended", desk, 1, index, ticket, failed ? 1 : 0, now())
    work()
  }

  // Blocks come as a whole piece, which may lie in several bands. The rest has rows of one band.
  function copy(ticket, y, rows, cell, width, second, band) {
    const job = jobs.get(ticket), [block, format, size] = ways[second], parts = second ? job.soft : job.colors, at = Math.floor(y / band)
    if (PACKED && block) { width = width + 3 & ~3; rows = rows + 3 & ~3 }
    const length = rows * width * size, high = band * width * size
    // All bits set are the greatest value in blocks as well.
    const part = (i, length) => second && !parts[i] ? (white ??= new Uint8Array(65536).fill(255)).subarray(0, length) : new Uint8Array(parts[i], 0, length)
    gl.activeTexture(gl.TEXTURE0 + (second ? SOFT : COLORS))
    sent += length
    if (PACKED && block) {
      let bytes = whole
      if (length <= high) bytes = part(0, length)
      else {
        if (!(whole?.length >= length)) bytes = whole = new Uint8Array(length)
        for (let from = 0; from < length; from += high) bytes.set(part(from / high, Math.min(high, length - from)), from)
        bytes = bytes.subarray(0, length)
      }
      return gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, y, cell, width, rows, 1, format, bytes)
    }
    const skip = (y - at * band) * width * size, bytes = part(at, skip + length).subarray(skip)
    if (second) gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, y, cell, width, rows, 1, second ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, bytes)
    if (second) gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  }

  // Its painter gets the buffers back.
  function finish(ticket) {
    const { painter, colors, soft } = jobs.get(ticket), softs = soft.filter(Boolean)
    jobs.delete(ticket)
    painters[painter]?.worker.postMessage({ colors, softs }, [...colors, ...softs])
  }

  function arrived({ tile, size, how, failed }) {
    if (failed) warn(failed)
    // Many come at once. The next frame sees to all of them together.
    ask("rend_desk_arrived", desk, 1, tile, size, how, now())
  }

  // Without `begun` nothing goes to the card. A painter that is done gets its next piece at once, whatever the display does.
  function work(begun) {
    for (;;) {
      const what = ask("rend_desk_next", world, 1, desk, 1, now(), begun === undefined ? NO_UPLOADS : (performance.now() - begun) * 1000 >>> 0)
      if (!what) return
      const [ticket, a, b, c, width, second, done, last] = act, job = jobs.get(ticket)
      if (what === DROP) {
        finish(ticket)
        for (const painter of painters) if (painter?.ticket === ticket) painter.worker.postMessage({ stop: ticket })
      } else if (what === UPLOAD) {
        copy(ticket, a, b, c, width, second, last)
        spent = performance.now() - begun
        if (!done) continue
        finish(ticket)
        redraw()
      } else if (what === PAINT) {
        const painter = painters[a] ?? launch(a)
        painter.ticket = ticket
        jobs.set(ticket, { painter: a, colors: [], soft: [] })
        if (TILES && last) courier.postMessage({ painter: a, ticket, tiles: [...new Uint32Array(buffer, desk + list, last)] })
        const order = new Uint32Array(buffer, desk + ORDER, c).slice()
        painter.worker.postMessage({ ticket, stage: b, width, height: second, band: done, tiled: last, order, pack: [ways[0][0], ways[1][0]] }, [order.buffer])
      } else if (TILES && what === FETCH) {
        // By the time it is here the painters are ready.
        while (painters.length < config.painters) launch(painters.length)
        const { address, mostKiB } = config.tiles[a - 1], place = address.replace("{z}", b).replace("{x}", c).replace("{y}", width)
        courier.postMessage({ ticket, url: new URL(place, document.baseURI).href, most: mostKiB * 1024 })
      } else if (TILES && what === FORGET) courier.postMessage({ forget: ticket })
    }
  }

  function array(unit, format) {
    const made = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, made)
    for (const way of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, way, gl.CLAMP_TO_EDGE)
    for (const way of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, way, gl.LINEAR)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, format, side, side, cells)
    return made
  }

  function lost() {
    colors = soft = undefined
    ask("rend_desk_lost", desk, 1, cells, packed())
    for (const painter of painters) if (painter?.ticket) painter.worker.postMessage({ stop: painter.ticket })
    jobs.clear()
  }

  choose(card)
  return {
    /** Begins with an empty desk, also when another build of the game takes over. */
    open(run, at) {
      world = run
      desk = at
      for (const painter of painters) painter?.worker.terminate()
      painters.length = 0
      if (TILES) {
        courier?.terminate()
        courier = begin(bringTiles, arrived)
        list = ask("rend_desk_list")
      }
      jobs.clear()
      new Uint8Array(buffer, desk, ask("rend_desk_size")).fill(0)
      if (!ask("rend_desk_open", desk, 1, cells, config.painters, packed())) throw Error("Give pieces.memoryMiB room for at least two pieces")
    },
    bind(memory, at) { buffer = memory; act = new Uint32Array(memory, at, 8) },
    /** Puts the places on the card into a finished list. */
    settle(list, words) {
      if (!ask("rend_desk_settle", world, 1, desk, 1, list, words, now())) throw Error("The game drew no valid picture")
      work()
    },
    /** Sends what fits into this frame. */
    upload(time) {
      if (!colors) return
      const begun = performance.now()
      ask("rend_desk_budget", desk, 1, spent * 1000 >>> 0, last ? (time - last) * 1000 >>> 0 : 0, 16)
      last = time
      spent = 0
      work(begun)
    },
    sample(each) {
      gl.uniform1i(each.uPieces ?? null, COLORS)
      gl.uniform1i(each.uBeside ?? null, SOFT)
    },
    attach(context) {
      gl = context
      // What was painted meanwhile may be packed for the card before.
      if (!colors && choose(gl)) lost()
      while (!colors) {
        while (gl.getError()) if (gl.isContextLost()) return
        let [way, more] = ways
        colors = array(COLORS, way[1])
        let error = gl.getError()
        if (!error && beside) {
          soft = array(SOFT, (way = more)[1])
          error = gl.getError()
        }
        if (!error || error !== gl.OUT_OF_MEMORY && !way[3]) return
        gl.deleteTexture(colors)
        gl.deleteTexture(soft)
        colors = soft = undefined
        if (error !== gl.OUT_OF_MEMORY) {
          // The driver names blocks that it does not take, and may have lost the card over them. Never ask for them again.
          refused.add(way[3])
          choose(gl)
          lost()
          if (gl.isContextLost()) return
          continue
        }
        if (cells === 2) throw Error("The graphics card has no memory for two pieces")
        cells = Math.max(2, cells >> 1)
        lost()
      }
    },
    lost,
    stats: () => ({ empty: ask("rend_desk_empty", desk, 1), unfinished: ask("rend_desk_unfinished", desk, 1), used: ask("rend_desk_used", desk, 1), cells, sent, painting: jobs.size,
      card: cells * side * side * (ways[0][2] + (beside ? ways[1][2] : 0)),
      ...(TILES ? { coming: ask("rend_desk_loading", desk, 1), held: ask("rend_desk_held", desk, 1) } : undefined) }),
  }
}

/** Opens a picture in the worker that `decodePictures` starts and fills its sides up to multiples of 8 texels, or of 32 in blocks, with what is at its rim. */
function padded(options, colors, base64) {
  const decode = colors(options, undefined, base64)
  return async ({ bytes, bitmap, ...rest }) => {
    if (!bitmap) {
      if (typeof bytes === "string") bytes = base64(bytes).buffer
      const blob = new Blob([bytes], { type: new Uint8Array(bytes)[0] === 82 ? "image/webp" : "image/png" })
      // Some WebKit workers cannot open a blob from a local page. The page tries it then, also with a damaged file.
      try { bitmap = await createImageBitmap(blob, options) } catch { self.postMessage({ ...rest, blob }); return }
    }
    const { width, height } = bitmap, more = rest.format ? 31 : 7, w = width + more & ~more, h = height + more & ~more
    if (w !== width || h !== height) {
      const canvas = new OffscreenCanvas(w, h), to = canvas.getContext("2d")
      to.imageSmoothingEnabled = false
      to.drawImage(bitmap, 0, 0)
      if (w > width) to.drawImage(bitmap, width - 1, 0, 1, height, width, 0, w - width, height)
      if (h > height) to.drawImage(canvas, 0, height - 1, w, 1, 0, height, w, h - height)
      bitmap.close()
      bitmap = canvas.transferToImageBitmap()
    }
    return decode({ ...rest, bitmap })
  }
}

/** The pictures that a game shows by name. Blood decides which ones lie on the card, how sharp and where, see platform/pieces/src/library.blood. */
export function createLibrary({ library: config, pictures: numbered }, ask, redraw, card) {
  const { table: encoded, paths, memoryMiB } = config, NO_UPLOADS = 0xffffffff, DROP = 1, UPLOAD = 2, UNIT = 12, COPIES = 4
  // The numbers for the encoder and the card. A picture looks the more like its file, the sooner its kind stands here.
  const KINDS = [["EXT_texture_compression_bptc", 4, 0x8e8c], ["WEBGL_compressed_texture_astc", 3, 0x93b0], ["WEBGL_compressed_texture_s3tc", 1, 0x83f3], ["WEBGL_compressed_texture_etc", 2, 0x9278]]
  const options = { strips: config.strips ?? numbered.strips, premultiplyAlpha: "premultiply", colorSpaceConversion: "none" }
  const table = Uint8Array.fromBase64?.(encoded) ?? Uint8Array.from(atob(encoded), letter => letter.charCodeAt()), sizes = new Uint32Array(table.buffer)
  const now = () => performance.now() >>> 0, jobs = new Map(), warned = new Set()
  let buffer, at, act, world, gl, made, layers, wide, high, worker, decoding, spent = 0, last = 0, sent = 0
  let format, kind, name // how the card keeps them: 0 for pixels, else the number for the encoder
  const refused = new Set()

  // Asks the card which blocks it knows, and says whether that is news.
  function choose(card) {
    const old = format;
    [name, format, kind] = config.blocks && card && KINDS.find(([name]) => !refused.has(name) && card.getExtension(name)) || [, 0, card?.RGBA8]
    return old !== format
  }
  // The encoder leaves out as many of the largest copies as nobody needs.
  function packing(base) { return format && (format | base << 4) }

  function begin() {
    const script = "(" + decodePictures + ")(" + JSON.stringify(options) + "," + padded + "," + colors + ")"
    const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }))
    worker = new Worker(url)
    decoding = 0
    worker.onmessage = heard
    worker.addEventListener("message", () => URL.revokeObjectURL(url), { once: true })
    worker.onerror = event => {
      event.preventDefault()
      worker.terminate()
      begin()
      for (const ticket of [...jobs.keys()]) failed(ticket, event.message || "The decoder stopped")
    }
  }

  function failed(ticket, error) {
    const job = jobs.get(ticket)
    if (!job) return
    if (!warned.has(job.number)) console.warn("Cannot load picture " + (paths?.[job.number] ?? job.number) + " of the library. Retrying.", error)
    warned.add(job.number)
    drop(ticket)
    ask("rend_library_failed", at, 1, ticket, now())
  }

  // Begins with an empty card. What is on its way may be packed for another one.
  function open() {
    for (const ticket of [...jobs.keys()]) drop(ticket)
    worker?.terminate()
    begin()
    const size = ask("rend_library_size")
    new Uint8Array(buffer, at, size).fill(0)
    new Uint8Array(buffer, at + size).set(table)
    const most = ask("rend_library_open", at, 1, at + size, table.length / 4, memoryMiB * 1024, format ? 1 : 0)
    if (!most) throw Error("Give library.memoryMiB room for at least two layers")
    layers ??= most
    if (layers < most) ask("rend_library_lost", at, 1, layers)
    wide = ask("rend_library_side", at, 1, 0)
    high = ask("rend_library_side", at, 1, 1)
  }

  function drop(ticket) {
    const job = jobs.get(ticket)
    job?.controller?.abort()
    job?.port?.postMessage(false)
    jobs.delete(ticket)
  }

  // All pictures share the memory of one decoder, so they go one by one. Blood says which is next.
  function decode() {
    if (decoding || !(decoding = ask("rend_library_decode", at, 1))) return
    const job = jobs.get(decoding), { bytes, base } = job
    job.bytes = undefined
    worker.postMessage({ place: 0, ticket: decoding, bytes, base, format: packing(base) }, paths ? [bytes] : [])
  }

  function heard({ data }) {
    const { ticket, blob, error, port, rows, more } = data, job = jobs.get(ticket)
    if (blob && job) {
      const asked = worker
      return createImageBitmap(blob, options).catch(error => ({ error })).then(bitmap => {
        // After `open` another worker decodes, and tickets begin anew.
        if (worker !== asked) return bitmap.close?.()
        if (!bitmap.error && jobs.get(ticket) === job) return worker.postMessage({ place: 0, ticket, bitmap, base: job.base, format: packing(job.base) }, [bitmap])
        bitmap.close?.()
        decoding = 0
        if (bitmap.error) failed(ticket, bitmap.error)
        decode()
      })
    }
    if (port) { if (job) job.port = port; else port.postMessage(false) }
    if (!more) decoding = 0
    if (error) failed(ticket, error)
    else if (job && rows) {
      const size = sizes[3 * job.number + 1], more = format ? 31 : 7
      job.strips.push(data)
      if (data.width !== ((size & 65535) + more & ~more) || data.height !== ((size >>> 16) + more & ~more)) failed(ticket, "It has another size")
      else ask("rend_library_arrived", at, 1, ticket, rows)
    }
    decode()
  }

  async function load(ticket) {
    const job = jobs.get(ticket), { number } = job
    if (!paths) job.bytes = document.getElementById("art" + number).textContent
    else {
      const controller = job.controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 30000)
      try {
        const response = await fetch(paths[number], { signal: controller.signal, cache: warned.has(number) ? "reload" : "default" })
        if (!response.ok) throw Error(response.url + " returned " + response.status)
        const bytes = await response.arrayBuffer()
        // WebKit shows half a picture without a word. The name of a file begins with 12 bytes of its hash, which only a safe page can compute.
        const hash = await crypto.subtle?.digest("SHA-256", bytes)
        if (hash && !paths[number].includes(Array.from(new Uint8Array(hash, 0, 12), byte => byte.toString(16).padStart(2, "0")).join(""))) throw Error("The file is damaged")
        job.bytes = bytes
      } catch (error) { return jobs.get(ticket) === job && failed(ticket, error) } finally { clearTimeout(timeout) }
      // After `open` tickets begin anew.
      if (jobs.get(ticket) !== job) return
    }
    if (ask("rend_library_arrived", at, 1, ticket, 0)) decode()
  }

  function copy(ticket, y, rows, place, width) {
    const { strips, port } = jobs.get(ticket), strip = strips[0], halved = place >> 21 & 3
    gl.activeTexture(gl.TEXTURE0 + UNIT)
    for (let k = halved; k < COPIES; k++) {
      const level = k - halved, w = width >> k, h = rows >> k
      const left = (place & 255) * 8 >> level, top = ((place >> 8 & 255) * 8 >> level) + (y >> k), layer = place >> 16 & 31
      const row = format ? w : w * 4, pixels = strip.levels[k].subarray((y - strip.y >> k) * row).subarray(0, h * row)
      if (format) gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, level, left, top, layer, w, h, 1, kind, pixels)
      else gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, left, top, layer, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      sent += pixels.length
    }
    if (y + rows < strip.y + strip.rows) return
    strips.shift()
    const used = strip.levels[3].buffer
    port?.postMessage(used, [used])
  }

  // Without `begun` nothing goes to the card.
  function work(begun) {
    for (;;) {
      const what = ask("rend_library_next", at, 1, now(), begun === undefined ? NO_UPLOADS : (performance.now() - begun) * 1000 >>> 0)
      if (!what) return
      const [ticket, a, b, place, width, done] = act
      if (what === DROP) drop(ticket)
      else if (what === UPLOAD) {
        const from = performance.now()
        copy(ticket, a, b, place, width)
        spent += performance.now() - from
        if (!done) continue
        warned.delete(jobs.get(ticket).number)
        jobs.delete(ticket)
        redraw()
      } else {
        jobs.set(ticket, { number: a, base: Math.min(b, 2), strips: [] })
        load(ticket)
      }
    }
  }

  function lost() {
    made = undefined
    for (const ticket of [...jobs.keys()]) drop(ticket)
    ask("rend_library_lost", at, 1, layers)
  }

  // A driver may name blocks that it refuses, or lose without a word all that are not sent from the top of a layer. So one goes
  // below the top of a small array and comes back through a shader. These bytes are white in every kind.
  function keeps() {
    const way = gl.TEXTURE_2D_ARRAY, trial = gl.createTexture(), pixel = new Uint8Array(4)
    gl.activeTexture(gl.TEXTURE0 + UNIT)
    gl.bindTexture(way, trial)
    gl.texStorage3D(way, 1, kind, 64, 64, 4)
    gl.compressedTexSubImage3D(way, 0, 32, 32, 2, 4, 4, 1, kind, new Uint8Array(16).fill(255).fill(252, 0, 1).fill(253, 1, 2))
    if (!gl.getError()) {
      const program = gl.createProgram(), target = gl.createFramebuffer(), room = gl.createRenderbuffer()
      for (const [stage, text] of [[gl.VERTEX_SHADER, "void main() { gl_Position = vec4(0, 0, 0, 1); gl_PointSize = 1.0; }"],
        [gl.FRAGMENT_SHADER, "uniform highp sampler2DArray uTrial; out highp vec4 color; void main() { color = texelFetch(uTrial, ivec3(33, 33, 2), 0); }"]]) {
        const shader = gl.createShader(stage)
        gl.shaderSource(shader, "#version 300 es\n" + text)
        gl.compileShader(shader)
        gl.attachShader(program, shader)
        gl.deleteShader(shader)
      }
      gl.linkProgram(program)
      gl.useProgram(program)
      gl.uniform1i(gl.getUniformLocation(program, "uTrial"), UNIT)
      gl.bindRenderbuffer(gl.RENDERBUFFER, room)
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 1, 1)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, room)
      gl.viewport(0, 0, 1, 1)
      gl.drawArrays(gl.POINTS, 0, 1)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.deleteFramebuffer(target)
      gl.deleteRenderbuffer(room)
      gl.deleteProgram(program)
    }
    gl.deleteTexture(trial)
    return pixel[1] && pixel[3]
  }

  choose(card)
  return {
    /** How many bytes of the game's memory it needs. */
    size: game => game.rend_library_size() + table.length,
    bind(memory, place) { buffer = memory; at = place; act = new Uint32Array(memory, at, 8) },
    /** Begins anew, also when another build of the game takes over. */
    open(run) {
      world = run
      open()
    },
    /** Puts the places on the card into a finished list, for a screen of that size. */
    settle(list, words, width, height) {
      if (!ask("rend_library_settle", world, 1, at, 1, list, words, width, height, now())) throw Error("The game drew no valid picture")
      work()
    },
    /** Sends what fits into this frame, whose uploads began at `begun`, also those of others. */
    upload(time, begun) {
      if (!made) return
      ask("rend_library_budget", at, 1, spent * 1000 >>> 0, last ? (time - last) * 1000 >>> 0 : 0, 16)
      last = time
      spent = 0
      work(begun)
    },
    sample(each) { gl.uniform1i(each.uLibrary ?? null, UNIT) },
    attach(context) {
      gl = context
      while (!made) {
        // The browser may give another card back.
        if (choose(gl)) {
          layers = undefined
          open()
        }
        while (gl.getError()) if (gl.isContextLost()) return
        if (format && !keeps()) {
          // The card may be lost over them. Never ask for them again.
          refused.add(name)
          if (gl.isContextLost()) return
          continue
        }
        const way = gl.TEXTURE_2D_ARRAY
        made = gl.createTexture()
        gl.activeTexture(gl.TEXTURE0 + UNIT)
        gl.bindTexture(way, made)
        for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(way, side, gl.CLAMP_TO_EDGE)
        gl.texParameteri(way, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(way, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
        gl.texStorage3D(way, COPIES, kind, wide, high, layers)
        const error = gl.getError()
        if (error !== gl.OUT_OF_MEMORY) return
        gl.deleteTexture(made)
        if (layers === 2) throw Error("The graphics card has no memory for the pictures of the library")
        layers = Math.max(2, layers >> 1)
        lost()
      }
    },
    lost,
    stats: () => ({ missing: ask("rend_library_missing", at, 1), unsharp: ask("rend_library_unsharp", at, 1), used: ask("rend_library_used", at, 1),
      layers, wide, high, sent, coming: jobs.size, decoding: !!decoding,
      card: layers * wide * high * (format ? 1 : 4) * 85 / 64 }),
  }
}
