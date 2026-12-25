import { $, download, fmt, request } from "./common.mjs"

export async function digest(payload) {
  const bytes = typeof payload === "string" ? new TextEncoder().encode(payload) : payload
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, "0")).join("")
}

export function downloads(tools) {
  let active,
    blocked = true,
    saving = false,
    mac = false
  const builds = new Map()
  const formats = [
    { id: "offline", target: "web", title: "Web HTML", file: "Quiver.html", path: "/offline" },
    { id: "exportMac", target: "macos", title: "Mac app", file: "Quiver-arm64.zip", path: "/mac" },
  ]
  tools.then((info) => {
    mac = info.mac
    if (!mac) {
      document.querySelector(".exportNote").firstChild.textContent =
        "Only web export is available on this host. Building the Mac app requires Apple silicon. "
    }
    buttons()
  })
  function buttons() {
    $("offline").disabled = blocked || saving
    $("exportMac").disabled = blocked || saving || !mac
    $("exportRun").disabled = blocked || saving
  }
  function receipt() {
    $("exportProof").hidden = !builds.size
    $("receiptList").replaceChildren()
    for (const info of builds.values()) {
      const row = document.createElement("span")
      row.textContent =
        (info.target === "web" ? "Web" : "Mac") +
        " · " +
        fmt(info.downloadBytes) +
        " B · Source " +
        info.sourceHash.slice(0, 12) +
        " · File " +
        info.sha256.slice(0, 12)
      $("receiptList").append(row)
    }
  }
  $("saveReceipts").onclick = () => {
    const report = { game: "quiver", sourceHash: active.hash, packages: [...builds.values()] }
    download(JSON.stringify(report, null, 2), "quiver-exports.json")
  }
  for (const { id, target, title, file, path } of formats) {
    const button = $(id)
    button.onclick = async () => {
      const build = active
      if (saving || blocked || !build) return
      saving = true
      buttons()
      $("packageError").textContent = ""
      button.textContent = "Packaging…"
      try {
        const response = await request(path, JSON.parse(build.source))
        const bytes = await response.arrayBuffer()
        const info = JSON.parse(decodeURIComponent(response.headers.get("X-Rend-Receipt")))
        const sourceHash = response.headers.get("X-Rend-Source")
        if (
          info.target !== target ||
          info.sha256 !== (await digest(bytes)) ||
          bytes.byteLength !== info.downloadBytes ||
          sourceHash !== (await build.digest)
        )
          throw Error("The downloaded game does not match the active build. Try the export again.")
        if (active !== build) return
        builds.set(target, { ...info, sourceHash })
        receipt()
        download(bytes, file)
      } catch (error) {
        if (active === build) $("packageError").textContent = error.message
      } finally {
        saving = false
        button.textContent = title + " ↓"
        buttons()
      }
    }
  }
  return (version, busy) => {
    blocked = busy
    if (version?.source !== active?.source) {
      builds.clear()
      receipt()
      $("packageError").textContent = ""
      active = null
      if (version) {
        const build = (active = { source: version.source, digest: digest(version.source) })
        $("exportSource").textContent = "Checking source…"
        build.digest.then((hash) => {
          build.hash = hash
          if (active === build) {
            $("exportSource").textContent = "Quiver · Source " + hash.slice(0, 12)
            $("exportSource").title = "SHA-256 " + hash
          }
        })
      } else {
        $("exportSource").textContent = "Apply your changes to export this edit."
        $("exportSource").removeAttribute("title")
      }
    }
    buttons()
  }
}

export function renderTrial(log) {
  const [first, , last] = log
  if (!first || !last || first.sha256 !== last.sha256 || first.frameHash !== last.frameHash)
    throw Error("The restored game did not match the original.")
  $("trialLog").replaceChildren()
  for (const row of log) {
    const p = document.createElement("p"),
      image = new Image(),
      name = document.createElement("strong")
    name.textContent = {
      installed: "Original installed",
      updated: "Studio build installed",
      withdrawn: "Original restored",
    }[row.outcome]
    image.src = row.image
    image.alt = name.textContent + " at seed " + row.seed + ", tick " + row.tick
    p.append(
      name,
      image,
      "File " + row.sha256.slice(0, 12),
      document.createElement("br"),
      "Frame " + row.frameHash.slice(0, 12),
    )
    $("trialLog").append(p)
  }
  $("trialResult").querySelector("strong").textContent =
    first.frameHash === log[1].frameHash
      ? "Restored · The original file returned. All three builds drew the same image at this tick."
      : "Restored · The file and frame match the original."
  $("trialResult").hidden = false
  $("trialProof").onclick = () => download(JSON.stringify(log, null, 2), "quiver-rollback.json")
}
