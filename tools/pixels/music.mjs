// decodeAudioData takes whole files. Only the builder ever holds a whole track as PCM.
import { execFileSync } from "node:child_process"
import { readFileSync, unlinkSync } from "node:fs"
import { extname, join } from "node:path"

const rate = 48000, stride = 4 // stereo, signed 16-bit samples
const margin = rate / 10

function convert(args, input) {
  try {
    return execFileSync("ffmpeg", ["-v", "error", "-xerror", "-nostdin", "-threads", "1", ...args], { input })
  } catch (error) {
    if (error.code === "ENOENT") throw Error("Install ffmpeg to build a web page with music.")
    throw Error(`Could not prepare the music. Check the track and ffmpeg with libmp3lame. ${error.stderr}`)
  }
}

function encode(bytes, path) {
  return convert(["-f", "s16le", "-ar", String(rate), "-ac", "2", "-i", "-", "-c:a", "libmp3lame", "-b:a", "160k",
    "-write_xing", "0", "-id3v2_version", "0", "-f", "mp3", path], bytes)
}

// One sample at the very start. The player decodes it once to find where its decoder puts that sample.
export function pulse() {
  return encode(Buffer.from([255, 127, 255, 127]), "-").toString("base64")
}

export function cut({ file, loopStart, loopEnd }, dir) {
  const raw = join(dir, "samples")
  convert(["-f", extname(file).slice(1), "-i", file, "-vn", "-ac", "2", "-ar", String(rate), "-f", "s16le", raw])
  const pcm = readFileSync(raw), frames = pcm.length / stride
  unlinkSync(raw)
  const loop = Math.round(loopStart * rate), end = loopEnd === undefined ? frames : Math.round(loopEnd * rate)
  if (loop >= end || end > frames) throw Error(`Set the loop inside ${file} (${frames / rate} seconds) with at least one sample.`)

  // Give even a one-sample loop time to queue its next turn. Repeat only whole turns.
  let body = pcm.subarray(loop * stride, end * stride)
  if (end - loop < rate / 2) body = Buffer.alloc(body.length * Math.ceil(rate / 2 / (end - loop)), body)
  const lengths = []
  function split(samples, repeating) {
    const frames = samples.length / stride, count = Math.ceil(frames / (4 * rate))
    // Divide evenly so the last piece gives the decoder as much time as the first. Both margins
    // follow the music across a loop. Before the introduction there is silence.
    for (let i = 0, at = 0; i < count; i++) {
      const next = Math.round(frames * (i + 1) / count)
      const bytes = Buffer.alloc((next - at + 2 * margin) * stride)
      if (!at && repeating) body.copy(bytes, 0, body.length - margin * stride)
      samples.copy(bytes, at ? 0 : margin * stride, Math.max(0, at - margin) * stride, (next + margin) * stride)
      if (next === frames) body.copy(bytes, bytes.length - margin * stride, 0, margin * stride)
      encode(bytes, join(dir, lengths.length + ".mp3"))
      lengths.push(next - at)
      at = next
    }
  }
  split(pcm.subarray(0, loop * stride), false)
  const repeat = lengths.length
  split(body, true)
  return { repeat, lengths }
}

/** Only files written by cut, inside the named game's cache. An older page can still finish its track. */
export function musicFile(folder, path) {
  if (!/^music\/[a-f0-9]{24}\/\d+\.mp3$/.test(path)) return
  try { return readFileSync(join(folder, path)) }
  catch (error) { if (error.code !== "ENOENT") throw error }
}
