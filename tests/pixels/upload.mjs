// Feed identical presentation telemetry into the portable decoder and
// the browser build. No timer, game input or GPU needed for policy tests.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { adaptiveWalk } from "./adaptive-walk.mjs"
import { wasm, streamModule } from "../../tools/pixels/build.mjs"
import { inspect, make } from "../../tools/pixels/export.mjs"
import { opened, packPackets } from "../../tools/pixels/packet-art.mjs"
import { quadPainter } from "../../tools/pixels/quads.mjs"
import { yieldDetail } from "../../platform/web/pictures.mjs"

const {instance:{exports:api}} = await WebAssembly.instantiate(readFileSync(await streamModule("scalar",true,true,true)))
const step = api.rend_upload
const unit = 65536

// Independent schema-5 packets. All positions here are in stage pixels.
function solid(x, y, w, h, color) {
  const place = (p, size) => ((p + size/2)*256 & 0xffffff) | ((size*128 >>> 16) << 24)
  return [place(x,w), place(y,h), (w*128 & 65535) | h*128 << 16, 0, 0, color, 0, 0]
}

function checkOpening(game, reference) {
  const start = game.blood_alloc((40+8*9+40)*4,16)
  const words = new Uint32Array(game.memory.buffer,start,40+8*9)
  const scratch = new Uint32Array(game.memory.buffer,start+words.byteLength,40)
  const run = (w=320,h=160,length=words.length,room=40) => {
    const snapshot = words.slice()
    const n = game.rend_opening(start,length,scratch.byteOffset,room,w,h)
    assert.deepEqual(words,snapshot)
    assert(n >= 0 && n <= 8)
    return Array.from(scratch.subarray(0,n*5))
  }
  const blue = 0x102030ff, gold = 0xffff80ff
  words[0] = 5
  words[32] = 2
  words[36] = 128
  words[37] = 64
  words.set(solid(0,0,64,64,blue),40)
  words.set(solid(64,0,64,64,blue),48)
  assert.deepEqual(run(),[0,0,320,160,blue])
  assert.deepEqual(run(320,160,55),[])
  assert.deepEqual(run(320,160,56,9),[])
  assert.deepEqual(run(0,160),[])
  assert.deepEqual(run(320,0),[])
  assert.deepEqual(run(321,160),[]) // no rounding of the internal edge
  words.set(solid(-4,8,80,80,gold),48)
  assert.deepEqual(run(),[0,0,160,160,blue,0,20,190,160,gold])
  // Even the very last quad must pass. Zero means ignore *all* scratch.
  for (const [at, bad] of [[0,4],[2,1],[17,1],[32,0],[32,9],[32,0xffffffff],[33,1],
    [34,1],[35,1],[36,0],[37,0],[38,1],[53,0xffff80fe],[54,1],[55,1],[55,4],[55,256],
    [55,512],[55,1024],[55,65536],[55,0x80000000]]) {
    const old = words[at]
    words[at] = bad
    assert.deepEqual(run(),[],`word ${at}=${bad}`)
    words[at] = old
  }
  words.set(solid(0,0,640,180,blue),40)
  words.set(solid(0,180,640,180,blue),48)
  words[36] = 640
  words[37] = 360
  assert.deepEqual(run(1280,720),[0,0,1280,720,blue]) // high bits of a half-extent
  for (let i=0;i<8;i++) words.set(solid(80*i,0,80,360,i%2 ? blue : gold),40+8*i)
  words[32] = 8
  assert.equal(run(1280,720).length,40)

  // Compare ordered clears against the independent CPU renderer. Exercise
  // clipped edges, repeated colors, overlap and large packed half-sizes.
  let seed = 37
  const pick = n => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) % n
  for (let trial = 0; trial < 128; trial++) {
    const scale = [1,32,127][trial%3]
    words[36] = words[37] = 32*scale
    words[32] = 1+trial%8
    for (let i=0; i<words[32]; i++) {
      const x = pick(40)-8, y = pick(40)-8
      const w = 1+pick(32)-Math.min(x,0), h = 1+pick(32)-Math.min(y,0)
      const color = [blue,gold,0x367420ff][pick(3)]
      words.set(solid(x*scale,y*scale,w*scale,h*scale,color),40+i*8)
    }
    const plan = run(32,32)
    assert(plan.length)
    const pixels = new Uint8Array(32*32*4)
    for (let i=3; i<pixels.length; i+=4) pixels[i] = 255
    for (let i=0; i<plan.length; i+=5) {
      const [l,t,r,b,c] = plan.slice(i,i+5)
      const rgba = [c>>>24,c>>>16&255,c>>>8&255,255]
      for (let y=t; y<b; y++) for (let x=l; x<r; x++) pixels.set(rgba,4*(y*32+x))
    }
    assert.deepEqual(pixels,new Uint8Array(reference.draw(words,32,32)),`opening list ${trial}`)
  }
}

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
  const { dir, project } = adaptiveWalk(t)
  const {instance:{exports:game}} = await WebAssembly.instantiate(readFileSync(await wasm(project)))
  const reference = await quadPainter()
  await t.test("Blood accepts only pixel-exact opaque opening lists", () => checkOpening(game,reference))
  const {instance:{exports:portable}} = await WebAssembly.instantiate(readFileSync(await wasm(project,false,true)))
  await t.test("the portable session uses the same plans without browser hooks", () => {
    checkOpening(portable,reference)
    assert.equal(portable.rend_link_wait,undefined)
    assert.equal(portable.rend_black_page,undefined)
  })
  assert.deepEqual([0,1,2,3,4,5,100,0xffffffff].map(i=>game.rend_link_wait(i,1)),[0,1,2,4,8,16,16,16])
  assert.equal(game.rend_link_wait(0,0),16)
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

test("the verifier takes pictures in download order and refuses copies and gaps", async t => {
  const { dir, project } = adaptiveWalk(t), artifact = join(dir,"walk.html")
  const game = { ...project, targets:["web"] }
  await make(game,{name:"web",arch:"wasm32"},1,artifact)
  const check = () => inspect(game,{target:"web",arch:"wasm32",version:1,artifact},null,()=>{})
  check()
  const page = readFileSync(artifact,"utf8"), tag = id => page.match(new RegExp(`<script [^>]*id="${id}">[^<]*</script>\n`))[0]
  const one = tag("picture1"), two = tag("picture2"), open = page.indexOf("decoder.open()</script>")
  // The large picture is last, whatever its number, and only the first preview stands before the start.
  assert(open > page.indexOf('id="mip1"') && open < page.indexOf(two) && page.indexOf(two) < page.indexOf(one))
  for (const [bad,reason] of [
    [page.replace(two,one),/invalid picture/],
    [page.replace(two,one.replace("picture1","picture01")),/invalid picture/],
    [page.replace(two,two.replace("picture2","picture7")),/invalid picture/],
    [page.replace(two,two+two),/invalid picture/],
    [page.replace(two,""),/missing pictures/]
  ]) {
    writeFileSync(artifact,bad)
    assert.throws(check,reason)
  }
})
