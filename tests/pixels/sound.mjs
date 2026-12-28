// node --test tests/pixels/sound.mjs
// The player of sounds with an audio context that only writes down what starts.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createSound, recordings } from "../../platform/web/sound.mjs"

const started = [], value = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} })
const node = more => ({ connect: next => next, ...more })
globalThis.document = { hidden: false }
globalThis.AudioContext = class {
  currentTime = 0; sampleRate = 8; destination = node()
  async resume() {} async suspend() {} async close() {}
  createDynamicsCompressor() { return node() }
  createGain() { return node({ gain: value() }) }
  createBuffer() { return { getChannelData: () => new Float32Array(8) } }
  createBufferSource() { const it = node({ playbackRate: value(), start: at => started.push([it.buffer, at]) }); return it }
  async decodeAudioData(bytes) { return bytes }
}

test("takes of one cue play in turn, each cue on its own", async () => {
  const cues = { 1: { sound: ["a", "b", "c"] }, 2: [{ sound: "d" }, { sound: ["e", "f"], after: 0.5 }] }
  assert.deepEqual(recordings(cues), ["a", "b", "c", "d", "e", "f"])
  const sound = createSound({ cues, load: async name => name })
  sound.play(1)
  assert.deepEqual(started, [], "silent until a gesture turned it on")
  await sound.toggle()
  for (const id of [1, 1, 2, 1, 1, 2, 2, 9]) sound.play(id)
  assert.deepEqual(started.map(([name]) => name).join(""), "abdecadfde")
  assert.equal(started[3][1], 0.5)
})

test("waves and noise are ready before the game needs them", async () => {
  const waves = [], made = []
  const { createOscillator, createBuffer } = AudioContext.prototype
  AudioContext.prototype.createOscillator = () => ({ set type(wave) { waves.push(wave) } })
  AudioContext.prototype.createBuffer = (...size) => { made.push(size); return { getChannelData: () => new Float32Array(8) } }
  try {
    const cues = { 1: { tone: [440] }, 2: [{ tone: [880], wave: "triangle" }, { tone: [990], wave: "triangle" }, { sound: "a" }] }
    await createSound({ cues, load: async name => name }).toggle()
    assert.deepEqual([waves, made.length], [["sine", "triangle"], 0])
    await createSound({ cues: { 1: { noise: [4000, 300] } }, load: async name => name }).toggle()
    assert.deepEqual([waves.length, made.length], [2, 1])
    await createSound({ cues: { 1: { sound: "a" } }, load: async name => name }).toggle()
    assert.deepEqual([waves.length, made.length], [2, 1], "a game with recordings alone makes nothing")
  } finally { Object.assign(AudioContext.prototype, { createOscillator, createBuffer }) }
})
