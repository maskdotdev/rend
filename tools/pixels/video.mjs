// Silent H.264 videos through an installed ffmpeg. Rend itself never needs one.
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Gives `use` a function that adds a picture, { width, height, data } in RGB with even sides, and returns the bytes of the
 *  video. `rate` is the pictures a second as a fraction such as "120/4". Nothing is left behind when `use` fails. */
export async function film(rate, use) {
  const dir = mkdtempSync(join(tmpdir(), "rend-film-")), file = join(dir, "film.mp4")
  let encoder, ended, failure
  function open(width, height) {
    encoder = spawn("ffmpeg", ["-v", "error", "-nostdin", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-framerate", rate, "-i", "-",
      // Without these names a player has to guess how the colors were stored.
      "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
      "-an", "-c:v", "libx264", "-crf", "16", "-movflags", "+faststart", file], { stdio: ["pipe", "ignore", "pipe"] })
    let said = ""
    encoder.stderr.on("data", text => { said += text })
    encoder.stdin.on("error", () => {}) // the end of the process says why
    ended = new Promise((resolve, reject) => {
      encoder.on("error", error => reject(error.code === "ENOENT" ? Error("Install ffmpeg to write a video, or give --sheet a name that ends in .png") : error))
      encoder.on("close", (code, signal) => code === 0 ? resolve()
        : reject(Error(`Could not write the video. Check ffmpeg with libx264. ${said.trim() || `It ended with ${signal ?? code}.`}`)))
    })
    ended.catch(error => { failure = error })
  }
  try {
    await use(async ({ width, height, data }) => {
      if (!encoder) open(width, height)
      if (!encoder.stdin.write(data)) await Promise.race([new Promise(resolve => encoder.stdin.once("drain", resolve)), ended])
      if (failure) throw failure
    })
    if (!encoder) throw Error("A video needs a picture")
    encoder.stdin.end()
    await ended
    return readFileSync(file)
  } finally {
    // It may still write, so the folder goes after it.
    encoder?.kill("SIGKILL")
    await ended?.catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
}
