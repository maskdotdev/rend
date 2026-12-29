// Activate the stage material in the measured worker. At 1:1 with no
// displacement or tint the frame must be the reference decoder's RGBA.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { frameOf } from "../shade/scenes.mjs"
import { moth, tidy } from "./moth.mjs"

test("native stage samples the exact WebP and rereads it after an edit", () => {
  try {
    const width = 480, height = 270
    const { home, frameWords } = moth(undefined, { width, height, renderer: "stage", presentation: { background: "lake.webp" } })
    mkdirSync(join(home, "assets"))
    writeFileSync(join(home, "assets/material.json"), JSON.stringify({ water: 0, glow: 0, exposure: 1, hue: 0 }))
    const input = Buffer.alloc(frameWords * 4)
    Buffer.from(frameOf(width, height, 0, [{ kind: 2 }]).buffer).copy(input)
    const source = readFileSync("examples/riftfall/assets/chambers/1.webp")
    const draw = bytes => {
      writeFileSync(join(home, "lake.webp"), bytes)
      return execFileSync("./rend", ["render", home], { input, stdio: "pipe", maxBuffer: input.length + width * height * 4 })
    }
    const pixels = draw(source)
    assert.equal(pixels.length, width * height * 4)
    assert.equal(createHash("sha256").update(pixels).digest("hex"), "0afb58397443d45ab88b9596cd835eabbfbd41b297fac2dea785309e302947a8")
    const bad = Buffer.from(source)
    bad[23] = 0
    assert.throws(() => draw(bad), /VP8/)
    assert.ok(draw(source).equals(pixels))
  } finally { tidy() }
})
