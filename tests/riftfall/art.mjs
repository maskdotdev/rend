// Checks the WAV sources and the formats the art packer refuses.
// Usage: node --test tests/riftfall/art.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { recordings, wavSamples } from "../../examples/riftfall/art.mjs"

const wav = readFileSync(recordings[0])

test("every recording is a supported WAV", () => {
  assert.equal(recordings.length, 12)
  for (const path of recordings) {
    const file = readFileSync(path)
    assert.ok(wavSamples(file).equals(file.subarray(44)), path)
  }
})

test("other formats, damaged headers and bad lengths are refused", () => {
  // One changed byte in any header field must be caught.
  for (let at = 0; at < 44; at++) {
    const bad = Buffer.from(wav)
    bad[at] ^= 1
    assert.throws(() => wavSamples(bad), /plain mono/, "header byte " + at)
  }
  for (const size of [0, 43, 44, 45, wav.length - 1]) {
    assert.throws(() => wavSamples(wav.subarray(0, size)), /two seconds/, size + " bytes")
  }
  assert.throws(() => wavSamples(wav.subarray(0, wav.length - 2)), /plain mono/)
  assert.throws(() => wavSamples(Buffer.concat([wav, Buffer.alloc(2)])), /plain mono/)

  // Consistent lengths isolate the two-second limit from the header check.
  const long = Buffer.concat([wav.subarray(0, 44), Buffer.alloc(88200)])
  long.writeUInt32LE(88236, 4)
  long.writeUInt32LE(88200, 40)
  assert.equal(wavSamples(long).length, 88200)
  const over = Buffer.concat([long, Buffer.alloc(2)])
  over.writeUInt32LE(88238, 4)
  over.writeUInt32LE(88202, 40)
  assert.throws(() => wavSamples(over), /two seconds/)
})
