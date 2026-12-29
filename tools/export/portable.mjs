// Portable session packages use the same Wasm entry points and art as the browser.
// WAMR uses scalar code, and SDL decodes PNG. Neither limitation changes a game.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { constants, crc32, inflateSync } from "node:zlib"
import { backgroundPages } from "../../platform/web/quads.mjs"
import { nativeEncoder, gpuEncoder, gpuAtlases, openAtlas } from "../pixels/lossless.mjs"
import { backgroundBytes, pictureBytes, pictureArea } from "../pixels/packet-art.mjs"
import { playerBudget } from "./budget.mjs"
import { decodeWebP, iconRgb, pngRows } from "./resolver.mjs"
import { encodePng, encodeRows } from "../lib/png.mjs"
import { header } from "../pixels/host.mjs"
import { tapeHeader } from "../pixels/tape.mjs"
import { artwork, library, prepared, sized, streamModule, wasm } from "../pixels/build.mjs"
import { natives, own } from "../lib/natives.mjs"
import { sha256 } from "./project.mjs"

const limit = 16 << 20
const special = {
  Backquote: "GRAVE", BracketLeft: "LEFTBRACKET", BracketRight: "RIGHTBRACKET", Quote: "APOSTROPHE",
  Enter: "RETURN", IntlBackslash: "NONUSBACKSLASH", IntlYen: "INTERNATIONAL3", IntlRo: "INTERNATIONAL1",
  NumpadMultiply: "KP_MULTIPLY", NumpadDivide: "KP_DIVIDE", NumpadEnter: "KP_ENTER",
  NumpadAdd: "KP_PLUS", NumpadSubtract: "KP_MINUS", NumpadDecimal: "KP_PERIOD", NumpadEqual: "KP_EQUALS",
  NumLock: "NUMLOCKCLEAR",
}
function key(code) {
  return "SDL_SCANCODE_" + (special[code] ?? code.replace(/^(Key|Digit|Arrow)/, "").replace(/^Numpad/, "KP_").toUpperCase())
}

// Only a world with a rend.Server has these, and only then does the player compile what goes with them.
function serverHeader(server) {
  if (!server) return ""
  const { part, asks, facts, all } = server, list = pick => `{${facts.map(pick).join(", ")}}`
  return `#define SESSION_SERVER ${part}\n#define SESSION_ASKS ${asks}\n` + (facts.length ? `#define SESSION_FACTS ${facts.length}\n` +
    `#define SESSION_FACT_WORDS ${all}\n#define SESSION_ROWS ${list(({ rows }) => rows)}\n#define SESSION_WIDE ${list(({ wide }) => wide)}\n` : "")
}

