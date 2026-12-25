// This entry point replaces the network transport in the published build.
// Requests with source code and test inputs never leave the browser.
export * from "./runtime.mjs"
import { request as get, binary as bytes, download, $, fmt } from "./runtime.mjs"
const hash = async (data) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    typeof data === "string" ? new TextEncoder().encode(data) : data,
  )
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}
const decode = (base64) => Uint8Array.from(atob(base64), (s) => s.charCodeAt(0))
let siege, catalog
async function openSiege() {
  // Only the shareable, self-contained game is published. Read its payloads as
  // data and drive them with the same web player as the desktop site.
  const page = await (await get("/Grand-Siege.html")).text()
  const payload = (id) => {
    const match = page.match(
      new RegExp('<script type="application/octet-stream" id="' + id + '">([A-Za-z0-9+/=]+)</script>'),
    )
    if (!match) throw Error("The Grand Siege package is incomplete. Refresh to reload it.")
    return decode(match[1])
  }
  const stream = new Blob([payload("battle")]).stream().pipeThrough(new DecompressionStream("deflate"))
  return {
    "/siege.wasm": new Uint8Array(await new Response(stream).arrayBuffer()),
    "/field.rpk": payload("field"),
  }
}
export async function binary(path) {
  if (path === "/siege.wasm" || path === "/field.rpk") return (await (siege ??= openSiege()))[path]
  return bytes(path)
}

function summarize(policy, seed, rows, jobs) {
  const sum = (key) => rows.reduce((n, r) => n + r[key], 0)
  const wins = rows.filter((r) => r.outcome === "win").length
  const losses = rows.filter((r) => r.outcome === "loss").length
  return {
    format: 1,
    game: "riftfall",
    observations: 1,
    seed,
    policy,
    ticks: 14400,
    runs: rows.length,
    jobs,
    wins,
    losses,
    unfinished: rows.length - wins - losses,
    inputs: sum("inputs"),
    metrics: { perfectDodges: sum("dodges"), kills: sum("kills") },
    rows,
    execution: "browser-wasm",
  }
}
async function compare({ a, b, seed, count }) {
  const { project } = await (await get("/riftfall.json")).json()
  const valid = (name) => project.policies.includes(name) && !["eclipse", "breach"].includes(name)
  if (
    !valid(a) ||
    !valid(b) ||
    a === b ||
    ![100, 1000, 5000].includes(count) ||
    !Number.isInteger(seed) ||
    seed < 1 ||
    seed > 999999
  )
    throw Error("Choose two different strategies and a starting seed from 1 to 999,999.")
  const jobs = Math.min(navigator.hardwareConcurrency || 2, 4)
  const workers = [],
    queue = [],
    runs = [[], []]
  let finished = 0
  for (let i = 0; i < count; i += 50)
    for (const [side, policy] of [a, b].entries())
      queue.push({ side, policy, start: seed + i, end: seed + Math.min(count, i + 50) })
  const cancel = document.createElement("button")
  cancel.type = "button"
  cancel.className = "link"
  cancel.id = "stopCampaign"
  cancel.textContent = "Cancel"
  $("compare").after(cancel)
  try {
    await new Promise((resolve, reject) => {
      cancel.onclick = () => reject(Error("Comparison cancelled. Your last results are still here."))
      for (let i = 0; i < jobs; i++) {
        const worker = new Worker("/compare-worker.mjs", { type: "module" })
        workers.push(worker)
        let task
        function next() {
          task = queue.shift()
          if (task) worker.postMessage(task)
        }
        worker.onerror = (e) => reject(Error(e.message || "Riftfall could not start."))
        worker.onmessage = ({ data }) => {
          if (data.error) return reject(Error(data.error))
          const { side } = task
          runs[side].push(...data.rows)
          finished += data.rows.length
          $("compare").textContent = fmt(finished) + " / " + fmt(count * 2) + " fights"
          if (finished === count * 2) resolve()
          else next()
        }
        next()
      }
    })
    return [a, b].map((policy, i) =>
      summarize(
        policy,
        seed,
        runs[i].sort((x, y) => x.seed - y.seed),
        jobs,
      ),
    )
  } finally {
    workers.forEach((w) => w.terminate())
    cancel.remove()
  }
}
async function checkedFile(url, digest) {
  const data = await bytes(url)
  if ((await hash(data)) !== digest)
    throw Error("The downloaded file does not match its build. Refresh and try again.")
  return data
}
async function verifyRollback(url, info, original) {
  const [record, base, updated] = await Promise.all([
    checkedFile(url + "trial.json", info.trial),
    checkedFile("/Quiver.html", original),
    checkedFile(url + "web.bin", info.offline.sha256),
  ])
  const log = JSON.parse(new TextDecoder().decode(record))
  if (log.length !== 3 || log[0].frameHash !== log[2].frameHash)
    throw Error("The original game did not return.")
  for (const [i, step] of log.entries()) {
    const frame = decode(step.image.split(",")[1])
    if (
      step.outcome !== ["installed", "updated", "withdrawn"][i] ||
      !step.presented ||
      step.sha256 !== (await hash(i === 1 ? updated : base)) ||
      step.frameHash !== (await hash(frame))
    )
      throw Error("The game or picture differs from the signed update run.")
  }
  return Response.json(log)
}
export async function request(path, body) {
  if (body === undefined) return get(path)
  if (path === "/compare") return Response.json(await compare(body))
  if (path === "/diagnose") return get("/case.json")
  if (!["/compile", "/trial", "/offline", "/mac"].includes(path)) throw Error("Unknown build action.")
  const id = await hash(JSON.stringify(body))
  const { webHash, builds } = await (catalog ??= get("/builds.json").then((r) => r.json()))
  const info = builds[id]
  if (!info)
    throw Error(
      "That edit needs local Studio. Save code to keep your work, or reset and try a preset. This page runs the 24 precompiled combinations.",
    )
  const url = "/builds/" + id + "/"
  if (path === "/compile") return new Response(await checkedFile(url + "game.wasm", info.preview))
  if (path === "/trial") return verifyRollback(url, info, webHash)
  const receipt = info[path.slice(1)]
  const data = await checkedFile(url + (path === "/mac" ? "mac.zip" : "web.bin"), receipt.sha256)
  return new Response(data, {
    headers: { "X-Rend-Receipt": encodeURIComponent(JSON.stringify(receipt)), "X-Rend-Source": id },
  })
}

// Verify a stock download before saving it, just like an edited Studio build.
// The original anchors also remain usable for copying links or opening a tab.
globalThis.document?.getElementById("packages")?.addEventListener("click", async (event) => {
  const link = event.target.closest("a[download]")
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  if (link.getAttribute("aria-busy") === "true") return
  const status = $("downloadStatus")
  status.hidden = true
  link.setAttribute("aria-busy", "true")
  try {
    const path = new URL(link.href).pathname
    const target = path === "/Quiver.zip" ? "macos" : "web"
    const { builds } = await (await get("/platforms.json")).json()
    const receipt = builds.find((row) => row.target === target)
    const data = await checkedFile(path, receipt.sha256)
    download(data, path.slice(1))
  } catch {
    status.textContent = "Couldn’t verify that game file. Choose the download again to retry."
    status.hidden = false
  } finally {
    link.removeAttribute("aria-busy")
  }
})
