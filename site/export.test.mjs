// Exercise a known, reproducible source edit. Inspect the actual artifacts
// supplied by the browser. Only this local test starts the controlled Mac build.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { unzipSync, strFromU8 } from "fflate"
import { chromium } from "playwright"

process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
const out = mkdtempSync(resolve(".rend/site/packages-"))
const hash = (data) => createHash("sha256").update(data).digest("hex")
console.log(out)
const b = await chromium.launch()
const p = await b.newPage({
  viewport: { width: 1440, height: 900 },
  colorScheme: "light",
  reducedMotion: "reduce",
})
p.setDefaultTimeout(95000)
const errors = []
p.on("pageerror", (e) => errors.push(e.message))
async function download(id) {
  const [d] = await Promise.all([p.waitForEvent("download"), p.click("#" + id)])
  const path = resolve(out, d.suggestedFilename())
  await d.saveAs(path)
  return readFileSync(path)
}
try {
  await p.goto(origin + "/#build")
  await p.click("#advancedStudio")
  await p.waitForSelector("#compile:enabled")
  const pixels = () => p.locator("#quiver").evaluate((c) => c.toDataURL())
  const old = await pixels()
  await p.click("#bigger")
  await p.waitForFunction(() => document.querySelector("#revision").textContent.includes("02 ready"))
  assert.notEqual(await pixels(), old)
  const archive = unzipSync(await download("project"))
  const files = {}
  for (const file of ["package.blood", "export.json", "src/quiver.blood", "src/view.blood"]) {
    const original = readFileSync("examples/quiver/" + file, "utf8")
    const expected =
      file === "src/quiver.blood"
        ? original
            .replace("const RING: i32 = 13", "const RING: i32 = 22")
            .replace("const CENTER: i32 = 4", "const CENTER: i32 = 8")
        : original
    const text = strFromU8(archive["quiver/" + file])
    assert.equal(text, expected)
    files[file] = text
  }
  const sourceHash = hash(JSON.stringify(files))
  const bytes = { web: await download("offline") }
  const mac = process.platform === "darwin" && process.arch === "arm64"
  if (mac) bytes.macos = await download("exportMac")
  else assert(await p.isDisabled("#exportMac"))
  const { packages, sourceHash: reported } = JSON.parse(await download("saveReceipts"))
  assert.equal(sourceHash, reported)
  assert.deepEqual(
    packages.map((r) => r.target),
    Object.keys(bytes),
  )
  for (const receipt of packages) {
    const target = receipt.target
    const name = target === "macos" ? "Quiver.zip" : "index.html"
    assert.equal(receipt.file, name)
    assert.equal(receipt.version, 2)
    assert.equal(receipt.sourceHash, sourceHash)
    assert.equal(hash(bytes[target]), receipt.sha256)
    const folder = resolve(out, "quiver/v2", target === "macos" ? "macos-arm64" : "web")
    mkdirSync(folder, { recursive: true })
    writeFileSync(resolve(folder, name), bytes[target])
    writeFileSync(resolve(folder, "receipt.json"), JSON.stringify(receipt))
  }
  await p.locator("#exports").evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
  await p.screenshot({ path: resolve(out, "builds.png") })
  // The project and manifests are the originals. Only the ring size changed.
  const report = JSON.parse(
    execFileSync(
      "./rend",
      ["export", "check", "quiver", "--version", "2", "--out", out, "--runs", "100", "--json"],
      { encoding: "utf8" },
    ),
  )
  assert.equal(report.play.runs, 100)
  assert.equal(report.results.length, packages.length)
  for (const row of report.results) assert(packages.some((p) => p.sha256 === row.sha256))
  writeFileSync(resolve(out, "verification.json"), JSON.stringify(report, null, 2))
  console.log(
    "Larger rings",
    sourceHash,
    report.results.map((r) => [r.target, r.downloadBytes]),
    report.play,
  )
  await p.click("#trial")
  await p.waitForSelector("#trialResult:visible")
  const log = JSON.parse(await download("trialProof"))
  assert.equal(log[1].sha256, hash(bytes.web))
  assert.notEqual(log[1].frameHash, log[0].frameHash)
  assert.equal(log[0].frameHash, log[2].frameHash)
  assert.equal(log[0].sha256, log[2].sha256)
  await p.locator("#trialLog").evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
  await p.screenshot({ path: resolve(out, "rollback.png") })
  console.log(
    "Installed, updated, withdrawn",
    log.map((r) => [r.sha256.slice(0, 12), r.frameHash.slice(0, 12)]),
  )
  assert.deepEqual(errors, [])
} catch (e) {
  console.error(
    await p.innerText("#trialLog"),
    await p.innerText("#packageError"),
    await p.innerText("#buildError"),
  )
  await p.screenshot({ path: resolve(out, "error.png") })
  throw e
} finally {
  await b.close()
}
