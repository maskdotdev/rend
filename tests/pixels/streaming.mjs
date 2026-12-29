// node tests/pixels/streaming.mjs [chromium|webkit] [faults|leaks|replay]
// Plays the route game in real browsers while the card, the worker and the
// player misbehave. Every step has a time limit and an exact limit in bytes.
// Texture bytes are what the page asked for. The memory of the processes is
// printed next to them and never compared with them.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { factsBatch } from "../../tools/pixels/facts.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { findUnits, installMeter } from "./meter.mjs"
import { routeGame } from "./route.mjs"
import { account, why } from "./why.mjs"

const args = process.argv.slice(2), parts = ["faults","leaks","replay"]
const pick = list => { const own = list.filter(each => args.includes(each)); return own.length ? own : list }
const engines = pick(["chromium","webkit"]), chosen = pick(parts)
const VIEW = { 4:{ width:640, height:360 }, 8:{ width:960, height:540 }, 64:{ width:960, height:540 } }
// The budget, or two complete sets of levels while one replaces the other.
// At 8 MiB pressure asks for 1376256+327680 while 5570560+1376256 are shown.
const MOST = { 4:4*2**20, 8:8650752 }
const SECONDS = 12

mkdirSync(join(root,".rend/qa"),{ recursive:true })
const dir = mkdtempSync(join(root,".rend/qa/streaming-"))
const began = performance.now()

// The card refuses, the worker answers late or with an error, and the plan is written down.
function installFaults() {
  const fault = window.fault = { memory:0, upload:0, reply:0, late:null, seen:{ memory:0, upload:0, reply:0, late:0 } }
  const plans = window.plans = [], gl = WebGL2RenderingContext.prototype
  let error = 0
  const hit = name => { if (!fault[name]) return false; fault[name]--; fault.seen[name]++; return true }
  const { texStorage2D, compressedTexSubImage2D, getError, getExtension } = gl
  gl.texStorage2D = function(target, levels, format, w) {
    if (w >= 256 && hit("memory")) error = this.OUT_OF_MEMORY
    return texStorage2D.apply(this,arguments)
  }
  gl.compressedTexSubImage2D = function() {
    if (hit("upload")) { error = this.INVALID_OPERATION; return }
    return compressedTexSubImage2D.apply(this,arguments)
  }
  gl.getError = function() { const own = error; error = 0; return own || getError.call(this) }
  gl.getExtension = function(name) {
    return /compressed/.test(name) && /[?&]plain/.test(location.search) ? null : getExtension.apply(this,arguments)
  }

  // Levels that arrived and wait for the card. A credit or the end of a job takes them away.
  const jobs = new Map(), queue = window.queued = { now:0, most:0 }
  const drop = job => { queue.now -= job.bytes; job.bytes = 0 }
  function arrived(data) {
    if (data.place < 0 || !data.levels) return
    const key = data.place+":"+data.ticket, bytes = data.levels.reduce((n,level) => n+(level?.byteLength || 0),0)
    if (data.port) {
      const job = { bytes:0, sizes:new Map() }, { port } = data, post = port.postMessage.bind(port), close = port.close.bind(port)
      jobs.set(key,job)
      port.postMessage = (what, list) => {
        if (what) { queue.now -= job.sizes.get(what) ?? 0; job.bytes -= job.sizes.get(what) ?? 0 }
        else { job.over = true; drop(job) }
        post(what,list)
      }
      port.close = () => { job.over = true; drop(job); close() }
    }
    const job = jobs.get(key)
    if (!job || job.over) return
    job.bytes += bytes
    job.sizes.set(data.levels.find(Boolean).buffer,bytes)
    queue.now += bytes
    queue.most = Math.max(queue.most,queue.now)
  }
  const Real = window.Worker
  window.Worker = class extends Real {
    set onmessage(take) {
      super.onmessage = event => {
        let { data } = event
        const give = () => { arrived(data); take({ data }) }
        if (data?.levels && data.place >= 0 && data.more && !data.port && hit("reply")) data = { place:data.place, ticket:data.ticket, error:"An injected fault" }
        if (!fault.late || !data) return give()
        fault.seen.late++
        setTimeout(give,data.place < 0 ? fault.late[0] : fault.late[1])
      }
    }
  }

  const { instantiate } = WebAssembly
  WebAssembly.instantiate = async (...all) => {
    const result = await instantiate(...all), exports = { ...result.instance?.exports }
    if (!exports.rend_residency) return result
    const { rend_residency } = exports
    exports.rend_residency = (at, n) => {
      const before = [...new Uint32Array(exports.memory.buffer,at,n)], guess = rend_residency(at,n)
      plans.push({ at:performance.now(), before, plan:[...new Uint32Array(exports.memory.buffer,at,n)], guess })
      return guess
    }
    return { module:result.module, instance:{ exports } }
  }

  // A place whose picture has arrived must show some level in every frame.
  const blank = window.blank = { frames:0, last:0 }
  meter.drawn = levels => {
    if (!levels || !window.rendTest) return
    const [,,,one,two] = window.rendTest.snapshot()
    if ([one,two].some((file,i) => file && file !== 6 && levels[i] === 9)) { blank.frames++; blank.last = performance.now() }
  }
}