export function sessionHeader(project, areas) {
  const pictures = project.pictures
  const bindings = Object.entries(project.bindings).map(([code, mask]) => `[${key(code)}] = ${mask}u`)
  // The SDL preview ABI also defines REND_WORDS, so keep the session constants separate.
  return header(project).replaceAll("#define REND_", "#define SESSION_")
    .replace(/^#define SESSION_KEYS .+$/m, `#define SESSION_KEYS {${bindings.join(", ") || "0"}}`) +
    (pictures ? `#define SESSION_PLACES ${pictures.places}u\n#define SESSION_FIRST ${pictures.first}u\n` +
      `#define SESSION_PICTURES ${pictures.files.length}u\n#define SESSION_CHANNELS ${pictures.fonts ? 1 : 4}u\n` +
      `#define SESSION_ARRIVAL ${pictures.kind}u\n` : "") +
    (pictures?.mipFirst ? "#define SESSION_MIP_FIRST 1\n" : "") +
    (pictures?.residencyMiB ? `#define SESSION_RESIDENCY ${pictures.residencyMiB}u\n#define SESSION_AREAS {0,${(areas ?? pictures.files.map(file => pictureArea(file))).join(",")}}\n` : "") +
    (pictures?.forecast ? `#define SESSION_FORECAST {${pictures.forecast.join(",")}}\n` : "") +
    `#define SESSION_CONTINUOUS ${Number(!!project.messages?.continuous)}\n` + serverHeader(project.messages?.server) +
    `#define SESSION_TOUCH ${Number(project.touch)}\n#define SESSION_ID "${project.id}"\n`
}

// Decode only the backdrop, once at packaging. Keep the original atlas bytes and
// every word of the game's own art. The same conversion checks mixed releases.
export async function portableArt(project, raw) {
  if (!project.presentation || !raw) return raw
  const tail = raw.length - 44, footer = Buffer.from(raw.subarray(tail))
  if (tail < 0 || footer.toString("ascii", 0, 4) !== "RPA1") throw Error("Invalid packet artwork")
  const at = [4, 12, 16, 20].reduce((n, i) => n + footer.readUInt32LE(i), 0)
  const end = at + footer.readUInt32LE(24)
  if (end > tail || tail - end > 3) throw Error("Truncated packet artwork")
  if (at === end || raw[at] !== 82) return raw
  const source = raw.subarray(at, end)
  const pages = backgroundPages(source)
  const converted = []
  let bytes = 0
  for (const page of pages) {
    // Expand only the current page. A bank of 64 rooms must never mean 64 decoded canvases at once.
    const image = page[0] === 137 ? page : portableBackdrop(page)
    bytes += image.length
    if (at + bytes + 44 > limit) throw Error("Portable artwork exceeds 16 MiB")
    converted.push(image)
  }
  const png = source.toString("ascii", 0, 4) === "RBG1" ? backgroundBytes(converted) : converted[0]
  footer.writeUInt32LE(png.length, 24)
  const result = Buffer.concat([raw.subarray(0, at), png, Buffer.alloc(-(at + png.length) & 3), footer])
  if (result.length > limit) throw Error("Portable artwork exceeds 16 MiB")
  return result
}

function portableBackdrop(page) {
  if (page.length < 30 || page.toString("ascii", 0, 4) !== "RIFF" || page.toString("ascii", 8, 16) !== "WEBPVP8 " ||
      (page.readUInt16LE(26) & 16383) > 4096 || (page.readUInt16LE(28) & 16383) > 4096) throw Error("Invalid portable backdrop")
  // This kind of WebP has no alpha. Blood picks a filter for each row, which a painted room needs to become small.
  const { width, height, data } = decodeWebP(page), colors = Buffer.alloc(8 + width * height * 3)
  colors.writeUInt32LE(width, 0)
  colors.writeUInt32LE(height, 4)
  for (let i = 0; i < width * height; i++) data.copy(colors, 8 + i * 3, i * 4, i * 4 + 3)
  return encodeRows(width, height, 3, pngRows(colors), { level: 9, strategy: constants.Z_FILTERED })
}

// Reuse a game's PNG entries in its Mac icon. The other packagers take
// one opaque 1024-pixel square, including for a game with no separate icon.
function largestPng(icns) {
  if (icns.toString("ascii", 0, 4) !== "icns" || icns.readUInt32BE(4) !== icns.length) return
  let best = 0, png
  for (let offset = 8; offset + 8 <= icns.length;) {
    const size = icns.readUInt32BE(offset + 4)
    if (size < 8 || offset + size > icns.length) break
    const entry = icns.subarray(offset + 8, offset + size)
    if (entry.length > 24 && entry.readUInt32BE(0) === 0x89504e47) {
      const width = entry.readUInt32BE(16)
      if (width > best && width <= 1024 && width === entry.readUInt32BE(20)) {
        best = width
        png = entry
      }
    }
    offset += size
  }
  return png
}

async function icon(project, out) {
  const file = join(project.home, "assets/icon.png")
  if (existsSync(file)) return copyFileSync(file, out)
  let png
  if (project.icon) {
    const path = (await prepared(project))?.icon ?? join(project.home, "assets/icon.icns")
    png = largestPng(readFileSync(path))
  }
  const data = iconRgb(png ?? Buffer.alloc(0))
  writeFileSync(out, encodePng({ width: 1024, height: 1024, data, channels: 3 }))
}

/** The name of the machine code that this computer can make for a package, or nothing. Blood builds a library only for the
 *  processor it runs on, besides the devices in natives.mjs. */
export function compiledFor({ name, arch }) {
  const target = `${name}-${arch}`
  return target === own ? "native" : Object.hasOwn(natives, target) ? target : undefined
}

/** What either.c knows a module by. */
function identity(code) {
  let hash = 14695981039346656037n
  for (const byte of code) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n)
  return `#define SESSION_MODULE_BYTES ${code.length}u\n#define SESSION_MODULE_HASH ${hash}u\n`
}

