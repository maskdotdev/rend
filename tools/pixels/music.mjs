// decodeAudioData takes whole files. Cut on exact samples before encoding, so even the two sides of a
// loop can be scheduled like any other pair of pieces. Only the builder ever holds a whole track as PCM.
import { execFileSync } from "node:child_process"
import { closeSync, openSync, readFileSync, readSync, statSync, unlinkSync } from "node:fs"
import { join } from "node:path"

const rate = 48000, stride = 4 // stereo, signed 16-bit samples

function convert(args, input) {
  try {
    execFileSync("ffmpeg", ["-v", "error", "-xerror", "-nostdin", "-threads", "1", ...args], { input, stdio: ["pipe", "ignore", "pipe"] })
  } catch (error) {
    if (error.code === "ENOENT") throw Error("Install ffmpeg to build a web page with music.")
    throw Error(`Could not prepare the music. Check the track and ffmpeg. ${error.stderr}`)
  }
}

export function cut({ file, loopStart, loopEnd }, dir) {
  const raw = join(dir, "samples")
  convert(["-f", file.endsWith(".wav") ? "wav" : "flac", "-i", file, "-vn", "-ac", "2", "-ar", String(rate), "-f", "s16le", raw])
  const frames = statSync(raw).size / stride
  const loop = Math.round(loopStart * rate), end = loopEnd === undefined ? frames : Math.round(loopEnd * rate)
  if (loop >= end || end > frames) throw Error(`Set the loop inside ${file} (${frames / rate} seconds) with at least one sample.`)
  const input = openSync(raw, "r"), parts = []
  // Divide evenly so the last piece gives the decoder as much time as the first.
  function split(start, stop) {
    const count = Math.ceil((stop - start) / (2 * rate))
    for (let i = 0, at = start; i < count; i++) {
      const next = start + Math.round((stop - start) * (i + 1) / count)
      const bytes = Buffer.alloc((next - at) * stride)
      if (readSync(input, bytes) !== bytes.length) throw Error(`Could not read the samples of ${file}`)
      const name = parts.length + ".flac"
      convert(["-f", "s16le", "-ar", String(rate), "-ac", "2", "-i", "-", "-metadata_header_padding", "0", join(dir, name)], bytes)
      parts.push(name)
      at = next
    }
  }
  try {
    split(0, loop)
    const repeat = parts.length
    split(loop, end)
    return { repeat, parts }
  } finally {
    closeSync(input)
    unlinkSync(raw)
  }
}

/** Only files written by cut, inside the named game's cache. An older page can still finish its track. */
export function musicFile(folder, path) {
  if (!/^music\/[a-f0-9]{24}\/\d+\.flac$/.test(path)) return
  try { return readFileSync(join(folder, path)) }
  catch (error) { if (error.code !== "ENOENT") throw error }
}
