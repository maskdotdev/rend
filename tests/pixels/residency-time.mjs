// node tests/pixels/residency-time.mjs
// Isolate BC3 work after downsampling. No fetch, image decode or driver calls.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripModule } from "../../tools/pixels/build.mjs"

const { instance:{ exports:api } } = await WebAssembly.instantiate(readFileSync(await stripModule(true,true,true)))
const width = 2048, rows = 128, words = width*rows*85/64
const at = api.blood_alloc(words*4,16), pixels = new Uint32Array(api.memory.buffer,at,words)
for (let i=0; i<width*rows; i++) pixels[i] = Math.imul(i,0x9e3779b9)
assert.equal(api.convert(at,words,width,rows,0),1)
const source = pixels.slice()
const samples = [[],[],[],[]]
const sizes = [5570560,5505024,1310720,262144]
for (let pass=0; pass<18; pass++) for (let t=0; t<4; t++) {
  const i = (pass+t)%4
  let ms = 0, total = 0
  for (let row=0; row<width; row+=rows) {
    pixels.set(source)
    const start = performance.now()
    total += i === 0 ? api.blocks(at,words,width,rows,0,1) : api.rend_detail(at,words,width,rows,0,1,i-1)
    ms += performance.now()-start
  }
  assert.equal(total,sizes[i])
  if (pass>=3) samples[i].push(ms)
}
for (const [i,label] of ["all","0–2","1–2","2"].entries()) {
  const sorted = samples[i].sort((a,b) => a-b)
  console.log(label, sizes[i], "bytes, median", sorted[7].toFixed(3), "ms, worst", sorted.at(-1).toFixed(3), "ms")
}
