// The two presenters use the same Blood policy, outside the game world.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test, after } from "node:test"
import { adaptiveWalk } from "./adaptive-walk.mjs"
import { streamModule, stripModule, wasm } from "../../tools/pixels/build.mjs"
import { Host, account, textureBytes } from "./why.mjs"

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

// What a player does, on the presenter's clock and with the exact bytes of
// every texture. A 2048 page in blocks takes 5.6 MB, then 1.4 MB, 328 and 66 kB.
async function host(change) {
  const { instance:{ exports } } = await WebAssembly.instantiate(readFileSync(portable))
  const made = new Host(exports)
  Object.assign(made.set,change)
  return made
}
const PAGE = [0,1,2,3].map(base => textureBytes(0xc0400000,base,true))

test("looking into the next room and leaving again loads nothing twice", async () => {
  for (const limit of [4,6,8,64]) {
    const h = await host({ limit })
    h.go([1,0])
    h.wait(3000)
    h.go([1,2])
    h.wait(700)
    const { moved } = h
    for (let i=0; i<8; i++) { h.go([1,i%2 ? 2 : 0]); h.wait(700) }
    assert.equal(h.moved-moved,0,limit+" MiB: "+JSON.stringify(h.log))
    // Whoever stays gets everything that fits, after 0.8 seconds.
    h.go([1,0])
    h.wait(799)
    const before = h.bases
    h.wait(1)
    // Alone the page fits in full from 6 MiB, next to another from 8.
    assert.deepEqual([before[0],h.bases[0]],{ 4:[1,1], 6:[1,0], 8:[0,0], 64:[0,0] }[limit])
    if (limit === 6) assert.equal(h.log.at(-1).reason,"stayed long enough")
    assert.equal(h.plan[129],0)
  }
})

test("a page that moves to another place keeps its texture", async () => {
  const h = await host({ limit:12 })
  h.go([1,2])
  h.wait(5000)
  const { moved } = h
  assert.deepEqual(h.go([2,3]).map(l => [l.file,l.reason]),[[2,"kept texture"],[3,"new page"]])
  assert.equal(h.moved-moved,PAGE[h.bases[1]])
  // With less room the first place is the sharp one. The page starts with
  // what it has and does not wait.
  const less = await host({ limit:8 })
  less.go([1,2])
  less.wait(5000)
  assert.deepEqual(less.bases,[0,1])
  assert.deepEqual(less.go([2,3]).map(l => [l.file,l.from,l.to,l.reason]),[[2,1,0,"moved here"],[3,null,1,"new page"]])
  // Twice the same file is two textures, and one spare serves one place.
  h.go([0,0])
  assert.deepEqual(h.go([3,3]).map(l => l.reason),["kept texture","new page"])
})

test("running past pages loads previews and stopping sharpens within 0.2 seconds", async () => {
  const h = await host({ limit:8 })
  h.go([1,2])
  h.wait(5000)
  const { moved, now } = h
  for (let i=0; i<12; i++) { h.go([3+2*i,4+2*i]); h.wait(50) }
  // Nobody can know that the first two will leave at once.
  assert.equal(h.moved-moved,PAGE[0]+PAGE[1]+22*PAGE[3])
  h.wait(200)
  assert.deepEqual(h.bases,[0,1])
  assert(h.log.at(-1).at-now <= 11*50+200)
  assert.equal(h.log.at(-1).reason,"stopped running")
})

// Glances into the next room, each long enough to load it and too short to need it.
const restless = h => {
  h.go([1,0])
  h.wait(3000)
  for (let i=0; i<4; i++) { h.go([1,2]); h.wait(300); h.go([1,0]); h.wait(h.plan[131]+100) }
  assert(h.plan[131] > 800,"the walk did not make the policy careful")
}

test("a preview that comes back into view sharpens after 0.2 seconds, however careful the policy has become", async () => {
  const h = await host({ limit:6 })
  restless(h)
  for (const files of [[3,4],[5,6],[4,3],[6,5]]) { h.go(files); h.wait(50) }
  assert(h.bases.includes(3))
  h.wait(200)
  assert(!h.bases.includes(3),JSON.stringify(h.log.slice(-8)))
  assert.equal(h.log.at(-1).reason,"stopped running")
  // Somebody who does not run sees the page in full at once.
  h.go([7,0])
  for (const files of [[8,9],[10,11]]) { h.wait(50); h.go(files) }
  h.wait(5000)
  const kept = h.spares.find(s => s.base === 3)
  assert(kept)
  h.go([kept.file,0])
  assert(h.bases[0] < 3)
})

test("the first relief from pressure does not wait for what was walked past before", async () => {
  const h = await host({ limit:6 })
  restless(h)
  h.wait(7000)
  assert.deepEqual(h.bases,[0,null])
  h.go([1,0],{ pressure:1 })
  assert(h.bases[0] > 0)
  h.wait(600)
  h.go([1,0],{ pressure:0 })
  assert.deepEqual(h.bases,[0,null])
  assert.equal(h.log.at(-1).reason,"pressure ended")
})

