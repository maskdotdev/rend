// No build, SDK, browser or server. Open the packages as delivered and replay each one.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { playCorpus } from "./corpus.mjs"
import { smoke } from "./project.mjs"

const MiB = 1 << 20

// Both pack and check verify the actual player. When reopening a release, one
// Python process also returns the modules so we can play the exact bytes it read.
export function* inspect(project, packages, run) {
  const jobs = packages.map(({ target, arch, artifact, sha256 }) => ({
    target, artifact, sha256, wasm: Boolean(sha256), player: target === "web" ? undefined : [arch, project.title],
  }))
  // Allow for receipts and base64 modules. Native players accept up to 8 MiB
  // unpacked. The web page already contains its entire module in base64.
  let maxBuffer = MiB
  for (const job of jobs) {
    if (job.wasm) maxBuffer += job.target === "web" ? statSync(job.artifact).size : 12 * MiB
  }
  const output = run("python3", ["tools/export/measure.py", "--batch"], { input: JSON.stringify(jobs), maxBuffer })
  const lines = output.trimEnd().split("\n")
  if (lines.length !== jobs.length) throw Error(`measure.py answered ${lines.length} of ${jobs.length} packages`)
  for (const [i, info] of packages.entries()) {
    const { target, arch, version, artifact, sha256 } = info
    const { error, page, ...sizes } = JSON.parse(lines[i])
    if (error) throw Error(`${artifact}: ${error}`)
    if (sha256 && sizes.sha256 !== sha256) throw Error(`Download changed after export at ${artifact}`)
    if (target === "web") {
      const game = JSON.parse(page.game)
      if (arch !== "wasm32" || page.title !== project.title || game?.id !== project.id || game.version !== version ||
          game.arcade !== project.arcade || game.sprites !== project.sprites) {
        throw Error(`The web player in ${artifact} does not match the project or version`)
      }
    }
    const shellLimit = (target === "web" ? 1 : 8) * MiB
    if (sizes.shellBytes > shellLimit) throw Error(`${target} shell exceeds its ${shellLimit} byte budget`)
    if (sizes.contentBytes > 8 * MiB) throw Error(`${target} content exceeds its 8 MiB budget`)
    yield { info, sizes }
  }
}

export function verify(project, { out, version, runs, json }, run) {
  const folder = join(out, project.name, "v" + version)
  if (!existsSync(folder)) throw Error(`No exports in ${folder}. Run ./rend export ${project.name} --version ${version} first.`)
  const names = readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith(".")).map(entry => entry.name).sort()
  if (!names.length) throw Error(`No exports in ${folder}`)
  const packages = names.map(name => {
    const dir = join(folder, name)
    const info = JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8"))
    const key = info.target === "web" ? "web" : info.target + "-" + info.arch
    const filename = info.target === "web" ? "index.html" : project.title + (info.target === "android" ? ".apk" : ".zip")
    if (info.format !== "rend.export.1" || key !== name || info.file !== filename || info.id !== project.id || !info.sha256 ||
        info.renderer !== project.renderer || info.controls !== project.controls || info.version !== version) {
      throw Error(`Unexpected receipt in ${dir}`)
    }
    return { ...info, key, artifact: join(dir, filename) }
  })
  const results = []
  let reference, assets
  for (const { info, sizes } of inspect(project, packages, run)) {
    const { key, artifact } = info
    const { wasm, ...measured } = sizes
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
    results.push({ target: key, artifact, sha256: info.sha256, downloadBytes: info.downloadBytes,
      compressedBytes: info.compressedBytes, playMs: ms })
    if (!json) console.log(`${key} passed in ${ms} ms of play`)
  }
  if (json) console.log(JSON.stringify({ game: project.name, version, results, play: reference }))
  else if (reference) console.log(`${reference.actions} actions × ${runs} per package. Score ${reference.score}. Frame hash ${reference.hash}.`)
}
