// The existing Wasm shader interpreter is independent of the native translator.
// Exercise overlapping sprites, off-screen edges, translucent materials and a second frame.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { moth, tidy } from "../pixels/moth.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { packetPainter } from "../../tools/pixels/camera.mjs"
import { everything, frameOf } from "./scenes.mjs"

for (const name of ["sunskip", "wispwake"]) {
  const project = readGame(name)
  const { width, height, frameWords } = project
  const frames = [everything(width, height, 0), everything(width, height, 333),
    frameOf(width, height, 1, [{ x: 1, y: 3, w: 51, h: 31, color: 0xc0104080 }])]
  const input = Buffer.alloc(frames.length * frameWords * 4)
  frames.forEach((frame, i) => Buffer.from(frame.buffer).copy(input, i * frameWords * 4))
  const paint = await packetPainter(project)
  const size = width * height * 4
  const output = execFileSync("./rend", ["render", name], { input, maxBuffer: size * frames.length + 1024 })
  assert.equal(output.length, size * frames.length)
  for (const [i, frame] of frames.entries()) {
    const got = output.subarray(i * size, (i + 1) * size), wanted = await paint(frame)
    const at = got.findIndex((value, j) => value !== wanted[j])
    assert.equal(at, -1, `${name} frame ${i}, byte ${at}: got ${got[at]}, wanted ${wanted[at]}`)
  }
  assert.throws(() => execFileSync("./rend", ["render", name], { input: input.subarray(1), stdio: "pipe" }),
    /Expected whole packet frames/)
  console.log(`${name} matched the Wasm shader reference on all ${frames.length * width * height} pixels`)
}

// A same-length edit in the same directory must invalidate the measured
// executable, even without a change to the game rules or manifest.
try {
  const project = moth(undefined, { renderer: "stage", presentation: { fragment: ["@engine/shaders/draw.frag", "own.frag"] } })
  const { width, height, frameWords, home } = project
  const input = Buffer.alloc(frameWords * 4)
  Buffer.from(frameOf(width, height, 0, [{}]).buffer).copy(input)
  const draw = source => {
    writeFileSync(join(home, "own.frag"), `void main() {\n    ${source}\n}\n`)
    return execFileSync("./rend", ["render", home], { input, stdio: "pipe", maxBuffer: width * height * 4 + 1024 })
  }
  for (const channel of [0, 1, 0]) {
    const pixels = draw(`oColor = vec4(${channel}.0, 0.0, 0.0, 1.0);`)
    assert.deepEqual(pixels, Buffer.alloc(width * height * 4, Buffer.from([channel * 255, 0, 0, 255])))
  }
  assert.throws(() => draw("switch(vKind) {}"), /own\.frag:2: Rend cannot draw switch/)
  console.log("native shader edits, restoration and line diagnostics passed")
} finally { tidy() }
