// node tests/pixels/streaming-time.mjs OUT [NAME=FOLDER ...] [--rounds N] [--sizes 4,6,8,64] [--webkit] [--slow]
// Walk the fixed route of tests/pixels/route in a real browser and write what
// every texture did. Without folders it builds the checkout. With folders of
// frozen pages (route-SIZE.html) it alternates them in one browser.
// Texture bytes are the sizes the page asked for, not observed GPU memory.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { root, web } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { routeGame } from "./route.mjs"

const args = process.argv.slice(2), take = (flag, other) => {
  const at = args.indexOf(flag)
  return at < 0 ? other : args.splice(at,2)[1]
}
const has = flag => args.includes(flag) && !!args.splice(args.indexOf(flag),1)
const rounds = +take("--rounds",5), sizes = take("--sizes","4,6,8,64").split(",").map(Number)
const webkitToo = has("--webkit"), slow = has("--slow"), [out,...named] = args
if (!out) throw Error("Name a file for the raw samples.")
const variants = Object.fromEntries(named.map(each => each.split("=")))
const VIEW = { 4:[640,360], 6:[960,540], 8:[960,540], 64:[1280,720] }

if (!named.length) {
  mkdirSync(join(root,".rend/qa"),{recursive:true})
  const dir = mkdtempSync(join(root,".rend/qa/streaming-"))
  process.on("exit",() => rmSync(dir,{recursive:true,force:true}))
  mkdirSync(join(dir,"pages"))
  for (const size of sizes) copyFileSync(await web(await routeGame(dir,size)),join(dir,"pages/route-"+size+".html"))
  variants.checkout = join(dir,"pages")
}

export function installMeter() {
  const gl = WebGL2RenderingContext.prototype, wrap = (name, make) => { gl[name] = make(gl[name]) }
  const all = new Set(), BLOCK = [0x83f3,0x9278,0x93b0]
  let units = new Map(), unit = 0, phase, last
  const meter = window.meter = { bytes:0, peak:0, moved:0, wasted:0, made:0, phases:[], live:() => all.size, trace:[] }
  const bound = () => units.get(unit)
  const area = (t, from) => { let n = 0; for (let l=from; l<t.levels; l++) n += Math.max(1,t.w>>l)*Math.max(1,t.h>>l)*t.unit; return n }
  wrap("activeTexture", old => function(u) { unit = u-this.TEXTURE0; return old.apply(this,arguments) })
  wrap("bindTexture", old => function(target, t) { if (target === this.TEXTURE_2D) units.set(unit,t); return old.apply(this,arguments) })
  wrap("texStorage2D", old => function(target, levels, format, w, h) {
    const t = bound()
    // Only pages of the route: square, at least the smallest usable base.
    if (w === h && w >= 256 && levels === Math.log2(w)-7) {
      t.page = { levels, w, h, unit:BLOCK.includes(format) ? 1 : 4, base:Math.log2(2048/w), lod:99, shown:99, put:[] }
      t.page.bytes = area(t.page,0)
      all.add(t)
      meter.made++
      meter.bytes += t.page.bytes
      meter.peak = Math.max(meter.peak,meter.bytes)
      if (phase) phase.peak = Math.max(phase.peak,meter.bytes)
    }
    return old.apply(this,arguments)
  })
  wrap("texParameteri", old => function(target, key, value) {
    if (key === this.TEXTURE_MIN_LOD && bound()?.page) bound().page.lod = value
    return old.apply(this,arguments)
  })
  const put = (level, bytes) => {
    const page = bound()?.page
    if (!page) return
    page.put[level] = (page.put[level] || 0)+bytes
    meter.moved += bytes
    if (phase) phase.moved += bytes
  }
  wrap("compressedTexSubImage2D", old => function(t, level, x, y, w, h, f, data, at, n) { put(level,n ?? data.byteLength); return old.apply(this,arguments) })
  wrap("texSubImage2D", old => function(t, level, x, y, w, h) { put(level,w*h*4); return old.apply(this,arguments) })
  const waste = page => page.put.reduce((sum,n,level) => sum+(page.base+level < page.shown ? n : 0),0)
  wrap("deleteTexture", old => function(t) {
    if (all.delete(t)) {
      meter.bytes -= t.page.bytes
      const n = waste(t.page)
      meter.wasted += n
      if (phase) phase.wasted += n
    }
    for (const [u,each] of units) if (each === t) units.set(u,null)
    return old.apply(this,arguments)
  })
  // What the two places show in the frame that was just submitted.
  wrap("drawArraysInstanced", old => function() {
    const result = old.apply(this,arguments)
    meter.levels = meter.units?.map(u => {
      const page = units.get(u)?.page
      if (!page || page.lod === 99) return 9
      const level = page.base+page.lod
      page.shown = Math.min(page.shown,level)
      return level
    })
    return result
  })
  let before
  requestAnimationFrame(function frame(now) {
    if (phase && last) {
      const ms = now-last
      phase.gaps.push(ms)
      const [,,, one, two] = window.rendTest.snapshot(), stop = window.rendTest.snapshot()[1]
      phase.frames.push([ms,stop,...(meter.levels ?? [9,9]),one,two])
    }
    last = now
    requestAnimationFrame(frame)
  })
  meter.begin = name => {
    phase = { name, moved:0, wasted:0, peak:meter.bytes, gaps:[], frames:[] }
    meter.phases.push(phase)
  }
  meter.end = () => { phase = null }
}

