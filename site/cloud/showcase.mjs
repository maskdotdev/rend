// This entry point replaces the network transport in the published build.
// Requests with source code and test inputs never leave the browser.
export * from "./runtime.mjs"
import { request as get, binary as bytes, $, fmt } from "./runtime.mjs"
const decode = (base64) => Uint8Array.from(atob(base64), (s) => s.charCodeAt(0))
let siege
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
export async function request(path, body) {
  if (body === undefined) return get(path)
  if (path === "/compare") return Response.json(await compare(body))
  if (path === "/diagnose") return get("/case.json")
  throw Error("Unknown build action.")
}
