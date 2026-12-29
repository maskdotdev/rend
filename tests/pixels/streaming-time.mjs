// node tests/pixels/streaming-time.mjs OUT [NAME=FOLDER ...] [--rounds N] [--sizes 4,6,8,64] [--webkit] [--slow]
// Walk the fixed route of tests/pixels/route in a real browser and write what
// every texture did. Without folders it builds the checkout. With folders of
// frozen pages (route-SIZE.html, foxfire-SIZE.html) it alternates them in one
// browser. The disposable Foxfire replays its pilot in the smaller budgets.
// Texture bytes are the sizes the page asked for, not observed GPU memory.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { root, web } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { foxfireGame, pilot, ROOM } from "./foxfire.mjs"
import { routeGame } from "./route.mjs"
import { findUnits, installMeter } from "./meter.mjs"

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
  for (const size of sizes.filter(size => size === 4 || size === 8)) {
    const game = await foxfireGame(dir,size)
    copyFileSync(await web(game,{ tape:(await pilot(game)).bytes }),join(dir,"pages/foxfire-"+size+".html"))
  }
  variants.checkout = join(dir,"pages")
}

async function walk() {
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
    for (const [,stop,...each] of frames) each.forEach((level,i) => { const at = best[stop] ??= [9,9]; at[i] = Math.min(at[i],level) })
    const final = {}
    for (const [,stop,...each] of frames) final[stop] = each
    let blank = 0, preview = 0, reduced = 0, levels = 0, regress = 0, previous
    for (const [ms,stop,...each] of frames) {
      if (previous?.[0] === stop) regress += each.filter((level,i) => level > previous[1][i]).length
      previous = [stop,each]
      each.forEach((level,i) => {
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
    for (let round=0; round<rounds; round++) for (const size of sizes) for (const game of ["route","foxfire"]) {
      const order = Object.keys(variants)
      for (const name of round % 2 ? order.reverse() : order) {
        const [width,height] = VIEW[size] ?? VIEW[8], file = resolve(variants[name],game+"-"+size+".html")
        if (!existsSync(file)) continue
        const page = await browser.newPage({ viewport:{width,height}, deviceScaleFactor:1 })
        page.on("pageerror",error => console.error(name,size,error.message))
        page.on("console",line => { if (/Cannot load/.test(line.text())) console.error(name,size,line.text()) })
        if (slow && engine === chromium) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate",{rate:4})
        await page.addInitScript(installMeter)
        await page.goto(pathToFileURL(file).href+"?test")
        await page.waitForFunction(() => window.rendTest)
        await page.evaluate(findUnits)
        if (game === "route") await page.evaluate(walk)
        else {
          await page.evaluate(room => { meter.room = room; meter.begin("foxfire") },ROOM)
          await page.waitForFunction(() => !rendTest.stats().watching || document.getElementById("failure")?.textContent,null,{ timeout:120000 })
          if (await page.evaluate(() => rendTest.stats().watching)) throw Error(name+" stopped its replay")
          await page.evaluate(() => meter.end())
        }
        const sample = { engine:engine.name(), slow, round, game, size, name, ...report(await page.evaluate(() => ({...meter,live:meter.live()}))) }
        sample.error = await page.evaluate(() => document.getElementById("game").getContext("webgl2").getError())
        samples.push(sample)
        writeFileSync(out,JSON.stringify(samples))
        await page.close()
      }
    }
  } finally { await browser.close() }
}

const middle = list => [...list].sort((a,b) => a-b)[list.length>>1]
for (const engine of new Set(samples.map(s => s.engine))) for (const size of sizes) for (const phase of new Set(samples.filter(s => s.size === size).flatMap(s => Object.keys(s.phases)))) {
  for (const name of Object.keys(variants)) {
    const own = samples.filter(s => s.engine === engine && s.size === size && s.name === name && s.phases[phase]).map(s => s.phases[phase])
    const show = (key, unit=1, digits=0) => { const list = own.map(s => s[key]/unit); return middle(list).toFixed(digits)+"/"+Math.max(...list).toFixed(digits) }
    console.log(engine,String(size).padStart(2)+" MiB",phase.padEnd(8),name.padEnd(9),`n=${own.length} median/worst`,
      "moved MB",show("moved",1e6,1),"wasted MB",show("wasted",1e6,1),"peak MB",show("peak",1e6,2),
      "blank ms",show("blank"),"preview ms",show("preview"),"reduced ms",show("reduced"),"steps down",show("regress"),"missed",show("missed"),"worst ms",show("worst",1,1))
  }
}