export async function portable(project, platform, version, temp, run, native) {
  if (project.save?.words) throw Error("Bounded saves need the web or native Apple silicon player.")
  if (project.typing) throw Error("The SDL player has no text fields yet. Use --target web.")
  const bundle = join(dirname(temp), "session"), game = join(bundle, "game")
  mkdirSync(game, { recursive: true })
  const source = project, built = await wasm(source, false, true), code = readFileSync(built)
  project = await sized(project, dirname(built))
  const packed = await artwork(project)
  const art = packed && await portableArt(project, inflateSync(readFileSync(packed).subarray(4), { maxOutputLength: limit }))
  writeFileSync(join(game, "game.wasm"), code)
  if (art) writeFileSync(join(game, "game.bin"), art)
  const format = ["ios", "ios-simulator", "android"].includes(platform.name) ? 3 : 1
  const atlases = new Map()
  if (project.presentation?.blocks) {
    gpuAtlases(art, format).forEach((bytes, i) => {
      if (!bytes) return
      const name = `a${i + 1}.rgt`
      writeFileSync(join(game, name), bytes)
      atlases.set(name, sha256(bytes))
    })
  }
  const pages = [], areas = []
  if (project.pictures) {
    const encode = project.pictures.bake ? gpuEncoder(format, (project.pictures.mipFirst ? 8 : 0) + (project.pictures.bake === "smaller" ? 3 : 1)) : nativeEncoder(project.pictures.fonts)
    for (const source of project.pictures.files) {
      const bytes = pictureBytes(source)
      if (project.pictures.residencyMiB) areas.push(pictureArea(source, bytes))
      const page = encode(bytes)
      writeFileSync(join(game, `p${pages.length + 1}.rpi`), page)
      pages.push(sha256(page))
    }
  }
  // The module goes along with its machine code, for `./rend export check` and for the day an update replaces it.
  const target = platform.interpret ? undefined : compiledFor(platform), compiled = target && await library(project, target)
  const host = `${platform.name}-${platform.arch}`
  const streamLibrary = !!project.pictures && !compiled && !platform.interpret && ["macos-x64", "windows-arm64"].includes(host)
  if (streamLibrary) {
    const decoder = await streamModule(host, project.pictures.blocks, project.pictures.bake, project.pictures.residencyMiB)
    copyFileSync(decoder, join(bundle, platform.name === "windows" ? "stream.dll" : "stream.dylib"))
    copyFileSync(join(dirname(decoder), "game.h"), join(bundle, "stream_game.h"))
  } else if (project.pictures && !compiled) {
    const bytes = readFileSync(await streamModule("scalar", project.pictures.blocks, project.pictures.bake, project.pictures.residencyMiB))
    writeFileSync(join(bundle, "stream_code.h"), "static const unsigned char stream_code[] = {\n" +
      bytes.toString("hex").replace(/../g, "0x$&,").replace(/(.{100})/g, "$1\n") + "\n};\n")
  }
  // An edit between the two builds would pair a module with other rules.
  if (built !== await wasm(source, false, true)) throw Error(`${project.title} changed during the export. Run it again.`)
  writeFileSync(join(bundle, "cartridge.h"), sessionHeader(project, areas) + identity(code))
  writeFileSync(join(bundle, "pixel_tape_format.h"), tapeHeader(project))
  writeFileSync(join(bundle, "session.cmake"), [
    "set(REND_SESSION ON)", `set(REND_PACKED ${project.presentation ? "ON" : "OFF"})`,
    `set(REND_QUADS ${project.presentation?.quads ? "ON" : "OFF"})`,
    `set(REND_STREAM ${project.pictures ? "ON" : "OFF"})`,
    `set(REND_OPENING ${project.pictures?.residencyMiB ? "ON" : "OFF"})`,
    `set(REND_BLOCKS ${project.pictures?.blocks ? "ON" : "OFF"})`,
    `set(REND_ATLAS_BLOCKS ${atlases.size ? "ON" : "OFF"})`,
    `set(REND_BAKED ${project.pictures?.bake ? "ON" : "OFF"})`,
    `set(REND_AUDIO ${project.audio ? "ON" : "OFF"})`,
    ...project.messages?.server?.facts.length ? ["set(REND_FACTS ON)"] : [],
    ...compiled ? [`set(REND_COMPILED "${compiled}")`, `set(REND_COMPILED_FILE ${natives[target]?.file ?? "game.a"})`] : [],
    `set(REND_LARGE_ATLAS ${project.presentation?.largeAtlas ? "ON" : "OFF"})`, "",
  ].join("\n"))
  if (platform.name !== "windows" && platform.name !== "linux") await icon(project, join(bundle, "icon.png"))
  native({ ...project, bundle, sprites: project.renderer === "sprites" }, { ...platform, player: "sdl" }, version, dirname(temp), temp)
  const { sizes, module, art: delivered } = inspectPortable(project, { ...platform, target: platform.name, artifact: temp, compiled: !!compiled, streamLibrary }, run)
  const deliveredAtlases = sizes.files.filter(f => f.name.endsWith(".rgt"))
  if (deliveredAtlases.length !== atlases.size || deliveredAtlases.some(f => atlases.get(f.name) !== f.sha256))
    throw Error("The package changed a permanent GPU page")
  if (pages.some((hash, i) => hash !== sizes.files[i + 2]?.sha256)) throw Error("The package changed a streamed picture")
  // Only Android keeps a game's machine code in a file of its own, where it can be told from the player.
  if (platform.name === "android") {
    playerBudget("android", JSON.parse(run("python3", ["tools/export/measure.py", "android", temp, "--parts"])))
  }
  if (!module.equals(code) || (art ? !delivered?.equals(art) : delivered)) throw Error("The package changed the game files")
  return { ...sizes, compiled: !!compiled }
}

