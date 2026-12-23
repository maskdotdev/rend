// No build, SDK, browser or server. Open the packages as delivered and replay each one.
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { playCorpus } from "./corpus.mjs"
import { sha256, smoke } from "./project.mjs"

export function verify(project, { out, version, runs, json }, run) {
  const folder = join(out, project.name, "v" + version)
  if (!existsSync(folder)) throw Error(`No exports in ${folder}. Run ./rend export ${project.name} --version ${version} first.`)
  const results = []
  let reference, assets
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue
    const dir = join(folder, entry.name)
    const info = JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8"))
    const key = info.target === "web" ? "web" : info.target + "-" + info.arch
    const filename = info.target === "web" ? "index.html" : project.title + (info.target === "android" ? ".apk" : ".zip")
    if (info.format !== "rend.export.1" || key !== entry.name || info.file !== filename || info.id !== project.id ||
        info.renderer !== project.renderer || info.controls !== project.controls || info.version !== version) {
      throw Error(`Unexpected receipt in ${dir}`)
    }
    const artifact = join(dir, filename)
    if (sha256(readFileSync(artifact)) !== info.sha256) throw Error(`Download changed after export at ${artifact}`)
    const { wasm, ...measured } = JSON.parse(run("python3", ["tools/export/measure.py", info.target, artifact, "--with-wasm"]))
    for (const [field, value] of Object.entries(measured)) {
      if (!isDeepStrictEqual(info[field], value)) throw Error(`${key} ${field} differs from the receipt`)
    }
    const art = measured.files.filter(f => f.name !== "game.wasm")
    assets ??= art
    if (!isDeepStrictEqual(art, assets)) throw Error(`${key} and ${results[0].target} contain different art or shaders`)
    const bytes = Buffer.from(wasm, "base64")
    const start = performance.now()
    smoke(bytes, project.sprites)
    const example = ["sunskip", "wispwake"].includes(project.name)
    const play = example ? playCorpus(project.name, bytes, { runs }) : null
    if (!example && runs !== 1) throw Error(`No repeatable corpus registered for ${project.name}`)
    const ms = +(performance.now() - start).toFixed(2)
    reference ??= play
    if (!isDeepStrictEqual(play, reference)) throw Error(`${key} diverged from ${results[0].target} during play`)
    results.push({ target: key, artifact, sha256: info.sha256, bytes: info.compressedBytes, playMs: ms })
    if (!json) console.log(`${key} passed in ${ms} ms of play`)
  }
  if (!results.length) throw Error(`No exports in ${folder}`)
  if (json) console.log(JSON.stringify({ game: project.name, version, results, play: reference }))
  else if (reference) console.log(`${reference.actions} actions × ${runs} per package. Score ${reference.score}. Frame hash ${reference.hash}.`)
}
