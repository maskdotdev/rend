// Serve the exact release files to real browsers. WebKit negotiates Brotli
// over HTTPS. The private, one-use certificate never leaves the test machine.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer as http } from "node:http"
import { createServer } from "node:https"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { root } from "../../tools/siege/build.mjs"
import { playShowcase } from "./showcase.mjs"
import { driveClock } from "./clients.mjs"

function fixture(serve) {
  const tmp = mkdtempSync(join(tmpdir(), "legions-"))
  const key = join(tmp, "key"), cert = join(tmp, "cert")
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-days", "1", "-nodes",
      "-subj", "/CN=localhost", "-keyout", key, "-out", cert], { stdio: "pipe" })
    return createServer({ key: readFileSync(key), cert: readFileSync(cert) }, serve)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

export async function checkSite(folder, proof, cli) {
  const dir = join(folder, "site")
  const { asset, raw_bytes, brotli_bytes } = cli("showcase", "--site", dir)
  assert.ok(brotli_bytes < 1000000)
  const files = new Map()
  for (const name of ["index.html", asset]) {
    for (const suffix of ["", ".br"]) files.set(name + suffix, readFileSync(join(dir, name + suffix)))
  }
  let mode, receipts
  const serve = (req, res) => {
    const index = req.url === "/"
    if (!index && req.url !== "/" + asset) {
      res.writeHead(404).end()
      return
    }
    const br = mode === "br" && /\bbr\b/.test(req.headers["accept-encoding"] || "")
    const name = index ? "index.html" : asset
    let data = files.get(name + (br ? ".br" : ""))
    if (!index && mode === "damaged") {
      data = Buffer.from(data)
      data[data.length - 1] ^= 1
    }
    const socket = req.socket, start = socket.bytesWritten, log = receipts
    res.setHeader("Content-Type", index ? "text/html; charset=utf-8" : "application/octet-stream")
    res.setHeader("Cache-Control", index ? "no-cache" : "public, max-age=31536000, immutable")
    res.setHeader("Vary", "Accept-Encoding")
    res.setHeader("Content-Length", data.length)
    if (br) res.setHeader("Content-Encoding", "br")
    res.on("finish", () => log.push({ name, br, body: data.length, http: socket.bytesWritten - start }))
    res.end(data)
  }
  const server = fixture(serve)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const local = http(serve)
  try {
    const url = new URL("https://127.0.0.1:" + server.address().port + "/")
    local.listen(0, "127.0.0.1")
    await once(local, "listening")
    const require = createRequire(import.meta.url)
    const playwright = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
    const browsers = []
    for (const name of ["chromium", "webkit"]) {
      const browser = await playwright[name].launch({ headless: true })
      try {
        const cold = {}
        for (mode of ["br", "raw", "damaged"]) {
          receipts = []
          const result = await open(browser, url, mode, proof.mac.demo.frames[0])
          assert.deepEqual(receipts.map(r => r.name), ["index.html", asset])
          assert.ok(receipts.every(r => r.br === (mode === "br")))
          const sum = key => receipts.reduce((total, r) => total + r[key], 0)
          assert.equal(sum("body"), mode === "br" ? brotli_bytes : raw_bytes)
          if (mode === "br") assert.ok(sum("http") < 1000000)
          if (mode !== "damaged") assert.equal(result.encoded_bytes, sum("body"))
          cold[mode] = { ...result, http_bytes: sum("http"), requests: receipts }
        }
        mode = "br"
        receipts = []
        const run = await playShowcase(browser, name, url, proof)
        const reference = proof.web.showcase.browsers.find(b => b.name === name)
        assert.deepEqual(run, reference)
        browsers.push({ name, version: browser.version(), cold, tour: run.tour })
      } finally {
        await browser.close()
      }
      // An ephemeral profile or an untrusted certificate can disable disk
      // caching. Test a fresh, disposable profile on the loopback origin.
      receipts = []
      const modes = await warm(playwright[name], "http://127.0.0.1:" + local.address().port + "/")
      const assets = receipts.filter(r => r.name === asset)
      assert.equal(assets.length, 1, "Repeated transfer of the game and field")
      browsers.at(-1).warm = { modes, asset_requests: assets.length, body_bytes: receipts.reduce((n, r) => n + r.body, 0) }
    }
    return { asset, raw_bytes, brotli_bytes, browsers }
  } finally {
    for (const s of [server, local]) {
      if (!s.listening) continue
      s.close()
      s.closeAllConnections()
      await once(s, "close")
    }
  }
}

async function warm(engine, url) {
  const context = await engine.launchPersistentContext("", { headless: true })
  try {
    const page = await context.newPage()
    const modes = ["watch", "play", "spell", "watch"]
    await page.goto(url)
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[i]
      if (i) {
        const start = await page.evaluate(() => performance.timeOrigin)
        await page.locator('a[href="#' + mode + '"]').click()
        await page.waitForFunction(t => performance.timeOrigin !== t, start)
      }
      await page.waitForFunction(mode =>
        (location.hash.slice(1) || "watch") === mode && document.getElementById(mode === "spell" ? "loading" : "message")?.hidden, mode)
    }
    return modes
  } finally {
    await context.close()
  }
}

async function open(browser, url, mode, expected) {
  // This context is isolated and only loads the loopback fixture above.
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  try {
    await page.addInitScript(driveClock)
    await page.addInitScript(() => {
      const context = CanvasRenderingContext2D.prototype
      const put = context.putImageData
      context.putImageData = function (...args) {
        put.apply(this, args)
        window.first ??= performance.now()
      }
    })
    await page.goto(url.href)
    await page.waitForFunction(() => {
      const panel = document.getElementById("message")
      return panel.hidden || panel.textContent.includes("stopped")
    }, null, { polling: 25, timeout: 15000 })
    if (mode === "damaged") {
      assert.match(await page.locator("#message").innerText(), /Damaged field/)
      assert.equal(await page.evaluate(() => window.first), undefined)
      return { rejected: true }
    }
    const result = await page.evaluate(async () => {
      const entries = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")]
      const sum = key => entries.reduce((n, r) => n + r[key], 0)
      const screen = document.getElementById("battle")
      const pixels = screen.getContext("2d").getImageData(0, 0, screen.width, screen.height).data
      const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map(n => n.toString(16).padStart(2, "0")).join("")
      return { first_canvas_ms: window.first, encoded_bytes: sum("encodedBodySize"), decoded_bytes: sum("decodedBodySize"),
        transfer_bytes: sum("transferSize"), state: await hash(window.battle()), pixels: await hash(pixels) }
    })
    assert.ok(result.first_canvas_ms > 0)
    assert.equal(result.state, expected.state)
    assert.equal(result.pixels, expected.pixels)
    return result
  } finally {
    await page.close()
  }
}