export function inspectPortable(project, { target, arch, artifact, compiled, streamLibrary, sha256: expected }, run) {
  const kind = compiled ? "compiled" : streamLibrary ? "stream" : "session"
  const job = { target, artifact, player: [arch, project.title, kind], sha256: expected, wasm: true }
  const { error, wasm, art, ...sizes } = JSON.parse(run("python3", ["tools/export/measure.py", "--batch"],
    { input: JSON.stringify([job]), maxBuffer: 40 << 20 }))
  if (error) throw Error(`${artifact}: ${error}`)
  if (expected && sizes.sha256 !== expected) throw Error(`Download changed after export at ${artifact}`)
  const module = Buffer.from(wasm, "base64"), raw = art && Buffer.from(art, "base64")
  if (!!raw !== !!(project.art || project.presentation) || sizes.files[0].sha256 !== sha256(module) ||
      (raw && (raw.length % 4 || sizes.files[1].sha256 !== sha256(raw)))) throw Error("Invalid session content")
  const pages = sizes.files.filter(f => f.name.endsWith(".rpi"))
  if (pages.length !== (project.pictures?.files.length ?? 0) ||
      pages.some((f, i) => f.name !== `p${i + 1}.rpi` || f.channels !== (project.pictures.fonts ? 1 : 4))) {
    throw Error("Missing or mismatched native pictures")
  }
  const atlases = sizes.files.filter(f => f.name.endsWith(".rgt"))
  if (atlases.length) {
    if (!raw || !project.presentation?.blocks) throw Error("Unexpected permanent GPU pages")
    const { pages, info } = openAtlas(raw)
    const format = ["ios", "ios-simulator", "android"].includes(target) ? 3 : 1
    const levels = info.readUInt32LE(28) ? 1 : 4
    for (const file of atlases) {
      const page = pages[Number(file.name.slice(1, -4)) - 1]
      if (!page || file.format !== format || file.levels !== levels || file.sourceCRC !== crc32(page)) {
        throw Error("Mismatched permanent GPU page " + file.name)
      }
    }
  }
  return { sizes, module, art: raw }
}