async function open(browser, path, size, query = "") {
  const page = await browser.newPage({ viewport:VIEW[size], deviceScaleFactor:1 }), errors = []
  page.on("pageerror",error => errors.push(error.message))
  await page.addInitScript(installMeter)
  await page.addInitScript(installFaults)
  await page.goto(pathToFileURL(path).href+"?test"+query)
  await page.waitForFunction(() => window.rendTest)
  await page.evaluate(findUnits)
  return { page, errors }
}

const press = (page, code, times = 1, ms = 0) => page.evaluate(async ([code,times,ms]) => {
  for (let i=0; i<times; i++) {
    for (const type of ["keydown","keyup"]) dispatchEvent(new KeyboardEvent(type,{code}))
    await new Promise(done => setTimeout(done,ms))
  }
},[code,times,ms])

// Rest means that Blood has no more wishes, both places show what it asked for and nothing moved for a while.
async function settle(page, name) {
  const state = await page.evaluate(async seconds => {
    const start = performance.now()
    let still = 0, moved = -1
    for (;;) {
      await new Promise(done => setTimeout(done,50))
      const last = plans.at(-1)?.plan, [,stop,,one,two] = rendTest.snapshot()
      const want = [0,1].map(i => last?.[8+4*i] === 6 || !last?.[8+4*i] ? 9 : last[10+4*i])
      const calm = last && !last[129] && [one,two].every((file,i) => file === last[8+4*i]) &&
        want.every((base,i) => base === meter.levels?.[i]) && moved === meter.moved
      still = calm ? still+1 : 0
      moved = meter.moved
      const ms = performance.now()-start
      if (still > 6 || ms > seconds*1000) return { ok:still > 6, ms, stop, want, levels:meter.levels, plan:last, live:meter.live(), bytes:meter.bytes }
    }
  },SECONDS)
  assert(state.ok,`${name}: still busy after ${SECONDS} s, wants ${state.want}, shows ${state.levels}, asks again in ${state.plan?.[129]} ms`)
  return state
}

const picture = page => page.evaluate(() => {
  const read = rendTest.pixels(), data = read.data ?? read.pixels ?? read
  let hash = 2166136261
  for (let i=0; i<data.length; i++) hash = Math.imul(hash^data[i],16777619)
  return hash>>>0
})

function memory(browserPids) {
  if (!browserPids?.length) return null
  return execFileSync("/bin/ps",["-o","rss=","-p",browserPids.join(",")],{ encoding:"utf8" }).trim().split("\n").reduce((n,line) => n+ +line/1024,0)
}

// The processes that draw and play. Only Chromium names them.
async function processes(browser) {
  if (browser.browserType().name() !== "chromium") return null
  const { processInfo } = await (await browser.newBrowserCDPSession()).send("SystemInfo.getProcessInfo")
  return Object.fromEntries(["GPU","renderer"].map(type => [type,processInfo.filter(each => each.type === type).map(each => each.id)]))
}

