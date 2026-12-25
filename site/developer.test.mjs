// Exercise the real server. No request stubs or simulated game results.
import { chromium, webkit } from "playwright"
import { execFileSync } from "node:child_process"
import { readFileSync, mkdtempSync } from "node:fs"
import { unzipSync, strFromU8 } from "fflate"
import { createHash } from "node:crypto"
import { fileURLToPath, pathToFileURL } from "node:url"
import assert from "node:assert/strict"
process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const dir = mkdtempSync(".rend/site/studio-")
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
console.log(dir)
for (const [engine, width, height] of [
  [chromium, 1440, 900],
  [webkit, 390, 844],
]) {
  const b = await engine.launch(),
    p = await b.newPage({
      viewport: { width, height },
      colorScheme: width === 390 ? "light" : "dark",
      reducedMotion: "reduce",
    })
  p.setDefaultTimeout(35000)
  const errors = []
  p.on("pageerror", (e) => errors.push(e.message))
  const capture = async (label) => {
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await p.screenshot({ path: dir + "/" + width + "-" + label + ".png" })
  }
  // A static release can finish ten downloads in under one second. Space
  // the next click so Chromium can deliver its download event as well.
  const downloads = []
  const save = async (selector) => {
    if (downloads.length === 10) {
      const remaining = 1150 - (performance.now() - downloads.shift())
      if (remaining > 0) await p.waitForTimeout(remaining)
    }
    const [d] = await Promise.all([p.waitForEvent("download"), p.click(selector)])
    const path =
      dir + "/" + width + "-" + (selector.startsWith("#packages ") ? "stock-" : "") + d.suggestedFilename()
    await d.saveAs(path)
    downloads.push(performance.now())
    return path
  }
  try {
    await p.goto(origin)
    await p.waitForSelector("#renderLayer:visible")
    await p.evaluate(() => document.fonts.ready)
    await capture("home")
    await p.click("#lighting")
    assert.match(await p.textContent("#gpuStatus"), /WebGL 2.*draw packets/)
    const scene = () => p.locator("#embers").screenshot()
    const original = await scene()
    await p.locator("#hue").press("End")
    await p.waitForTimeout(280)
    assert.notDeepEqual(await scene(), original)
    if (width < 850) {
      const panel = await p.locator("#fx").boundingBox()
      assert(panel.y + panel.height <= (await p.locator("#take").boundingBox()).y)
    }
    await capture("light")
    await p.click("#fxClose")
    await p.click(".quick")
    for (const doc of ["blood", "engine", "ship", "start"]) {
      await p.click('[data-doc="' + doc + '"]')
      assert((await p.textContent("#lesson")).length > 130)
    }
    await capture("guide")
    assert.match(await p.innerText("#lesson"), /Foxfire.*Lower gravity/)
    await p.click("#toStudio")
    await p.waitForSelector("#applyCart:enabled")
    assert.equal(await p.getAttribute('[data-project="foxfire"]', "aria-pressed"), "true")
    await p.click(".quick")
    await p.click('[data-doc="blood"]')
    await p.click("#toStudio")
    assert.equal(await p.getAttribute("#advancedStudio", "aria-pressed"), "true")
    await p.waitForSelector("#batch:enabled")
    assert.equal(await p.getAttribute("#editStep", "aria-current"), "step")
    await p.evaluate(() => {
      document.getElementById("batch").click()
      document.getElementById("cancelRun").click()
    })
    await p.waitForSelector("#batch:enabled")
    assert.equal(await p.textContent("#phase"), "Cancelled")
    await p.click("#testStep")
    await p.waitForSelector("#casePlay:enabled")
    assert.match(await p.textContent("#counts"), /2,055 wins.*7,945 losses/)
    assert.match(await p.textContent("#firstTitle"), /loss/)
    await capture("loss")
    await p.click("#fix")
    await p.waitForSelector("#secondTitle:visible")
    await p.waitForSelector("#casePlay:enabled")
    await p.waitForFunction(() => document.querySelector("#caseTick").textContent.includes("Tick"))
    assert.match(await p.textContent("#caseNote"), /Both recordings verified/)
    assert.match(await p.textContent("#newLine"), /policy == SNAP/)
    assert.match(await p.textContent("#deltaRuns"), /7,945 losses fixed · 0 wins lost/)
    const report = JSON.parse(readFileSync(await save("#report")))
    assert.notEqual(report.current.sourceHash, report.previous.sourceHash)
    assert.equal(report.previous.rows.length, 10000)
    assert.equal(report.current.rows.length, 10000)
    assert.equal(report.fixed.length, 7945)
    assert.equal(report.regressed.length, 0)
    assert.equal(report.unchanged, 2055)
    assert(report.current.rows.every((r, i) => r.seed === i + 1 && r.hash && r.outcome === "win"))
    assert.equal(report.current.holdout.length, 1000)
    assert(report.current.holdout.every((r, i) => r.seed === 10001 + i && r.hash && r.outcome === "win"))
    console.log(width, await p.textContent("#holdout"))
    const tape = await save("#tape")
    const check = JSON.parse(execFileSync("./rend", ["replay", "quiver", tape]))
    assert(check.verified && check.seed === 2)
    await p.locator("#caseTime").press("End")
    await p
      .locator(".comparison")
      .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await capture("verified")
    const archive = unzipSync(readFileSync(await save("#project")))
    assert.deepEqual(Buffer.from(archive["quiver/round-2.qvr"]), readFileSync(tape))
    assert(strFromU8(archive["quiver/PLAYTEST.md"]).includes(report.current.sourceHash))
    await p.click("#exportRun")
    const offline = await save("#offline")
    const mac = (await p.isEnabled("#exportMac")) && (await save("#exportMac"))
    const proof = JSON.parse(readFileSync(await save("#saveReceipts")))
    assert.equal(proof.sourceHash, report.current.sourceHash)
    assert.equal(proof.packages.length, mac ? 2 : 1)
    for (const receipt of proof.packages) {
      assert.equal(receipt.sourceHash, report.current.sourceHash)
      const bytes = readFileSync(receipt.target === "macos" ? mac : offline)
      assert.equal(receipt.sha256, createHash("sha256").update(bytes).digest("hex"))
      assert.equal(bytes.length, receipt.downloadBytes)
    }
    await capture("exports")
    const q = await b.newPage({ viewport: { width, height } })
    const requests = []
    q.on("pageerror", (e) => errors.push(e.message))
    // WebKit offline mode blocks even file: navigation. Block every network request instead.
    await q.route(/^https?:/i, (route) => {
      requests.push(route.request().url())
      return route.abort()
    })
    await q.goto(pathToFileURL(offline).href)
    const instruction = () =>
      document.querySelector("#game").getContext("2d").getImageData(80, 155, 160, 25).data
    await q.waitForFunction("(" + instruction + ")().some((x,i)=>i%4===0&&x>230)")
    const label = await q.evaluate(instruction)
    await q.keyboard.down("Space")
    await q.waitForFunction("(" + instruction + ")().some((x,i,pixels)=>i%4===0&&x>225&&pixels[i+2]<140)")
    assert.notDeepEqual(await q.evaluate(instruction), label)
    await q.keyboard.up("Space")
    await q.waitForFunction("!(" + instruction + ")().some((x,i)=>i%4===0&&x>230)")
    await q.screenshot({ path: dir + "/" + width + "-offline.png" })
    assert.equal(await q.textContent("#failure"), "")
    assert.deepEqual(requests, [])
    await q.close()
    console.log(width, "campaign, replay, JSON report and offline input passed")
    await p.click("#diagnose")
    await p.waitForSelector("#saveCase:visible")
    const file = await save("#saveCase")
    const verdict = JSON.parse(execFileSync("./rend", ["retry", file, "--repeat", "100", "--json"]))
    assert(verdict.assertion_passed && verdict.repeats === 100 && verdict.count === 3)
    await capture("diagnose")
    await p.click("#trial")
    await p.waitForFunction(() => document.querySelectorAll("#trialLog p").length === 3)
    assert.match(await p.textContent("#trialLog"), /Original restored/)
    const log = JSON.parse(readFileSync(await save("#trialProof")))
    assert.equal(log[0].sha256, log[2].sha256)
    assert.equal(log[0].frameHash, log[2].frameHash)
    assert.notEqual(log[0].sha256, log[1].sha256)
    assert(
      log.every(
        (r) =>
          r.tick === 30 &&
          r.seed === 2 &&
          r.presented &&
          r.frameHash ===
            createHash("sha256")
              .update(Buffer.from(r.image.split(",")[1], "base64"))
              .digest("hex"),
      ),
    )
    await p.waitForSelector("#packages a")
    const packages = JSON.parse(readFileSync(await save("#proofRefresh")))
    assert.equal(packages.play.runs, 100)
    for (const row of packages.builds) {
      const downloaded = await save('#packages a[href$="' + (row.target === "web" ? ".html" : ".zip") + '"]')
      assert.equal(createHash("sha256").update(readFileSync(downloaded)).digest("hex"), row.sha256)
    }
    await p.locator("#trialLog").scrollIntoViewIfNeeded()
    await capture("trial")
    await p.click("#pilot")
    await p.waitForFunction(() => document.querySelector("#quiverState").textContent.includes("1 shot"))
    await p.click("#pilot")
    await p.click("#blue")
    await p.waitForSelector("#compile:enabled")
    assert.equal(await p.textContent("#buildError"), "")
    assert.match(await p.textContent("#quiverState"), /[1-5] shot/)
    assert(await p.isHidden("#results"))
    assert(await p.isHidden("#exportProof"))
    assert(await p.isHidden("#trialResult"))
    assert.deepEqual(errors, [])
    console.log(width, "case retry, package hashes, signed rollback and in-round reload passed")
  } catch (e) {
    console.log(
      errors,
      await p.textContent("#task"),
      await p.textContent("#buildError"),
      await p.textContent("#diagnosis"),
    )
    await p.screenshot({ path: dir + "/" + width + "-failure.png" })
    throw e
  } finally {
    await b.close()
  }
}
