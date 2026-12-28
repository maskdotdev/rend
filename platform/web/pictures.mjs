// Decode one file at a time, then transfer its levels without copying their bytes.
// Each worker gets exactly one decoder. The host transfers fetched bytes
// or supplies the offline base64 once, keyed by the original file number.
function decodePictures(options, start) {
  const files = []
  const decode = start(options)
  self.onmessage = async ({ data }) => {
    const { place, ticket, file, bitmap } = data
    if (place === undefined) { files[file] = data.bytes; return }
    try {
      if (!bitmap && !data.bytes) {
        const encoded = files[file]
        if (Uint8Array.fromBase64) data.bytes = Uint8Array.fromBase64(encoded).buffer
        else {
          const text = atob(encoded), raw = new Uint8Array(text.length)
          for (let i = 0; i < raw.length; i++) raw[i] = text.charCodeAt(i)
          data.bytes = raw.buffer
        }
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

function colors(options) {
  let onPage = false
  return async ({ place, ticket, bytes, bitmap }) => {
    if (bitmap) onPage = true
    else {
      const type = new Uint8Array(bytes)[0] === 82 ? "image/webp" : "image/png"
      const blob = new Blob([bytes], { type })
      // Some WebKit workers cannot open a blob from a local page. Remember a successful
      // fallback, so a damaged file alone never moves later work onto the player thread.
      if (!onPage) {
        try { bitmap = await createImageBitmap(blob, options) } catch {}
      }
      if (!bitmap) { self.postMessage({ place, ticket, blob }); return }
    }
    const { width, height } = bitmap
    if (!width || !height || width % 8 || height % 8 || Math.max(width, height) > 4096) {
      throw Error("Make both sides of the picture multiples of 8 up to 4096.")
    }
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext("2d", { willReadFrequently: true })
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    const pixels = new Uint8Array(context.getImageData(0, 0, width, height).data.buffer)
    canvas.width = 0
    // Premultiply before taking the mean of four neighbors.
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = pixels[i + 3]
      if (alpha === 255) continue
      for (let c = i; c < i + 3; c++) pixels[c] = (pixels[c] * alpha + 127) / 255 | 0
    }
    const levels = [pixels]
    for (let level = 1; level <= 3; level++) {
      const from = levels[level - 1], row = (width >> level) * 8
      const to = new Uint8Array(from.length / 4)
      let at = 0
      for (let y = 0; y < from.length; y += 2 * row) {
        for (let x = y; x < y + row; x += 8) {
          for (let k = x; k < x + 4; k++) to[at++] = (from[k] + from[k + 4] + from[k + row] + from[k + row + 4] + 2) >> 2
        }
      }
      levels.push(to)
    }
    self.postMessage({ place, ticket, width, height, levels }, levels.map(level => level.buffer))
  }
}

export function createPictures(project, listen, redraw) {
  return pictures(project, listen, redraw, colors)
}

export function createMasks(project, listen, redraw) {
  return pictures(project, listen, redraw, masks)
}

function pictures(project, listen, redraw, decoder) {
  const { places, first, kind, fonts } = project.pictures
  const slots = Array.from({ length: places }, (_, place) => ({
    place, unit: first + place + 2, file: 0, ticket: 0, failures: 0,
  }))
  const warned = new Set()
  const batch = new Uint32Array(2 + 2 * places)
  batch[0] = kind
  let opened = false // whether everything the game first asked for has been there
  let paths = project.pictures.paths, wanted, gl, texture, blank, largest, decoding = false
  const options = { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" }
  const script = "(" + decodePictures.toString() + ")(" + JSON.stringify(options) + "," + decoder.toString() + ")"
  const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }))
  const worker = new Worker(url)
  // WebKit can still be reading the script when the constructor returns.
  worker.addEventListener("message", () => URL.revokeObjectURL(url), { once: true })
  if (!paths) {
    // Move the packed text once at startup. Copying several MB to the worker at a room change
    // would block the main thread. Only the worker unpacks it, on demand.
    for (let file = 1, tag; (tag = document.getElementById("picture" + file)); file++) {
      worker.postMessage({ file, bytes: tag.textContent })
      tag.remove()
    }
  }
  worker.onmessage = async ({ data }) => {
    const { place, ticket, blob } = data, slot = slots[place]
    if (blob && slot.ticket === ticket) {
      try {
        const bitmap = await createImageBitmap(blob, options)
        if (slot.ticket === ticket) {
          worker.postMessage({ place, ticket, bitmap }, [bitmap])
          return
        }
        bitmap.close()
      } catch (error) { data.error = String(error) }
    }
    decoding = false
    if (slot.ticket === data.ticket) {
      if (data.error) failed(slot, data.error)
      else if (Math.max(data.width, data.height) > largest) failed(slot, "Reduce each side to " + largest + " pixels.")
      else slot.upload = { ...data, level: 0, row: 0 }
    }
    decode()
  }

  // Fetch in parallel. Decode one at a time so abandoned work cannot pile up, and at most two ahead of the card.
  // An opened picture takes 21 MB where its file took one, and a phone has to hold all that wait.
  function decode() {
    if (decoding || slots.filter(slot => slot.upload).length > 1) return
    for (const slot of slots) {
      if (!slot.pending) continue
      const { place, ticket, file, bytes } = slot
      slot.pending = false
      slot.bytes = null
      decoding = true
      worker.postMessage({ place, ticket, file, bytes }, bytes ? [bytes] : [])
      return
    }
  }

  function bind(slot, page) {
    gl.activeTexture(gl.TEXTURE0 + slot.unit)
    gl.bindTexture(gl.TEXTURE_2D, page)
  }

  function cancel(slot) {
    slot.ticket++
    slot.controller?.abort()
    clearTimeout(slot.timeout)
    clearTimeout(slot.retry)
    if (slot.upload?.page) gl.deleteTexture(slot.upload.page)
    slot.pending = false
    slot.upload = slot.retry = slot.controller = slot.bytes = null
    decode()
  }

  function failed(slot, error) {
    clearTimeout(slot.timeout)
    slot.controller = null
    if (!warned.has(slot.file)) {
      warned.add(slot.file)
      console.warn("Cannot load picture " + slot.file + ". Retrying.", error)
    }
    slot.retry = setTimeout(() => request(slot), Math.min(30000, 250 * 2 ** slot.failures++))
  }

  async function request(slot) {
    cancel(slot)
    const { ticket, file } = slot
    try {
      let bytes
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
      slot.pending = true
      slot.bytes = bytes
      decode()
    } catch (error) { if (slot.ticket === ticket) failed(slot, error) }
  }

  function retry() {
    for (const slot of slots) if (slot.retry || slot.controller) request(slot)
  }
  listen(window, "online pageshow", retry)
  listen(document, "visibilitychange", () => { if (!document.hidden) retry() })

  function change(slot, file) {
    if (!file) cancel(slot)
    if (slot.page) {
      bind(slot, blank)
      gl.deleteTexture(slot.page)
      slot.page = null
    }
    slot.file = file
    slot.failures = 0
    if (file) request(slot)
  }

  return {
    bind(buffer, at) {
      wanted = new Uint32Array(buffer, at + 4 * (project.history - places), places)
    },
    /** Tells a program where each place is. It has to be the current one. */
    sample(gl, program) {
      for (const slot of slots) gl.uniform1i(program["uPage" + (first + slot.place)] ?? null, slot.unit)
    },
    attach(context, make) {
      gl = context
      texture = make
      largest = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      if (!blank) {
        blank = texture(slots[0].unit, null, 0)
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1)
      }
      for (const slot of slots) bind(slot, slot.page || blank)
      this.follow()
    },
    lost() {
      blank = null
      for (const slot of slots) {
        cancel(slot)
        slot.file = 0
        slot.page = null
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
      for (let i = 0; i < places; i++) {
        const file = wanted[i] & 0x3fffffff
        if (file !== slots[i].file) change(slots[i], file)
      }
    },
    queue(messages) {
      let n = 0
      for (let i = 0; i < places; i++) {
        if (wanted[i] >>> 31 && slots[i].page) {
          batch[2 + n++] = i
          batch[2 + n++] = slots[i].file
        }
      }
      if (n) {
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
    // One budget for all places together. Keep a partial texture out of the shader. Four times as much may go while the
    // game opens, when a picture that is late looks worse than a frame that is.
    upload() {
      opened ||= slots.every(slot => slot.page || !slot.file) && slots.some(slot => slot.page)
      let budget = (opened ? 256 : 1024) * 1024, until = 0
      for (let i = 0; i < places; i++) {
        const slot = slots[i], job = slot.upload
        if (!job) continue
        if (!until) until = performance.now() + (opened ? 1.5 : 4)
        else if (!budget || performance.now() >= until) return
        if (!job.page) {
          job.page = texture(slot.unit, null, job.levels.length - 1)
          gl.texStorage2D(gl.TEXTURE_2D, job.levels.length, fonts ? gl.R8 : gl.RGBA8, job.width, job.height)
        } else bind(slot, job.page)
        while (job.level < job.levels.length) {
          const w = job.width >> job.level, h = job.height >> job.level
          // Even on a slow device, only one small copy can overrun the time budget.
          const stride = w * (fonts ? 1 : 4) // font widths are multiples of eight
          const rows = Math.min(h - job.row, Math.floor(Math.min(budget, 64 * 1024) / stride))
          if (!rows || performance.now() >= until) {
            bind(slot, slot.page || blank)
            return
          }
          gl.texSubImage2D(gl.TEXTURE_2D, job.level, 0, job.row, w, rows, fonts ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE,
            job.levels[job.level], stride * job.row)
          budget -= rows * stride
          job.row += rows
          if (job.row === h) { job.levels[job.level++] = null; job.row = 0 }
        }
        if (slot.page) gl.deleteTexture(slot.page)
        slot.page = job.page
        slot.upload = slot.controller = null
        decode()
        redraw()
      }
    },
  }
}
