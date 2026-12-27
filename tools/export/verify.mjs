// No build, SDK, browser or server. Open the packages as delivered and replay each one.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs"
import { extname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { MAX_MODULE_BYTES } from "../../platform/web/game.mjs"
import { lightBudget } from "./budget.mjs"
import { playCorpus } from "./corpus.mjs"
import { checkLightModule, packAtlas } from "./light.mjs"
import { sha256, smoke } from "./project.mjs"

const MiB = 1 << 20

/** The folder of one package. SDL is the usual player, so only another one adds its name. */
export const packageKey = (target, arch, player) =>
  (target === "web" || target === "online" ? target : `${target}-${arch}`) + (player === undefined ? "" : `-${player}`)

export function downloadName(title, target) {
  if (target === "online") return "site"
  if (target === "web") return "index.html"
  return title + (target === "android" ? ".apk" : ".zip")
}

/** Every file of a folder made for a site. Anything else in it, a link or a wrong name is an error. */
export function siteFiles(folder) {
  const files = join(folder, "files")
  if (!lstatSync(folder).isDirectory() || !isDeepStrictEqual(readdirSync(folder).sort(), ["files", "index.html"]) ||
      !lstatSync(files).isDirectory()) throw Error(`Expected only index.html and files/ in ${folder}`)
  const names = readdirSync(files).sort().map(name => "files/" + name)
  return ["index.html", ...names].map(name => {
    const path = join(folder, name)
    if (!lstatSync(path).isFile()) throw Error(`Expected a regular file at ${path}`)
    const data = readFileSync(path), hash = sha256(data)
    if (name !== "index.html" && name !== "files/" + hash.slice(0, 24) + extname(name)) {
      throw Error(`Unexpected file or wrong hash at ${path}`)
    }
    return { name, bytes: data.length, sha256: hash }
  })
}

// Both pack and check verify the actual player. When reopening a release, one
// Python process also returns the modules so we can play the exact bytes it read.
export function* inspect(project, packages, run) {
  const jobs = packages.map(({ target, arch, player, artifact, sha256 }) => ({
    target, artifact, sha256, wasm: Boolean(sha256),
    player: target === "web" ? undefined : player ? [arch, project.title, player] : [arch, project.title],
  }))
  // Leave room for receipt fields plus each player's module in base64.
  const maxBuffer = MiB + jobs.length * 4 * Math.ceil(MAX_MODULE_BYTES / 3)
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
    const key = packageKey(info.target, info.arch, info.player)
    const filename = downloadName(project.title, info.target)
    if (info.target === "online" || info.format !== "rend.export.1" || key !== name || info.file !== filename || info.id !== project.id || !info.sha256 ||
        (info.player !== undefined && (!["blood", "light"].includes(info.player) || info.target !== "macos" ||
          info.arch !== "arm64" || !project.sprites || !project.arcade)) ||
        info.renderer !== project.renderer || info.controls !== project.controls || info.version !== version) {
      throw Error(`Unexpected receipt in ${dir}`)
    }
    return { ...info, key, artifact: join(dir, filename) }
  })
  // Light stores the atlas in another form. Tie every form in its release to the same source image.
  const png = packages.some(p => p.player === "light") && readFileSync(join(project.home, "assets/atlas.png"))
  const atlases = png && { "atlas.png": sha256(png), "atlas.r8": sha256(packAtlas(png)) }
  const results = []
  let reference, assets
  for (const { info, sizes } of inspect(project, packages, run)) {
    const { key, artifact } = info
    const { wasm, ...measured } = sizes
    for (const [field, value] of Object.entries(measured)) {
      if (!isDeepStrictEqual(info[field], value)) throw Error(`${key} ${field} differs from the receipt`)
    }
    const light = info.player === "light"
    if (!isDeepStrictEqual(info.memory, light ? lightBudget(project, measured.files) : undefined)) {
      throw Error(`${key} memory differs from the receipt`)
    }
    const art = measured.files.filter(f => f.name !== "game.wasm")
    const atlas = art.find(f => f.name.startsWith("atlas."))
    if (atlases && atlas.sha256 !== atlases[atlas.name]) throw Error(`${key} ${atlas.name} differs from the source atlas`)
    if (!light) {
      assets ??= { key, art }
      if (!isDeepStrictEqual(art, assets.art)) throw Error(`${key} and ${assets.key} contain different art or shaders`)
    }
    const bytes = Buffer.from(wasm, "base64")
    if (light) checkLightModule(bytes)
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
