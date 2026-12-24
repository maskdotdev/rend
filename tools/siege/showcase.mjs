// The showcase shares one game and one field among the tour, free play,
// the one-spell drill and the replay library. No menu ships by default.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { brotliCompressSync, brotliDecompressSync, inflateSync } from "node:zlib"
import { paths, root, savePreview, webParts } from "./build.mjs"
import { drillTape, recording } from "./search.mjs"

const web = file => readFileSync(join(root, "platform/web", file), "utf8")
const example = name => join(root, "examples/siege/cases", name + ".json")
const sha = bytes => createHash("sha256").update(bytes).digest("hex")

export function showcase(wasm, agent, { save, site }) {
  const drill = web("drill.html").match(/<style>[\s\S]*?<\/main>/)?.[0]
  if (!drill) throw new Error("Could not find the drill layout")
  const tape = drillTape(agent, example("last-stand")).toString("base64")
  const replays = {}
  for (const [key, name] of [["commander", "commander"], ["rescue", "rescue"], ["flawless", "legions"]]) {
    replays[key] = recording(agent, example(name), true).toString("base64")
  }
  const delivery = site ? streaming(wasm) : embedded(wasm)
  const parts = {
    ...delivery.parts,
    drill, tape, replays: JSON.stringify(replays),
    challenge: web("drill.mjs").replace("export ", ""),
    recorder: web("siege-case.mjs").replace("export ", ""),
    controls: web("legions.mjs").replace("export ", ""),
  }
  const page = web("legions.html").replace(/{{(\w+)}}/g, (_, key) => {
    if (!Object.hasOwn(parts, key)) throw new Error("Unknown showcase field " + key)
    return parts[key]
  })
  if (site) return writeSite(site, page, delivery)
  if (Buffer.byteLength(page) >= 1536 * 1024) throw new Error("The offline showcase exceeds 1.5 MiB")
  const bytes = /\.zip$/i.test(save) ? compress(page) : page
  return { file: savePreview("Emberfall.html", bytes, save) }
}

function embedded(wasm) {
  const { host, codeBytes, wasm: program, art } = webParts("siege", paths(true).out, wasm)
  const data = (name, bytes) => `<script type="application/octet-stream" id="${name}">${bytes}</script>`
  const assets = data("program", program) + "\n" + data("art", art)
  return { parts: { host, codeBytes, assets, network: "", load: "undefined" } }
}

// Don't base64-encode the game or deflate its assets twice over HTTP.
// The program goes first, so Wasm can start up before the field has arrived.
function streaming(wasm) {
  const program = readFileSync(wasm)
  const packed = readFileSync(join(paths(true).out, "field.rpk"))
  const art = inflateSync(packed.subarray(4), { maxOutputLength: 2 * 1024 ** 2 })
  if (art.length !== 4 * packed.readUInt32LE()) throw new Error("Invalid field length")
  const body = Buffer.concat([program, art])
  const name = "legions-" + sha(body).slice(0, 24) + ".bin"
  const args = [name, program.length, art.length / 4, sha(program), sha(art)]
  const parts = {
    host: web("siege.mjs").replace("export ", ""),
    codeBytes: program.length, assets: "",
    network: web("legions-stream.mjs").replace("export ", ""),
    load: "() => loadLegions(..." + JSON.stringify(args) + ")",
  }
  return { parts, name, body }
}

function writeSite(site, page, { name, body }) {
  const files = [["index.html", Buffer.from(page)], [name, body]]
  const compressed = files.map(([file, data]) => {
    const br = brotliCompressSync(data)
    if (!brotliDecompressSync(br).equals(data)) throw new Error("Failed Brotli round trip for " + file)
    return [file + ".br", br]
  })
  const total = rows => rows.reduce((sum, [, data]) => sum + data.length, 0)
  const bytes = total(compressed)
  if (bytes >= 1000000) throw new Error(`Legions needs ${bytes} bytes over HTTP with Brotli, budget 1 MB`)
  mkdirSync(site)
  for (const [file, data] of [...files, ...compressed]) writeFileSync(join(site, file), data, { flag: "wx" })
  return { file: join(site, "index.html"), asset: name, raw_bytes: total(files), brotli_bytes: bytes }
}

function compress(page) {
  const local = join(root, ".rend/deps/legions-zip", process.platform === "win32" ? "Scripts/python.exe" : "bin/python3")
  const python = process.env.REND_PYTHON || (existsSync(local) ? local : "python3")
  const result = spawnSync(python, [join(root, "tools/siege/compact.py")],
    { input: page, maxBuffer: 1536 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || "The ZIP builder stopped")
  if (!result.stdout.length || result.stdout.length >= 1024 ** 2) throw new Error("Invalid showcase ZIP size")
  return result.stdout
}
