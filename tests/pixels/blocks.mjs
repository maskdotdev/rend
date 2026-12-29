// Independently read the hardware formats and compare the exact bytes
// of native-sized bands with the aligned worker kernel.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { stripModule, streamModule } from "../../tools/pixels/build.mjs"

async function kernel(file) {
  const { instance: { exports: api } } = await WebAssembly.instantiate(readFileSync(file))
  api.__wasm_call_ctors?.()
  return api
}
const worker = await kernel(await stripModule(true))
const native = await kernel(await streamModule("scalar", true))
const capacity = 4096 * 64 * 85 / 64 + 4608
const a = worker.blood_alloc(capacity * 4, 16), b = native.blood_alloc(capacity * 4, 16)

function decode(bytes, offset, x, y, format) {
  const p = bytes.subarray(offset, offset + 16)
  if (format === 1) {
    const index = 4*y+x
    const k = Number(p.readBigUInt64LE() >> BigInt(16 + 3*index) & 7n)
    const alpha = k < 2 ? p[k] : Math.round(((8-k)*p[0]+(k-1)*p[1])/7)
    const rgb = v => [Math.round((v>>11)*255/31), Math.round((v>>5&63)*255/63), Math.round((v&31)*255/31)]
    const c = rgb(p.readUInt16LE(8)), d = rgb(p.readUInt16LE(10))
    const s = p.readUInt32LE(12) >>> (2*index) & 3
    return [...c.map((v,i) => Math.round(v + (d[i]-v)*[0,1,1/3,2/3][s])), alpha]
  }
  if (format === 3) {
    assert.equal(p.readUInt32LE() & 0x1ffff, 0x18042)
    const q = p.readUInt32LE(12) >>> (30 - 2*(y*4+x)) & 3
    const w = [0,43,21,64][q]
    return [2,4,6,8].map(i => {
      const a = p.readUInt16LE(i) >> 1 & 255, b = p.readUInt16LE(i+1) >> 1 & 255
      return ((a*(64-w)+b*w)*257+32) >> 14
    })
  }
  const index = x*4+y
  const clamp = n => Math.max(0,Math.min(255,n))
  const k = Number(p.readBigUInt64BE() >> BigInt(45 - 3*index) & 7n)
  if (p[1]) assert.equal(p[1]&15,11)
  const alpha = clamp(p[0]+(p[1]>>4)*[-2,-5,-7,-10,1,4,6,9][k])
  const right = (p[11]&1 ? y : x) >= 2
  const table = p[11] >> (right ? 2 : 5) & 7
  const inner = [2,5,9,13,18,24,33,47], outer = [8,17,29,42,60,80,106,183]
  const bits = p.readUInt32BE(12) >>> index
  const delta = (bits&1 ? outer : inner)[table]*(bits&65536 ? -1 : 1)
  return [...[8,9,10].map(i=>clamp((right ? p[i]&15 : p[i]>>4)*17+delta)),alpha]
}