async function faults(browser, path, size) {
  const engine = browser.browserType().name(), { page, errors } = await open(browser,path,size), rows = []
  let reference
  async function step(name, act, { same = true, moves = true, blanks = false, finish } = {}) {
    const from = await page.evaluate(name => {
      meter.begin(name)
      blank.frames = 0
      queued.most = queued.now
      return { moved:meter.moved, plans:plans.length }
    },name)
    const start = performance.now()
    await act()
    const rest = await settle(page,`${engine} ${size} MiB ${name}`), kept = account(rest.plan)
    const seen = await page.evaluate(({ moved, plans:first }) => {
      const phase = meter.phases.at(-1)
      meter.end()
      return { moved:meter.moved-moved, peak:phase.peak, blank:blank.frames, queued:queued.most, left:queued.now, plans:plans.slice(first) }
    },from)
    const say = `${engine} ${size} MiB ${name}: `
    if (!blanks) assert.equal(seen.blank,0,say+"a loaded picture was blank")
    assert(seen.peak <= MOST[size],say+`${seen.peak} bytes of textures, at most ${MOST[size]}`)
    assert(kept.resident+kept.spares <= kept.budget,say+"the plan passed its budget at rest")
    // After a refused format one place may keep its blocks. The plan then counts four times their size.
    const known = kept.resident+kept.spares
    assert(same ? rest.bytes === known : rest.bytes <= known,say+`the card holds ${rest.bytes} bytes and the plan knows ${known}`)
    assert.equal(seen.left,0,say+"a transfer was left behind")
    if (!moves) assert.equal(seen.moved,0,say+"moved a texture again")
    if (finish) await finish(seen)
    if (same) {
      const now = await picture(page)
      reference ??= now
      assert.equal(now,reference,say+"ends in another picture")
    }
    const reasons = seen.plans.flatMap(({ before, plan }) => why(before,plan))
    rows.push({ step:name, ms:Math.round(performance.now()-start), "moved":seen.moved, "peak":seen.peak, "resident":kept.resident, "spares":kept.spares,
      "overlap":Math.max(0,...seen.plans.map(({ plan }) => plan[137])), "queued":seen.queued, levels:rest.levels.join(),
      why:[...new Set(reasons.map(line => line.reason))].join(", ") })
  }
  const send = (target, type) => page.evaluate(([target,type]) => (target === "document" ? document : window).dispatchEvent(new Event(type)),[target,type])
  const wait = ms => page.waitForTimeout(ms), hit = name => page.evaluate(name => fault.seen[name],name)
  await press(page,"KeyX",1,50)
  await step("open",() => press(page,"Space"))
  await step("zoom and back",async () => { await press(page,"KeyZ",1,400); await press(page,"KeyZ") },{ moves:false })
  await step("hide and return",async () => {
    await page.evaluate(() => {
      Object.defineProperty(document,"hidden",{ configurable:true, get:() => true })
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await wait(600)
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")) })
  },{ moves:false })
  await step("resize and back",async () => {
    await page.setViewportSize({ width:480, height:270 })
    await wait(300)
    await page.setViewportSize(VIEW[size])
    await wait(300)
  },{ moves:false })
  await step("look in and out",() => press(page,"Space",8,250),{ moves:false })
  await step("memory refused",async () => {
    await page.evaluate(() => { fault.memory = 1 })
    await press(page,"Space",5,300)
    assert.equal(await hit("memory"),1)
    await send("window","pageshow")
  })
  await step("late and out of order",async () => {
    await page.evaluate(() => { fault.late = [220,25] })
    await press(page,"Space",4,90)
  },{ finish:async () => {
    assert(await hit("late"))
    await page.evaluate(() => { fault.late = null })
  } })
  await step("reply with an error",async () => {
    await page.evaluate(() => { fault.reply = 2 })
    await press(page,"Space",5,300)
  },{ finish:async () => assert.equal(await hit("reply"),2) })
  await step("memory pressure",async () => { await send("window","memorypressure"); await wait(500); await send("window","pageshow") })
  // Nothing can be shown while the card is away. Both places have to come back by themselves.
  await step("context lost",() => page.evaluate(async () => {
    const lose = document.getElementById("game").getContext("webgl2").getExtension("WEBGL_lose_context")
    lose.loseContext()
    await new Promise(done => setTimeout(done,150))
    window.returned = performance.now()
    lose.restoreContext()
  }),{ blanks:true, finish:async () => {
    const ms = await page.evaluate(() => Math.max(0,blank.last-returned))
    assert(ms < 3000,`blank for ${ms} ms after the context returned`)
    rows.returned = Math.round(ms)
  } })
  await step("block format refused",async () => {
    await page.evaluate(() => { fault.upload = 1 })
    await press(page,"Space",1)
  },{ same:false, finish:async seen => {
    assert.equal(await hit("upload"),1)
    assert.equal(seen.plans.at(-1).plan[4],0)
  } })
  assert.deepEqual(errors,[])
  await page.close()

  // The same way without any block format from the start.
  const plain = await open(browser,path,size,"&plain")
  await press(plain.page,"KeyX",1,50)
  await press(plain.page,"Space",11,120)
  const rest = await settle(plain.page,engine+" without blocks"), kept = account(rest.plan)
  assert.equal(rest.plan[4],0)
  assert.equal(rest.bytes,kept.resident+kept.spares)
  const [peak,blanks] = await plain.page.evaluate(() => [meter.peak,blank.frames])
  assert(peak <= MOST[size],`${peak} bytes without blocks`)
  assert.equal(blanks,0)
  assert.deepEqual(plain.errors,[])
  await plain.page.close()
  console.log(`\n${engine} ${size} MiB, blank for ${rows.returned} ms after a lost context, peak without blocks ${peak}`)
  console.table(rows)
}

// Three laps of 28 rooms. The same room has to hold the same textures after each.
async function leaks(browser, path, size) {
  const engine = browser.browserType().name(), { page, errors } = await open(browser,path,size), laps = []
  const pids = await processes(browser)
  await press(page,"Space",12,60)
  for (let lap=0; lap<4; lap++) {
    if (lap) await press(page,"Space",28,60)
    const rest = await settle(page,engine+" lap "+lap)
    const more = await page.evaluate(() => ({ made:meter.made, peak:meter.peak, left:queued.now, queued:queued.most, wasm:rendTest.stats().bytes, blank:blank.frames }))
    laps.push({ stop:rest.stop, textures:rest.live, bytes:rest.bytes, ...more,
      ...(pids ? { "GPU process MiB":Math.round(memory(pids.GPU)), "page process MiB":Math.round(memory(pids.renderer)) } : {}) })
  }
  console.log(`\n${engine} ${size} MiB, the same room after each lap of 28 rooms`)
  console.table(laps)
  // The first lap fills the room that is left for textures without a place.
  for (const lap of laps.slice(2)) for (const key of ["textures","bytes","left","wasm"]) assert.equal(lap[key],laps[1][key],"a lap changed "+key)
  for (const lap of laps) {
    assert.equal(lap.blank,0)
    assert(lap.peak <= MOST[size],lap.peak+" bytes of textures")
  }
  assert.deepEqual(errors,[])
  await page.close()
}

const messages = function*(batch) { for (let at=0; batch && at<batch.length; at+=2+batch[at+1]) yield [batch[at],[...batch.subarray(at+2,at+2+batch[at+1])]] }
const pairs = (world, batch) => [...messages(batch)].filter(([kind]) => kind === world.project.pictures.kind)
  .flatMap(([,words]) => words.flatMap((place,i) => i % 2 ? [] : [place+":"+words[i+1]]))

// Plays a recording without a card. Every arrival has to answer a request that still waits, once.
function follow(world, tape) {
  world.reset(tape.seed,tape.profile,tape.version,tape.first)
  const order = []
  let together = 0
  for (let tick=0; tick<tape.length; tick++) {
    const [keys,x,y,batch] = tape.at(tick), open = [...world.places].map((file,place) => file >>> 31 && place+":"+(file & 0x3fffffff)), own = pairs(world,batch)
    assert.equal(new Set(own).size,own.length,"an arrival came twice in one tick")
    for (const each of own) assert(open.includes(each),`tick ${tick}: ${each} arrived without a request`)
    if (own.length && [...messages(batch)].length > 1) together++
    order.push(...own.map(each => tick+":"+each))
    world.tick(keys,x,y,batch)
  }
  const hash = world.codec.worldHash(world.s)
  assert.equal(hash,tape.finalHash)
  return { hash, order, together }
}

async function prepare() {
  const world = await machine(await routeGame(join(dir,"heard"),4,{},true)), { Tape, openTape } = world.codec
  world.reset(1,0)
  const tape = new Tape(1,0), asked = new Map()
  for (let tick=0; tick<540; tick++) {
    const run = tick >= 240 && tick < 300, keys = tick % (run ? 6 : 40) === 1 ? 1 : tick % 90 === 50 ? 2 : 0
    // A slow and a fast server take turns. Every arrival shares its tick with a new fact.
    let ready = world.arrivals()?.slice()
    const name = String(ready)
    if (ready && tick % 7 !== 3 && !run) { asked.set(name,(asked.get(name) ?? 0)+1); if (asked.get(name) < 5) ready = undefined }
    const batch = ready || tick % 11 === 0 ? factsBatch(world,{ signal:[tick*2654435761>>>0] },ready ?? new Uint32Array()) : undefined
    world.tick(keys,0,0,batch)
    assert(tape.append(keys,0,0,batch))
  }
  const bytes = tape.encode(world.s), run = follow(world,openTape(bytes))
  assert(run.together > 8,"arrivals and facts share "+run.together+" ticks")
  assert.equal(run.together,new Set(run.order.map(each => each.split(":")[0])).size)
  console.log(`replay: ${tape.length} ticks, ${run.order.length} arrivals, ${run.together} ticks with facts and arrivals, hash ${run.hash}`)
  const paths = {}
  for (const size of [4,8,64]) {
    const game = await routeGame(join(dir,"heard"),size,{},true)
    paths[size] = join(dir,`tape-${size}.html`)
    copyFileSync(await web(game,{ tape:bytes }),paths[size])
  }
  return { world, paths, run, length:tape.length }
}

async function replay(browser, { world, paths, length, run:original }) {
  const engine = browser.browserType().name(), rows = []
  // Budgets and upload schedules. The page itself compares the final world with the recording and stops when it differs.
  await Promise.all([[4,null],[8,[150,10]],[64,[5,120]],[4,[60,60],1]].map(async ([size,late,refuse]) => {
    const { page, errors } = await open(browser,paths[size],size)
    const start = performance.now()
    await page.evaluate(([late,refuse]) => { fault.late = late; fault.memory = refuse ?? 0 },[late,refuse])
    await page.waitForFunction(() => !rendTest.stats().watching || document.getElementById("failure")?.textContent,null,{ timeout:60000 })
    const stats = await page.evaluate(() => rendTest.stats())
    assert.deepEqual(errors,[])
    assert.equal(stats.watching,false)
    assert.equal(stats.played,length)
    rows.push({ budget:size+" MiB", delay:late?.join() ?? "none", refused:refuse ?? 0, seconds:+((performance.now()-start)/1000).toFixed(1), moved:await page.evaluate(() => meter.moved), world:"the same" })
    // The player takes over where the recording ends. The new file starts with every arrival of
    // the old one in its order, and needs nothing but its messages to end in the same world.
    await press(page,"Space",9,160)
    await press(page,"Space",8,60)
    await page.waitForTimeout(500)
    const saved = page.waitForEvent("download")
    await page.keyboard.press("KeyV")
    const file = join(dir,`${engine}-${size}-${rows.length}.route`)
    await (await saved).saveAs(file)
    const tape = world.codec.openTape(readFileSync(file)), run = follow(world,tape)
    assert.deepEqual(run.order.slice(0,original.order.length),original.order)
    assert(run.order.length > original.order.length+5)
    assert.deepEqual(errors,[])
    rows.push({ budget:size+" MiB live", delay:late?.join() ?? "none", seconds:tape.length/60, arrivals:run.order.length, together:run.together, world:"the same" })
    await page.close()
  }))
  console.log("\n"+engine+", one recording under different budgets and schedules")
  console.table(rows)
}

try {
  const paths = {}
  // The route never follows this order, so every prediction is wrong.
  if (chosen.some(part => part !== "replay")) for (const size of [4,8]) {
    paths[size] = join(dir,`route-${size}.html`)
    copyFileSync(await web(await routeGame(dir,size,{ prefetch:[5,1,4,2] })),paths[size])
  }
  // Builds of one game share a folder. Finish them before anything plays.
  const heard = chosen.includes("replay") && await prepare()
  console.log(`built in ${((performance.now()-began)/1000).toFixed(0)} s`)
  const playwright = await loadPlaywright()
  // Nothing here measures speed, so the parts can play next to each other.
  const jobs = {
    faults:[4,8].map(size => browser => faults(browser,paths[size],size)),
    leaks:[browser => leaks(browser,paths[8],8)],
    replay:[browser => replay(browser,heard)],
  }
  const results = await Promise.allSettled(engines.flatMap(name => chosen.flatMap(part => jobs[part].map(async job => {
    const browser = await playwright[name].launch(name === "chromium" ? { args:["--enable-gpu",...(process.platform === "darwin" ? ["--use-angle=metal"] : [])] } : {})
    try { await job(browser) } finally { await browser.close() }
  }))))
  for (const { reason } of results) if (reason) console.error(reason)
  assert(results.every(each => each.status === "fulfilled"),"A browser found a problem")
  console.log(`\nStreaming kept every limit in ${((performance.now()-began)/1000).toFixed(0)} s`)
} finally { rmSync(dir,{ recursive:true, force:true }) }
