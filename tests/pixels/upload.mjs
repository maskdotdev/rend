// Feed identical presentation telemetry into the portable decoder and
// the browser build. No timer, game input or GPU needed for policy tests.
import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { root, wasm, streamModule } from "../../tools/pixels/build.mjs"
import { opened, packPackets } from "../../tools/pixels/packet-art.mjs"
import { yieldDetail } from "../../platform/web/pictures.mjs"

const {instance:{exports:api}} = await WebAssembly.instantiate(readFileSync(await streamModule("scalar",true,true,true)))
const step = api.rend_upload
const unit = 65536
test("a page bitmap yields to the preview without waiting on a replay forever", async t => {
  const wait = api.rend_detail_wait
  const slot = { place: 1, ticket: 7 }, wanted = new Uint32Array([0, 0x80000001])
  const frames = []
  const original = globalThis.requestAnimationFrame
  t.after(() => {
    if (original) globalThis.requestAnimationFrame = original
    else delete globalThis.requestAnimationFrame
  })
  globalThis.requestAnimationFrame = callback => frames.push(callback)
  const refresh = async () => {
    assert.equal(frames.length, 1)
    frames.shift()(0)
    await Promise.resolve()
  }
  const first = yieldDetail(wait,slot,7,wanted)
  wanted[1] = 1 // The normal game loop recorded the arrival this refresh.
  await refresh()
  await refresh()
  assert.equal(await first, true)
  wanted[1] = 0x80000002
  const blocked = yieldDetail(wait,slot,7,wanted)
  for (let i=0; i<3; i++) await refresh()
  assert.equal(await blocked, true)
  const cancelled = yieldDetail(wait,slot,7,wanted)
  slot.ticket++
  await refresh()
  assert.equal(await cancelled, false)
  assert.equal(frames.length, 0)
})
test("an expensive submit backs off immediately and short tails never earn a larger grant", () => {
  let state = step(0,0,0,0,1)
  assert.equal(state&31,16)
  state = step(state,unit*8,4000,16667,1)
  assert.equal(state&31,2)
  for (let i=0;i<20;i++) state = step(state,500,3,16667,1)
  assert.equal(state&31,2)
  state = step(state,unit,9000,16667,1)
  assert.equal(state&31,1)
  for (let i=0;i<3;i++) state = step(state,unit,200,16667,1)
  assert.equal(state&31,1)
  state = step(state,unit,200,16667,1)
  assert.equal(state&31,2)
  for (let i=0;i<100;i++) state = step(state,(state&31)*unit,200,16667,1)
  assert.equal(state&31,16)
})
test("a missed frame backs off, idle gaps and steady 30/60/120 Hz do not", () => {
  for (const gap of [33333,16667,8333]) for (const kind of [0,1]) {
    const cap = kind ? 16 : 4
    let state = 0
    for (let i=0;i<100;i++) state = step(state,cap*unit,300,gap,kind)
    assert.equal(state&31,cap)
    state = step(state,unit,200,500000,kind)
    assert.equal(state&31,cap)
    state = step(state,unit,200,gap*2,kind)
    assert.equal(state&31,cap/2)
    assert.equal(step(state,unit,0xffffffff,0,kind)&31,1)
  }
})
test("the default stream ships without the optional scheduler", async () => {
  const module = await WebAssembly.compile(readFileSync(await streamModule("scalar",true,true)))
  assert(!WebAssembly.Module.exports(module).some(e=>["rend_upload","rend_detail_wait"].includes(e.name)))
})

test("the exported browser presenter and standalone scalar decoder choose identical grants", async t => {
  mkdirSync(join(root,".rend/qa"),{recursive:true})
  const dir = mkdtempSync(join(root,".rend/qa/upload-")), home = join(dir,"walk")
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  cpSync(join(root,"tests/games/walk"),home,{recursive:true})
  const manifest = join(home,"export.json"), config = JSON.parse(readFileSync(manifest))
  Object.assign(config.pictures,{blocks:true,bake:true,mipFirst:true,residencyMiB:8})
  writeFileSync(manifest,JSON.stringify(config))
  const project = readGame(home)
  const {instance:{exports:game}} = await WebAssembly.instantiate(readFileSync(await wasm(project)))
  // Derive the defaults from the real packer. The WebGL shortcut must
  // never accept a partial match, even with the same size and PNG header.
  const {atlas, lake} = opened(packPackets(project, undefined, undefined, dir))
  for (const [file, side] of [[atlas[0],8],[lake,1]]) {
    const ptr = game.blood_alloc(file.length+1,16)
    const bytes = new Uint8Array(game.memory.buffer,ptr,file.length)
    bytes.set(file)
    assert.equal(game.rend_black_page(ptr,file.length),side)
    assert.equal(game.rend_black_page(ptr,file.length-1),0)
    assert.equal(game.rend_black_page(ptr,file.length+1),0)
    for (let i=0; i<file.length; i++) {
      bytes[i] ^= 1
      assert.equal(game.rend_black_page(ptr,file.length),0)
      bytes[i] ^= 1
    }
  }
  for (const pending of [0,1]) for (const frames of [0,1,2,3,0xffffffff]) {
    assert.equal(game.rend_detail_wait(pending,frames),api.rend_detail_wait(pending,frames))
  }
  for (const kind of [0,1]) {
    let state = 0
    for (let i=0; i<1000; i++) {
      const args = [state,(i%16+1)*unit,i%59===0 ? 3000 : i%600,i%47===0 ? 40000 : 16667,kind]
      state = step(...args)
      assert.equal(game.rend_upload(...args),state)
      assert((state&31)>=1 && (state&31)<=(kind ? 16 : 4))
    }
  }
})