async function walk(MIN) {
  const wait = ms => new Promise(done => setTimeout(done,ms))
  const press = code => { for (const type of ["keydown","keyup"]) dispatchEvent(new KeyboardEvent(type,{code})) }
  const settled = async () => {
    // Two complete places and no transfer for a while.
    for (let still = 0, moved = -1; still < 18;) {
      await wait(50)
      still = meter.moved === moved ? still+1 : 0
      moved = meter.moved
    }
  }
  const go = async (name, stops, ms) => {
    meter.begin(name)
    for (let i=0; i<stops; i++) { press("Space"); await wait(ms) }
    await settled()
    meter.end()
  }
  await go("open",1,600)
  await go("look",8,700)
  await go("walk",5,900)
  await go("back",6,700)
  await go("run",9,50)
  meter.begin("pressure")
  for (let i=0; i<2; i++) { dispatchEvent(new Event("memorypressure")); await wait(600); dispatchEvent(new Event("pageshow")); await wait(900) }
  // Recovery may wait longer after each repetition. Let it finish.
  await wait(2500)
  await settled()
  meter.end()
}

function report(meter) {
  const refresh = [...meter.phases.flatMap(p => p.gaps)].sort((a,b) => a-b)[meter.phases.flatMap(p => p.gaps).length>>1]
  const result = { refresh, peak:meter.peak, moved:meter.moved, wasted:meter.wasted, made:meter.made, phases:{} }
  for (const { name, moved, wasted, peak, gaps, frames } of meter.phases) {
    // The finest level that each stop reached is its final picture.
    const best = {}
    for (const [,stop,a,b] of frames) { const at = best[stop] ??= [9,9]; at[0] = Math.min(at[0],a); at[1] = Math.min(at[1],b) }
    const final = {}
    for (const [,stop,a,b] of frames) final[stop] = [a,b]
    let blank = 0, preview = 0, reduced = 0, levels = 0, regress = 0, previous
    for (const [ms,stop,a,b] of frames) {
      if (previous?.[0] === stop) regress += [a,b].filter((level,i) => level > previous[1][i]).length
      previous = [stop,[a,b]]
      ;[a,b].forEach((level,i) => {
        if (best[stop][i] === 9) return
        if (level === 9) blank += ms
        else if (level === 3) preview += ms
        if (level > best[stop][i]) reduced += ms
        levels += (level === 9 ? 4 : level)*ms
      })
    }
    result.phases[name] = { moved, wasted, peak, blank, preview, reduced, levels, regress,
      missed:gaps.reduce((n,ms) => n+Math.max(0,Math.round(ms/refresh)-1),0), worst:Math.max(...gaps), ms:gaps.reduce((a,b) => a+b,0), final }
  }
  return result
}

const { chromium, webkit } = await loadPlaywright(), samples = []
for (const engine of webkitToo ? [chromium,webkit] : [chromium]) {
  const browser = await engine.launch(engine === chromium ? { args:["--enable-gpu",...(process.platform === "darwin" ? ["--use-angle=metal"] : [])] } : {})
  try {
    for (let round=0; round<rounds; round++) for (const size of sizes) {
      const order = Object.keys(variants)
      for (const name of round % 2 ? order.reverse() : order) {
        const [width,height] = VIEW[size] ?? VIEW[8]
        const page = await browser.newPage({ viewport:{width,height}, deviceScaleFactor:1 })
        page.on("pageerror",error => console.error(name,size,error.message))
        page.on("console",line => { if (/Cannot load/.test(line.text())) console.error(name,size,line.text()) })
        if (slow && engine === chromium) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate",{rate:4})
        await page.addInitScript(installMeter)
        await page.goto(pathToFileURL(resolve(variants[name],"route-"+size+".html")).href+"?test")
        await page.waitForFunction(() => window.rendTest)
        // The sampler units of the two places. The program names them.
        await page.evaluate(() => {
          const gl = document.getElementById("game").getContext("webgl2"), old = gl.uniform1i
          const draw = WebGL2RenderingContext.prototype.drawArraysInstanced
          gl.drawArraysInstanced = function() {
            const program = this.getParameter(this.CURRENT_PROGRAM), at = [1,2].map(i => this.getUniformLocation(program,"uPage"+i))
            if (at.every(Boolean)) { meter.units = at.map(each => this.getUniform(program,each)); delete this.drawArraysInstanced }
            return draw.apply(this,arguments)
          }
        })
        await page.evaluate(walk)
        const sample = { engine:engine.name(), slow, round, size, name, ...report(await page.evaluate(() => ({...meter,live:meter.live()}))) }
        sample.error = await page.evaluate(() => document.getElementById("game").getContext("webgl2").getError())
        samples.push(sample)
        writeFileSync(out,JSON.stringify(samples))
        await page.close()
      }
    }
  } finally { await browser.close() }
}

const middle = list => [...list].sort((a,b) => a-b)[list.length>>1]
for (const engine of new Set(samples.map(s => s.engine))) for (const size of sizes) for (const phase of Object.keys(samples[0].phases)) {
  for (const name of Object.keys(variants)) {
    const own = samples.filter(s => s.engine === engine && s.size === size && s.name === name).map(s => s.phases[phase])
    const show = (key, unit=1, digits=0) => { const list = own.map(s => s[key]/unit); return middle(list).toFixed(digits)+"/"+Math.max(...list).toFixed(digits) }
    console.log(engine,String(size).padStart(2)+" MiB",phase.padEnd(8),name.padEnd(9),`n=${own.length} median/worst`,
      "moved MB",show("moved",1e6,1),"wasted MB",show("wasted",1e6,1),"peak MB",show("peak",1e6,2),
      "blank ms",show("blank"),"preview ms",show("preview"),"reduced ms",show("reduced"),"steps down",show("regress"),"missed",show("missed"),"worst ms",show("worst",1,1))
  }
}