test("a display that wobbles around a threshold keeps the texture and a lasting change does not", async () => {
  const h = await host({ limit:8, screen:1000*700 })
  h.go([1])
  h.wait(3000)
  assert.deepEqual(h.bases,[0])
  const { loads } = h
  for (let i=0; i<40; i++) { h.go([1],{ screen:1000*(i%2 ? 700 : 200) }); h.wait(150) }
  assert.equal(h.loads,loads)
  h.go([1],{ screen:1000*200 })
  h.wait(799)
  assert.deepEqual(h.bases,[0])
  h.wait(1)
  assert.deepEqual(h.bases,[1])
  assert.equal(h.log.at(-1).reason,"smaller display or budget")
  // The author's own limit is never put off.
  const small = await host({ limit:8 })
  small.go([1])
  small.go([1],{ limit:4 })
  assert.deepEqual(small.bases,[1])
})

test("pressure is answered in the same call to the byte and repeated relief waits longer each time", async () => {
  const h = await host({ limit:12 })
  h.go([1,2])
  h.wait(3000)
  h.go([1,3])
  h.wait(300)
  assert.equal(h.spares.length,0,"two full pages leave no room for a third")
  h.go([1,2],{ pressure:1 })
  const all = account(h.plan)
  assert.equal(all.budget,3*2**20)
  assert.equal(all.resident,2*PAGE[1])
  assert.deepEqual([all.overlap,all.spares,h.spares.length,h.guess],[0,0,0,0])
  assert.deepEqual(h.log.slice(-2).map(l => l.reason),["memory pressure","new page"])
  h.wait(500)
  h.go([1,2],{ pressure:0 })
  assert.deepEqual(h.bases,[0,0])
  assert.equal(h.log.at(-1).reason,"pressure ended")
  // A machine at its limit takes the detail away again. Do not hurry.
  const waits = []
  for (let i=0; i<6; i++) {
    h.wait(300)
    h.go([1,2],{ pressure:1 })
    assert(account(h.plan).resident <= 3*2**20)
    h.wait(300)
    h.go([1,2],{ pressure:0 })
    const from = h.now
    while (h.bases[0]) h.wait(h.plan[129])
    waits.push(h.now-from)
  }
  assert.deepEqual(waits,[1600,3200,6400,6400,6400,6400])
  h.wait(17000)
  h.go([1,2],{ pressure:1 })
  h.wait(300)
  h.go([1,2],{ pressure:0 })
  assert.deepEqual(h.bases,[0,0],"a quiet quarter of a minute forgives")
})

test("a wrong prediction changes no texture", async () => {
  const [plain,wrong] = [await host({ limit:8 }),await host({ limit:8 })]
  for (const h of [plain,wrong]) for (const [files,hint] of [[[1],9],[[2],0],[[1],9],[[3],9]]) {
    h.go(files,{ hint:h === wrong ? hint : 0 })
    h.wait(1000)
  }
  assert(wrong.guess && !plain.guess)
  assert.deepEqual(wrong.log,plain.log)
})

test("ten thousand random changes never pass a limit and always come to rest at the stateless target", async () => {
  let seed = 7
  const pick = n => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) % n
  const areas = file => [0x40000,0xc0400000,0x80100000,0xc0100000][file%4]
  for (const limit of [1,4,6,8,64]) {
    const h = await host({ limit }), start = performance.now()
    h.areas = areas
    for (let i=0; i<2000; i++) {
      const files = h.files.length && pick(3) ? h.files : Array.from({length:4},() => pick(3) ? 1+pick(9) : 0)
      h.go(files,{ pressure:+!pick(6), screen:pick(2) ? 1920*1080 : pick(3000000), blocks:+!!pick(20) })
      const { budget, resident, overlap, spares } = account(h.plan), { blocks, pressure } = h.set
      const own = files.reduce((sum,file,n) => sum+(file ? textureBytes(areas(file),h.bases[n],blocks) : 0),0)
      assert.equal(resident,own)
      assert.equal(spares,h.spares.reduce((sum,s) => sum+textureBytes(areas(s.file),s.base,blocks),0))
      if (overlap+spares) assert(resident+overlap+spares <= limit*2**20)
      if (pressure) assert.equal(overlap+spares,0)
      const least = files.every((file,n) => !file || !(areas(file) >>> 31) || h.bases[n] === 3)
      // Only a shrinking display may keep more, never over the limit and never without a date.
      if (!least && resident > budget) assert(resident <= limit*2**20 && h.plan[129] > 0 && !pressure)
      if (!pick(3)) h.wait(pick(3000))
    }
    h.wait(7000)
    assert.equal(h.plan[129],0)
    const fresh = await host(h.set)
    fresh.areas = areas
    fresh.go(h.files)
    assert.deepEqual(h.bases,fresh.bases)
    assert(performance.now()-start < 5000)
  }
})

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
