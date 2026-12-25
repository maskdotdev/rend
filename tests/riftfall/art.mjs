// Checks the packed Riftfall art and the WAV formats the packer refuses.
// Usage: node --test tests/riftfall/art.mjs
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { artInputs, pack, wavSamples } from "../../tools/art/pack.mjs"
import { project, root } from "../../tools/riftfall/build.mjs"

const canvas = existsSync(join(root, "tools/art/node_modules/@napi-rs/canvas"))
const recordings = artInputs(project).filter(path => path.endsWith(".wav"))
const wav = readFileSync(recordings[0])

test("the packed art and its size report are unchanged", { skip: !canvas && "needs npm ci --prefix tools/art" }, async () => {
  const { bytes, report } = await pack(project)
  assert.deepEqual(report, {
    rooms: { bytes: 520844, compressed: 516975 },
    fightersAndItems: { bytes: 625748, compressed: 125585 },
    type: { bytes: 103032, compressed: 21505 },
    effects: { bytes: 192548, compressed: 74408 },
  })
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "f998d75aec4a556055fe532832f4905888fa1957bd318c2f09eff667271d74ba")
})

test("every recording is a supported WAV", () => {
  assert.equal(recordings.length, 12)
  for (const path of recordings) {
    const file = readFileSync(path)
    assert.ok(wavSamples(file, 22050).equals(file.subarray(44)), path)
  }
})

test("other formats, damaged headers and bad lengths are refused", () => {
  const samples = wav => wavSamples(wav, 22050)
  // One changed byte in any header field must be caught.
  for (let at = 0; at < 44; at++) {
    const bad = Buffer.from(wav)
    bad[at] ^= 1
    assert.throws(() => samples(bad), /plain mono/, "header byte " + at)
  }
  for (const size of [0, 43, 44, 45, wav.length - 1]) {
    assert.throws(() => samples(wav.subarray(0, size)), /two seconds/, size + " bytes")
  }
  assert.throws(() => samples(wav.subarray(0, wav.length - 2)), /plain mono/)
  assert.throws(() => samples(Buffer.concat([wav, Buffer.alloc(2)])), /plain mono/)
  assert.throws(() => wavSamples(wav, 44100), /44100 Hz/)

  // Consistent lengths isolate the two-second limit from the header check.
  const long = Buffer.concat([wav.subarray(0, 44), Buffer.alloc(88200)])
  long.writeUInt32LE(88236, 4)
  long.writeUInt32LE(88200, 40)
  assert.equal(samples(long).length, 88200)
  const over = Buffer.concat([long, Buffer.alloc(2)])
  over.writeUInt32LE(88238, 4)
  over.writeUInt32LE(88202, 40)
  assert.throws(() => samples(over), /two seconds/)
})
