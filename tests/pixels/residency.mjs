// The two presenters use the same Blood policy, outside the game world.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test, after } from "node:test"
import { adaptiveWalk } from "./adaptive-walk.mjs"
import { streamModule, stripModule, wasm } from "../../tools/pixels/build.mjs"

async function planner(path) {
  const { instance: { exports: api } } = await WebAssembly.instantiate(readFileSync(await path))
  const at = api.blood_alloc(640, 16)
  const state = new Uint32Array(api.memory.buffer, at, 160)
  let clock = 0
  return (files, { limit=64, screen=1920*1080, pressure=0, blocks=1, hint=0, area=0xc0400000 } = {}) => {
    state.set([files.length,limit,screen,pressure,blocks,hint])
    files.forEach((file,i) => state.set([file,area],8+i*4))
    // Far enough apart that nothing is still waiting to sharpen.
    state[128] = clock += 20000
    const guess = api.rend_residency(at,160)
    state[128] = clock += 7000
    state[5] = 0
    api.rend_residency(at,160)
    return { guess, budget:state[6], bytes:state[7], bases:files.map((_,i) => state[10+i*4]) }
  }
}

const browser = await wasm(adaptiveWalk({after}).project)
const portable = await streamModule("scalar",true,true,true)
const decoder = await stripModule(true,true,true)

test("the web presenter alone schedules residency and agrees with every portable history word", async () => {
  const worker = new WebAssembly.Module(readFileSync(decoder))
  assert(!WebAssembly.Module.exports(worker).some(e => e.name === "rend_residency"))
  const plans = await Promise.all([portable,browser].map(async file => {
    const { instance:{ exports:api } } = await WebAssembly.instantiate(readFileSync(file))
    const at = api.blood_alloc(640,16)
    const words = new Uint32Array(api.memory.buffer, at, 160)
    words.fill(0)
    return { words, run:() => api.rend_residency(at,160) }
  }))
  let seed = 42
  let now = 0
  const pick = n => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) % n
  for (let i = 0; i < 4096; ++i) {
    const header = [13,1+pick(512),pick(33554433),+!pick(10),+!pick(5),pick(35)]
    now += pick(4) ? pick(3000) : 20000
    const spares = Array.from({length:pick(6)}, () => { const file = pick(33)+1; return [file,[0x40000,0xc0400000,0x80100000,0xc0100000][file%4],pick(4)] })
    for (const {words} of plans) {
      words.set(header)
      words[128] = now
      words[134] = spares.length
      spares.forEach((spare,n) => words.set(spare,140+4*n))
    }
    for (let place = 0; place < 13; place++) {
      const file = pick(3) ? pick(33)+1 : 0
      const area = file ? [0x40000,0xc0400000,0x80100000,0xc0100000][file%4] : 0
      for (const {words} of plans) words.set([file,area],8+4*place)
    }
    assert.equal(plans[0].run(),plans[1].run())
    assert.deepEqual(plans[0].words,plans[1].words)
  }
})

for (const [name, path] of [["portable",portable],["web",browser]]) {
  test(name+" pays for complete physical chains, reducing detail on pressure and restoring it", async () => {
    const plan = await planner(path)
    const m = 1 << 20
    assert.deepEqual(plan([1,2],{limit:12}), {guess:0,budget:12*m,bytes:11141120,bases:[0,0]})
    assert.deepEqual(plan([1,2],{limit:12,pressure:1}),{guess:0,budget:3*m,bytes:2752512,bases:[1,1]})
    assert.deepEqual(plan([1,2],{limit:1}).bases,[2,2])
    assert.deepEqual(plan([1],{limit:1,pressure:1}).bases,[3])
    assert.deepEqual(plan([1],{screen:320*240}).bases,[1])
    assert.deepEqual(plan([1],{blocks:0,limit:6}).bases,[1])
    assert.deepEqual(plan([1],{limit:6}).bases,[0])
    assert.equal(plan([1],{area:128*64}).bytes,43520)
    const pinned = plan([1,2],{area:0xc1000000, limit:1,blocks:0})
    assert.equal(pinned.bytes,2*m)
    assert.deepEqual(pinned.bases,[3,3])
  })
  test(name+" learns repeated changes only and suppresses predictions under pressure", async () => {
    const plan = await planner(path)
    assert.equal(plan([1],{hint:8}).guess,8)
    for (let i=0;i<30;i++) assert.equal(plan([1]).guess,0)
    assert.equal(plan([2]).guess,0)
    assert.equal(plan([1]).guess,0)
    assert.equal(plan([2]).guess,0)
    assert.equal(plan([1],{hint:8}).guess,2)
    assert.equal(plan([2],{pressure:1,hint:4}).guess,0)
    assert.equal(plan([2,1]).guess,0)
    assert.equal(plan([3]).guess,0)
    assert.equal(plan([1],{hint:8}).guess,2)
    assert.equal(plan([3]).guess,0)
    assert.equal(plan([1],{hint:8}).guess,8)
  })
}

for (const [name, path] of [["portable",portable],["web",decoder]]) {
  test(name+" compact refinements equal the retained bytes of a full BC3, ETC2 or ASTC encode", async () => {
    const {instance:{exports:api}} = await WebAssembly.instantiate(readFileSync(path))
    const width=128, capacity=width*64*85/64+4608, size=4*capacity
    const full=api.blood_alloc(size,16), part=api.blood_alloc(size,16)
    const blocks=api.rend_blocks ?? api.blocks
    for (const format of [1,2,3]) for (const base of [0,1,2]) {
      for (const step of [8,16,24,32]) for (let y=0; y<96; y+=step) {
        const rows=Math.min(step,96-y)
        const pixels = new Uint32Array(api.memory.buffer,full,width*rows*85/64)
        for (let i=0;i<pixels.length;i++) pixels[i]=Math.imul(1+y*width+i,0x92f71953)
        new Uint32Array(api.memory.buffer,part,pixels.length).set(pixels)
        const lengths = [0,1,2,3].map(l => (width>>l)*(((y+rows)>>l&~3)-(y>>l&~3)))
        const sum = a => a.reduce((n,x) => n+x,0)
        assert.equal(blocks(full,capacity,width,rows,y,format),sum(lengths))
        const n = api.rend_detail(part,capacity,width,rows,y,format,base)
        assert.equal(n,sum(lengths.slice(base,3)))
        assert.deepEqual(new Uint8Array(api.memory.buffer,part,n),
          new Uint8Array(api.memory.buffer,full+sum(lengths.slice(0,base)),n))
      }
    }
  })
}