function encode(width,height,format,step) {
  const chunks = [[],[],[],[]]
  for (let y = 0; y < height; y += step) {
    const rows = Math.min(step,height-y), n = width*rows/64*85
    const pixels = Buffer.from(worker.memory.buffer,a,4*n)
    for (let i = 0; i < width*rows; i++) {
      const x = i%width, j = y+Math.floor(i/width)
      pixels.writeUInt32LE(((x&255) | ((j*2&255)<<8) | ((x+j&255)<<16) | ((x>>2&255)<<24))>>>0,4*i)
    }
    assert.equal(worker.convert(a,n,width,rows,0),1)
    const at = step%32 ? b : a
    const host = step%32 ? native : worker
    if (host === native) Buffer.from(host.memory.buffer,b,4*n).set(pixels)
    const total = (host.rend_blocks ?? host.blocks)(at,host===native ? capacity : n,width,rows,y,format)
    let size = 0
    for (let l=0;l<4;l++) {
      const bytes = (width>>l)*(((y+rows)>>l&~3)-(y>>l&~3))
      chunks[l].push(Buffer.from(new Uint8Array(host.memory.buffer,at+size,bytes)))
      size += bytes
    }
    assert.equal(total,size)
  }
  return Buffer.concat(chunks.flat())
}
test("no encoder in a default stream",async()=>{
  assert.equal((await kernel(await stripModule())).blocks,undefined)
  assert.equal((await kernel(await streamModule())).rend_blocks,undefined)
  assert.equal(worker.blocks(a,capacity,520,32,0,1),0)
  assert.equal(worker.blocks(a,capacity,32,32,0,0),0)
  assert.equal(worker.blocks(a,340,32,8,0,1),0)
})
for (const format of [1,2,3]) test(["","BC3","ETC2 RGBA","ASTC 4x4"][format],()=>{
  for (const width of [32,512,4096]) {
    const ref=encode(width,64,format,64)
    assert.equal(ref.length,width*85)
    for (const step of [8,16,24,40]) assert.ok(encode(width,64,format,step).equals(ref), "strip height "+step)
    let error = 0, worst = 0
    for (let y=0;y<64;y++) for (let x=0;x<Math.min(240,width);x++) {
      const offset = (Math.floor(y/4)*(width/4)+Math.floor(x/4))*16
      const got = decode(ref,offset,x%4,y%4,format)
      const alpha = x>>2
      for (const [i,v] of [x,2*y,(x+y)&255].entries()) {
        const diff = Math.abs(got[i]-Math.round(v*alpha/255))
        error+=diff
        worst=Math.max(worst,diff)
      }
      assert.equal(got[3],alpha)
    }
    assert.ok(error/(Math.min(width,240)*64*3)<6)
    assert.ok(worst<=64)
  }
})
test("alpha ramps use all selector lanes and empty blocks remain transparent black",()=>{
  for (const format of [1,2]) {
    const raw=Buffer.from(worker.memory.buffer,a,32*32/64*85*4)
    raw.fill(0)
    for(let i=0;i<16;i++) raw[4*((i>>2)*32+(i&3))+3]=i*17
    assert.equal(worker.blocks(a,raw.length/4,32,32,0,format),1360)
    for(let i=0;i<16;i++) {
      assert.ok(Math.abs(decode(raw,0,i&3,i>>2,format)[3]-i*17)<=22)
      assert.deepEqual(decode(raw,16,i&3,i>>2,format),[0,0,0,0])
    }
  }
})
test("transparent pixels between saturated colors stay transparent black in mixed blocks", () => {
  for (const format of [1, 2, 3]) {
    const raw = Buffer.from(worker.memory.buffer, a, 32*32/64*85*4)
    raw.fill(0)
    for (let block = 0; block < 64; block++) {
      for (let i = 0; i < 16; i++) {
        const x = block%8*4 + i%4, y = (block>>3)*4 + (i>>2)
        const alpha = block < 32 ? 255 : (block-31)*7
        if (i !== block%16) raw.set([i%2 ? alpha : 0, i%2 ? 0 : alpha, alpha, alpha], 4*(y*32+x))
      }
    }
    assert.equal(worker.blocks(a,raw.length/4,32,32,0,format),1360)
    for (let block = 0; block < 64; block++) {
      assert.deepEqual(decode(raw,block*16,block%4,(block>>2)%4,format),[0,0,0,0])
    }
  }
})
test("ASTC direct RGBA uses reversed weight pairs and a full 8-bit endpoint range", () => {
  const raw = Buffer.from(worker.memory.buffer,a,32*32/64*85*4)
  for (let i = 0; i < 32*32; i++) raw.writeUInt32LE([0xff000000,0xff555555,0xffaaaaaa,0xffffffff][i%4],i*4)
  assert.equal(worker.blocks(a,raw.length/4,32,32,0,3),1360)
  assert.equal(raw.subarray(0,16).toString("hex"),"428001fe01fe01feffff010027272727")
})
