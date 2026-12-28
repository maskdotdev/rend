// The two players use the same Blood policy, outside the game module.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { streamModule, stripModule } from "../../tools/pixels/build.mjs"

async function planner(path) {
  const { instance: { exports: api } } = await WebAssembly.instantiate(readFileSync(await path))
  const at = api.blood_alloc(512, 16)
  const state = new Uint32Array(api.memory.buffer, at, 128)
  return (files, { limit=64, screen=1920*1080, pressure=0, blocks=1, hint=0, area=0xc0400000 } = {}) => {
    state.set([files.length,limit,screen,pressure,blocks,hint])
    files.forEach((file,i) => state.set([file,area],8+i*4))
    const guess = api.rend_residency(at,128)
    return { guess, budget:state[6], bytes:state[7], bases:files.map((_,i) => state[10+i*4]) }
  }
}

for (const [name, build] of [
  ["portable", () => streamModule("scalar",true,true,true)],
  ["web", () => stripModule(true,true,true)],
]) {
  const path = await build()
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
