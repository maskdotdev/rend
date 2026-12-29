// The existing Wasm shader interpreter is independent of the native translator.
// Exercise overlapping sprites, off-screen edges, translucent materials and a second frame.
import assert from "node:assert/strict"
import { once } from "node:events"
import { execFileSync, spawn } from "node:child_process"
import { performance } from "node:perf_hooks"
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
  assert.throws(() => execFileSync("./rend", ["render", name], { input: input.subarray(0, 127), timeout: 30000, stdio: "pipe" }),
    /Expected whole packet frames/)
  const invalid = Buffer.from(input.subarray(0, frameWords * 4))
  invalid.writeUInt32LE(0xffffffff, 32 * 4)
  assert.throws(() => execFileSync("./rend", ["render", name], { input: invalid, timeout: 30000, stdio: "pipe" }),
    /no valid frame/)
  // Repeated frames straddle the worker budget, interleaved with timestamp changes.
  const order = [0, 0, 1, 2, 1, 2, 0, 0, 0, 1, 1]
  const arranged = (buffer, stride) => Buffer.concat(order.map(i => buffer.subarray(i * stride, (i + 1) * stride)))
  assert.deepEqual(execFileSync("./rend", ["render", name], {
    input: arranged(input, frameWords * 4), maxBuffer: size * order.length + 1024
  }), arranged(output, size))
  const stream = ["render", name, "--stream"]
  const command = Buffer.concat([Buffer.of(3), input])
  assert.deepEqual(execFileSync("./rend", stream, {
    input: Buffer.concat([command, command]), maxBuffer: output.length * 2 + 1024
  }), Buffer.concat([output, output]))
  for (const bad of [Buffer.of(0), Buffer.of(65), command.subarray(0, 127)]) {
    assert.throws(() => execFileSync("./rend", stream, { input: bad, timeout: 30000, stdio: "pipe" }), /Expected/)
  }
  // Large truncated writes use asynchronous pipes so a short write from
  // the host cannot block the reader waiting for the rest of a frame.
  for (const [args, bytes] of [[["render", name], input.subarray(1)], [stream, command.subarray(0, -1)]]) {
    const broken = spawn("./rend", args, { timeout: 30000 })
    const done = once(broken, "close")
    let error = ""
    broken.stderr.on("data", chunk => { error += chunk })
    broken.stdout.resume()
    broken.stdin.end(bytes)
    assert.equal((await done)[0], 1)
    assert.match(error, /Expected whole packet frames/)
  }
  const mixed = Buffer.concat(Array(5).fill(input))
  assert.deepEqual(execFileSync("./rend", stream, {
    input: Buffer.concat([Buffer.of(15), mixed]), maxBuffer: size * 15 + 1024
  }), Buffer.concat(Array(5).fill(output)))
  if (process.argv.includes("--benchmark")) {
    // Charge the CLI for process startup, PNG decoding and the pipe. The reference
    // runs in this process with an already compiled shader and decoded textures.
    const batch = Buffer.concat(Array(12).fill(input.subarray(frameWords * 4, frameWords * 8)))
    const native = () => {
      const bytes = execFileSync("./rend", ["render", name], { input: batch, maxBuffer: size * 12 + 1024 })
      assert.equal(bytes.length, size * 12)
    }
    const reference = () => { for (let i = 0; i < 12; i++) paint(frames[1]) }
    const child = spawn("./rend", stream, { stdio: ["pipe", "pipe", "inherit"] })
    const closed = once(child, "close")
    const varied = Array.from({ length: 12 }, (_, i) => everything(width, height, i * 37))
    const varying = Buffer.alloc(1 + 12 * frameWords * 4)
    varying[0] = 12
    varied.forEach((frame, i) => Buffer.from(frame.buffer).copy(varying, 1 + i * frameWords * 4))
    let request = Buffer.concat([Buffer.of(12), batch])
    let pixels = Buffer.allocUnsafe(size * 12)
    const resident = () => new Promise((resolve, reject) => {
      let offset = 0
      function receive(chunk) {
        offset += chunk.copy(pixels, offset)
        if (offset === pixels.length) {
          child.stdout.off("data", receive)
          child.off("close", reject)
          resolve()
        }
      }
      child.once("close", reject)
      child.stdout.on("data", receive)
      child.stdin.write(request)
    })
    const timings = { native: [], reference: [], resident: [] }
    for (let i = 0; i < 8; i++) {
      for (const run of i % 2 ? [reference, resident, native] : [native, resident, reference]) {
        const start = performance.now()
        await run()
        if (i) timings[run.name].push(performance.now() - start)
      }
    }
    request = varying
    const changing = { blood: [], wasm: [] }
    for (let i = 0; i < 8; i++) {
      const start = performance.now()
      await resident()
      const middle = performance.now()
      for (const frame of varied) paint(frame)
      if (i) {
        changing.wasm.push(performance.now() - middle)
        changing.blood.push(middle - start)
      }
    }
    for (const [i, frame] of varied.entries()) {
      assert.ok(pixels.subarray(i * size, (i + 1) * size).equals(await paint(frame)), `${name} changing frame ${i}`)
    }
    pixels = Buffer.allocUnsafe(size)
    const single = { blood: [], wasm: [] }
    for (let i = 0; i < 24; i++) {
      const n = i % varied.length, at = 1 + n * frameWords * 4
      request = Buffer.concat([Buffer.of(1), varying.subarray(at, at + frameWords * 4)])
      const start = performance.now()
      await resident()
      const middle = performance.now()
      const reference = paint(varied[n])
      const end = performance.now()
      assert.ok(pixels.equals(reference), `${name} single frame ${n}`)
      if (i >= varied.length) {
        single.blood.push(middle - start)
        single.wasm.push(end - middle)
      }
    }
    child.stdin.end()
    assert.equal((await closed)[0], 0)
    for (const [method, times] of Object.entries(single)) {
      times.sort((a, b) => a - b)
      console.log(`${name} single frame ${method} median ${((times[5] + times[6]) / 2).toFixed(2)} ms`)
    }
    for (const [method, times] of Object.entries(changing)) {
      console.log(`${name} changing frames ${method} median ${times.sort((a, b) => a - b)[3].toFixed(1)} ms`)
    }
    for (const [method, times] of Object.entries(timings)) {
      times.sort((a, b) => a - b)
      console.log(`${name} ${method}, 12 frames in ms, median ${times[3].toFixed(1)}, range ${times[0].toFixed(1)}–${times[6].toFixed(1)}`)
    }
  }
  console.log(`${name} matched the Wasm shader reference on all ${frames.length * width * height} pixels`)
}

// A same-length edit in the same directory must invalidate the measured
// executable, even without a change to the game rules or manifest.
try {
  const project = moth(undefined, { width: 481, height: 273, renderer: "stage", presentation: { fragment: ["@engine/shaders/draw.frag", "own.frag"] } })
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
