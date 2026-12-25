// Exercise the published Studio adapter independently of the native builder.
// Keep these examples literal so a changed preset cannot silently drop a build.
import { strict as assert } from "node:assert"
import { chromium, webkit } from "playwright"

const base = process.env.REND_SITE_URL || "http://127.0.0.1:8789"
let reference
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" })
    const writes = []
    page.on("request", (r) => {
      if (r.method() !== "GET") writes.push(r.method() + " " + r.url())
    })
    await page.goto(base + "/#build")
    await page.click("#advancedStudio")
    await page.waitForSelector("#compile:enabled")
    const runs = await page.evaluate(async () => {
      const { game, request } = await import("/common.mjs")
      const stock = await (await fetch("/source.json")).json()
      const results = []
      for (const [ring, center] of [
        [13, 4],
        [22, 4],
        [22, 8],
      ]) {
        for (const blue of [false, true]) {
          for (const aim of [6, 2]) {
            for (const fixed of [false, true]) {
              const files = { ...stock }
              files["src/quiver.blood"] = files["src/quiver.blood"]
                .replace("RING: i32 = 13", "RING: i32 = " + ring)
                .replace("CENTER: i32 = 4", "CENTER: i32 = " + center)
                .replace("AIM: i32 = 6", "AIM: i32 = " + aim)
              if (fixed)
                files["src/quiver.blood"] = files["src/quiver.blood"].replace(
                  "if policy == LEAD {",
                  "if policy == LEAD || policy == SNAP {",
                )
              if (blue)
                files["src/view.blood"] = files["src/view.blood"]
                  .replace("0x1d1a45", "0x061837")
                  .replace("0x9c4470", "0x1750a1")
                  .replace("0xffb070", "0x7fffe9")
                  .replace("0x64325f", "0x204488")
                  .replace("0x3a2350", "0x11264f")
                  .replace("0x2f8f83", "0xe23d50")
              const [module, web, mac, trial] = await Promise.all(
                ["/compile", "/offline", "/mac", "/trial"].map((path) => request(path, files)),
              )
              const id = web.headers.get("X-Rend-Source")
              if (!id || id !== mac.headers.get("X-Rend-Source")) throw Error("Package sources differ")
              const log = await trial.json()
              const info = JSON.parse(decodeURIComponent(web.headers.get("X-Rend-Receipt")))
              if (log[1].sha256 !== info.sha256) throw Error("The trial used a different web build")
              const sim = await game("quiver", false, new Uint8Array(await module.arrayBuffer()))
              sim.reset(2, sim.startProfile(0))
              for (let n = 0; n < 14400 && sim.outcome() === "running"; n++) sim.tick(sim.agent(0))
              results.push({ id, outcome: sim.outcome(), hash: sim.codec.worldHash(sim.s) })
            }
          }
        }
      }
      return results
    })
    assert.equal(new Set(runs.map((r) => r.id)).size, 24)
    assert(runs.every((run) => ["win", "loss"].includes(run.outcome)))
    assert.deepEqual(writes, [])
    if (reference) assert.deepEqual(runs, reference)
    else reference = runs
    console.log(engine.name(), "24 games completed, 48 export receipts and 24 rollback records checked")
  } finally {
    await browser.close()
  }
}
console.log("Both browsers agree on all 24 final game states. No source posted.")
