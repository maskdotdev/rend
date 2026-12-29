// Packages session games, then checks the finished downloads. A check never compiles
// the game. It plays the module inside the page, and the code inside the signed Mac app before its
// window can open, and requires the same states and pixels from both.
import { createHash } from "node:crypto"
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { crc32, gzipSync, inflateSync } from "node:zlib"
import { embedded, pageHost } from "../lib/embed.mjs"
import { artwork, native, root, wasm, web } from "./build.mjs"
import { computer, keep, revision } from "./evidence.mjs"

export { content } from "./build.mjs"
import { alike, openAtlas, lighter, fontPage, webGpuPage } from "./lossless.mjs"
import { checkPictureFile, pictureBytes } from "./packet-art.mjs"
import { machine, pictureMessage, usedWords } from "./machine.mjs"
import { playerFor, players } from "../export/targets.mjs"
import { called } from "../export/project.mjs"
import { downloadName, packageKey, siteFiles } from "../export/verify.mjs"
import { inspectPortable, portable, portableArt } from "../export/portable.mjs"

const MODULE_LIMIT = 8 << 20, ART_LIMIT = 16 << 20
const TICKS = 1200, MARK = 240, HOLD = 8 // a mark hashes the whole state, and a random input lasts HOLD ticks
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")
const file = (name, bytes) => ({ name, bytes: bytes.length, sha256: sha256(bytes) })
const need = (passed, message) => { if (!passed) throw Error(message) }
const stamp = ({ id }, version) => `<meta name="rend-export" content="${id} ${version}">`

export function accept(project, { targets, player }, decisions) {
  need(!player || ["session", "portable", "sdl"].includes(player),
    `--player ${player} needs a legacy cartridge. Use --player session for ${project.title}`)
  decisions ??= players(project, player)
  for (const target of targets) {
    if (playerFor(decisions, target) !== "portable") continue
    target.player = "portable"
    if (target.name === "macos" && target.arch === "arm64") target.key = packageKey(target.name, target.arch, target.player)
  }
}

/** The pictures that a game asks for in its first second, before anyone has pressed or said anything. A visit fetches them at once. */
export async function firstPictures(project) {
  const world = await machine(project), asked = new Set()
  world.reset(1)
  for (let tick = 0; tick < 60; tick++) {
    world.tick(0, 0, 0, world.arrivals())
    for (const place of world.places) if (place & 0x3fffffff) asked.add(place & 0x3fffffff)
  }
  let bytes = 0
  for (const id of asked) {
    const file = project.pictures.files[id - 1]
    bytes += project.pictures.bake ? webGpuPage(pictureBytes(file), project.pictures.bake, project.pictures.mipFirst).length : project.pictures.fonts ? fontPage(pictureBytes(file)).length : statSync(join(root, file)).size
  }
  const route = project.pictures.forecast
  if (route) {
    let prefetchBytes = 0
    // An unused route hint fetches just its prefix. Charge it against the
    // first-second allowance even if the game requests no pictures at all.
    for (const id of new Set([route[0], ...Array.from(asked, file => route[file])])) {
      if (!id || asked.has(id)) continue
      const data = webGpuPage(pictureBytes(project.pictures.files[id-1]), project.pictures.bake, true)
      if (data.toString("ascii",0,4) === "RMP1") prefetchBytes += 24 + data.readUInt32LE(16)
    }
    return { count: asked.size, bytes: bytes + prefetchBytes, prefetchBytes }
  }
  return { count: asked.size, bytes }
}

/** Writes one package to `temp` and returns its measurements. */
export async function make(project, target, version, temp, run, nativeBundle) {
  const { name, arch } = target
  if (target.player === "portable") return portable(project, target, version, temp, run, nativeBundle)
  let files
  const browser = name === "web" || name === "online", art = await artwork(project), block = art && readFileSync(art)
  const packed = art ? [file("game.rpk", browser && project.presentation?.quads ? lighter(block) : block)] : []
  if (browser) {
    const online = name === "online", source = await web(project, { online }), page = readFileSync(source, "utf8")
    need(page.split("<title>").length === 2, "The page needs one title")
    if (online) cpSync(join(dirname(source), "files"), join(temp, "files"), { recursive: true })
    writeFileSync(online ? join(temp, "index.html") : temp, page.replace("<title>", stamp(project, version) + "\n<title>"))
    files = [file("game.wasm", readFileSync(await wasm(project))), ...packed]
  } else {
    const app = await native(project, { version })
    run("zip", ["-q", "-9", "-X", "-r", temp, basename(app)],
      { cwd: dirname(app), env: { ZIPOPT: "", COPYFILE_DISABLE: "1" } })
    files = [file(project.title, readFileSync(join(app, "Contents/MacOS", project.title))), ...packed]
  }
  const first = name === "online" && project.pictures && { firstPictures: await firstPictures(project) }
  return inspect(project, { target: name, arch, version, artifact: temp }, run, ({ sizes }) => {
    need(isDeepStrictEqual(sizes.files, files), `${name} changed the game files during packaging`)
    return { ...sizes, ...first }
  })
}

// Check the bytes actually delivered. This path must work with the
// compiler and source artwork absent, including malformed downloads.
// The checker runs with neither the source images nor the compiler.
// Check all records, including mips that a particular replay never sampled.
function checkBaked(bytes, prefix = false) {
  const codec = bytes.readUInt32LE(12)
  need(prefix ? codec === 1 && bytes.readUInt32LE(16) === bytes.length-24 : codec === 17 || codec === 33,
    "invalid browser block format")
  const w = bytes.readUInt32LE(4), h = bytes.readUInt32LE(8)
  need(w && h && w <= 4096 && h <= 4096 && !(w%32 || h%32), "invalid GPU dimensions")
  let at = prefix ? 24 : 16
  for (const level of prefix ? [3] : codec === 33 ? [2,1,0] : [0,1,2,3]) {
    const width = w >> level, height = h >> level, step = (65536/width) & ~3
    for (let y = 0; y < height; y += step) {
      need(at+8 <= bytes.length, "truncated GPU picture")
      const size = bytes.readUInt32LE(at), band = bytes.subarray(at+8,at+8+size)
      need(size && size <= 70000 && band.length === size && crc32(band) === bytes.readUInt32LE(at+4), "damaged GPU strip")
      const {buffer,engine} = inflateSync(band, {info:true,maxOutputLength:65536})
      need(buffer.length === width*Math.min(step,height-y) && engine.bytesWritten === size, "invalid GPU strip length")
      at += size+8
    }
  }
  need(at === bytes.length, "unexpected bytes after GPU picture")
}

function checkAtlases(page, art) {
  const { pages, info } = openAtlas(art)
  const levels = info.readUInt32LE(28) ? 1 : 4
  const seen = new Set()
  for (const [,index,size,encoded] of page.matchAll(/<script type="application\/octet-stream" id="atlas(\d+)" data-bytes="(\d+)">([^<]*)<\/script>/g)) {
    const compressed = Buffer.from(encoded, "base64")
    const { buffer: raw, engine } = inflateSync(compressed, { info: true, maxOutputLength: 4096*4096*85/64+28 })
    need(engine.bytesWritten === compressed.length, "unexpected data after GPU atlas")
    need(!seen.has(index) && pages[index] && raw.length === Number(size) && raw.length >= 28, "invalid GPU atlas")
    seen.add(index)
    const w = raw.readUInt32LE(4), h = raw.readUInt32LE(8)
    need(raw.toString("ascii",0,4) === "RGT1" && w && h && w <= 4096 && h <= 4096 && !(w%32 || h%32) &&
      raw.readUInt32LE(12) === 1 && raw.readUInt32LE(16) === levels && raw.length === 28+w*h*(levels===1 ? 1 : 85/64) &&
      raw.readUInt32LE(20) === crc32(pages[index]) && raw.readUInt32LE(raw.length-4) === crc32(raw.subarray(0,-4)), "damaged GPU atlas")
  }
}

function checkDownload(project, name, bytes, prefix) {
  const blocks = bytes.toString("ascii",0,4) === "RPI2"
  if (prefix) {
    need(project.pictures.mipFirst && prefix.toString("ascii",0,4) === "RMP1" &&
      prefix.readUInt32LE(20) === crc32(bytes), "mismatched preview")
    checkBaked(prefix, true)
    if (blocks) need(bytes.readUInt32LE(12) === 33 && bytes.subarray(4,12).equals(prefix.subarray(4,12)), "wrong mip detail")
  } else if (blocks) need(bytes.readUInt32LE(12) !== 33, "missing mip preview")
  if (project.pictures.bake && bytes.toString("ascii",0,4) === "RPI2") return checkBaked(bytes)
  if (!project.pictures.fonts) return checkPictureFile(name, bytes)
  const { buffer, engine } = inflateSync(bytes, { info: true, maxOutputLength: 8 + 4096 * 4096 })
  need(engine.bytesWritten === bytes.length && buffer.length >= 8 && buffer.readUInt32BE() === 0x52384431,
    "invalid font page stream")
  const w = buffer.readUInt16LE(4), h = buffer.readUInt16LE(6)
  need(w && h && !(w % 8 || h % 8) && w <= 4096 && h <= 4096 && buffer.length === 8 + w * h,
    "invalid font page dimensions")
}

function inspectPage(project, version, data, site) {
  const page = data.toString("utf8")
  need(Buffer.from(page).equals(data), "the page is not UTF-8")
  const titles = [...page.matchAll(/<title>([^<]*)<\/title>/g)].map(match =>
    match[1].replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code)))
  const stamps = page.match(/<meta name="rend-export"[^>]*>/g)
  need(isDeepStrictEqual(titles, [project.display]) && isDeepStrictEqual(stamps, [stamp(project, version)]),
    "the page does not match the project or version")
  const bundles = [...page.matchAll(/<script\b[^>]*\bid="bundle"[^>]*>([^<]*)<\/script>/g)]
  need(bundles.length === 1, `expected one game bundle, found ${bundles.length}`)
  // Each zlib stream knows its own end. An offline page has padding after the last one.
  const text = bundles[0][1], pieces = site && JSON.parse(text)
  const bundle = site ? Buffer.concat(pieces.map(([name, size]) => {
    need(site.files.some(file => file.name === name && file.bytes === size), `${name} is missing or has another size than the page expects`)
    return site.read(name)
  })) : embedded(text)
  const stream = (from, maxOutputLength) => {
    const { buffer, engine } = inflateSync(bundle.subarray(from), { info: true, maxOutputLength })
    return { bytes: buffer, end: from + engine.bytesWritten }
  }
  const module = stream(0, MODULE_LIMIT)
  let { end } = module, art
  if (project.art || project.presentation) {
    const from = end
    art = stream(from + 4, ART_LIMIT)
    need(art.bytes.length === bundle.readUInt32LE(from), "the art has another size than it declares")
    end = art.end
    art.packed = bundle.subarray(from, end)
  }
  if (project.sounds) {
    const { bytes, end: after } = stream(end, ART_LIMIT), list = 4 + bytes.readUInt32LE(0)
    const recordings = JSON.parse(bytes.toString("utf8", 4, list))
    need(isDeepStrictEqual(recordings.map(([name]) => name), Object.keys(project.sounds.recordings)) &&
      recordings.reduce((sum, [, size]) => sum + size, list) === bytes.length, "the page holds other recordings than the project")
    end = after
  }
  need(bundle.length - end < 6 && bundle.subarray(end).every(byte => byte === 0), "the bundle has data after the game")
  const files = [file("game.wasm", module.bytes), ...(art ? [file("game.rpk", art.packed)] : [])]
  if (project.presentation?.blocks) checkAtlases(page,art.bytes)
  if (site) return { module: module.bytes, art: art?.bytes, sizes: { files, ...inspectSite(project, page, pieces, site) } }
  const compressedBytes = gzipSync(data, { level: 9 }).length
  let shell = page.replace(text, "").replace(/<script type="application\/octet-stream" id="atlas\d+" data-bytes="\d+">[^<]*<\/script>/g, "")
  if (project.pictures) {
    const prefixes = new Map()
    shell = shell.replace(/<script type="application\/octet-stream" id="mip(\d+)">([^<]*)<\/script>/g, (_, id, data) => {
      need(!prefixes.has(id), "duplicate mip preview")
      prefixes.set(id, Buffer.from(data, "base64"))
      return ""
    })
    let count = 0
    shell = shell.replace(/<script type="application\/octet-stream" id="picture(\d+)">([^<]*)<\/script>/g, (_, id, data) => {
      const file = project.pictures.files[count++]
      need(file && Number(id) === count, "the page has a missing or invalid picture")
      checkDownload(project, file, Buffer.from(data, "base64"), prefixes.get(id))
      prefixes.delete(id)
      return ""
    })
    need(!prefixes.size && count === project.pictures.files.length, "the page is missing pictures")
  }
  if (project.music) {
    let count = 0
    shell = shell.replace(/<script type="audio\/mpeg" id="music(\d+)">([^<]*)<\/script>/g, (_, id, data) => {
      const header = Buffer.from(data.slice(0, 4), "base64")
      need(Number(id) === count++ && header[0] === 255 && header[1] === 251, "the page has a missing or invalid music piece")
      return ""
    })
    need(count >= project.music.tracks.length, "the page is missing music")
  }
  const shellBytes = gzipSync(shell, { level: 9 }).length
  return {
    module: module.bytes, art: art?.bytes,
    sizes: { installedBytes: data.length, compressedBytes, shellBytes, contentBytes: compressedBytes - shellBytes, files },
  }
}

// The page and its unpacked script name every file they will ever ask for. The game opens with those that the page asks for in its
// head. Recordings of sounds follow after the first picture.
function inspectSite(project, page, pieces, { files, read }) {
  const opening = { page: files[0].bytes }
  for (const [i, [name, size]] of pieces.entries()) if (page.includes(`<link rel="preload" href="${name}"`)) opening[["code", project.art || project.presentation ? "artwork" : "sounds", "sounds"][i]] = size
  const script = pageHost(page)
  const asked = script.match(/files\/[0-9a-f]{24}\.(png|webp|mp3|r8|rpi|mip)/g) ?? []
  const named = new Set([...asked, ...page.match(/files\/[0-9a-f]{24}\.bin/g)])
  need(named.size === files.length - 1 && files.slice(1).every(({ name }) => named.has(name)), "the page and the files beside it disagree")
  const pictures = asked.filter(name => !/\.(mp3|mip)$/.test(name)), music = asked.filter(name => name.endsWith(".mp3"))
  need(pictures.length === (project.pictures?.files.length ?? 0), "the page is missing pictures")
  need(music.length >= (project.music?.tracks.length ?? 0), "the page is missing music")
  // Preserve the file-to-preview association, even for repeated pictures.
  // A bag of valid checksums would also accept two swapped URLs.
  const prefixes = project.pictures?.mipFirst
    ? JSON.parse(script.match(/\bpreviews:(\[[^\]]*\])/)?.[1] ?? "[]") : []
  need(!project.pictures?.mipFirst || prefixes.length === pictures.length, "missing mip table")
  need(isDeepStrictEqual(prefixes.filter(Boolean), asked.filter(name => name.endsWith(".mip"))), "invalid mip table")
  for (const [i,name] of pictures.entries()) {
    need(name.endsWith(".r8") === !!project.pictures.fonts, "wrong picture type")
    checkDownload(project, name, read(name), prefixes[i] && read(prefixes[i]))
  }
  for (const name of music) need(read(name).readUInt16BE() === 0xfffb, "the page has an invalid music piece")
  const downloadBytes = files.reduce((sum, { bytes }) => sum + bytes, 0), contentBytes = downloadBytes - files[0].bytes
  const shellBytes = gzipSync(page, { level: 9 }).length
  return { site: files, opening, initialBytes: Object.values(opening).reduce((a, b) => a + b), downloadBytes, installedBytes: downloadBytes,
    compressedBytes: shellBytes + contentBytes, shellBytes, contentBytes }
}

function inspectApp(project, version, data, artifact, dir, run) {
  need(process.platform === "darwin" && process.arch === "arm64", "check the Mac package on an Apple silicon Mac")
  const app = `${project.display}.app`, contents = app + "/Contents/"
  const expected = ["Info.plist", "MacOS/" + project.title, "_CodeSignature/CodeResources",
    ...(project.art || project.presentation ? ["Resources/game.rpk"] : []), ...(project.icon ? ["Resources/Game.icns"] : [])]
    .map(name => contents + name).sort()
  // Compare the raw names before anything reaches the disk. The zip tool writes UTF-8 without saying so.
  const names = run("python3", ["-I", "-c", `import json, sys, zipfile
names = [(e.orig_filename, e.flag_bits & 2048) for e in zipfile.ZipFile(sys.argv[1]).infolist()]
print(json.dumps([name if utf8 else name.encode("cp437").decode() for name, utf8 in names]))`, artifact])
  const entries = JSON.parse(names).map(name => name.normalize("NFC"))
  const folders = entries.filter(name => name.endsWith("/"))
  need(isDeepStrictEqual(entries.filter(name => !name.endsWith("/")).sort(), expected.map(name => name.normalize("NFC"))) &&
    folders.every(folder => expected.some(name => name.normalize("NFC").startsWith(folder)) ||
      folder === contents + "Resources/"), "the ZIP does not hold exactly one complete app")
  run("ditto", ["-x", "-k", artifact, dir])
  const unpacked = expected.map(name => join(dir, name))
  need(unpacked.every(path => lstatSync(path).isFile()), "the app has a link or special file")
  const exe = join(dir, contents, "MacOS", project.title), code = readFileSync(exe)
  need(code.length > 32 && code.readUInt32LE(0) === 0xfeedfacf && code.readUInt32LE(4) === 0x0100000c &&
    code.readUInt32LE(12) === 2 && lstatSync(exe).mode & 0o100, "the app has no arm64 executable")
  const plist = JSON.parse(run("plutil", ["-convert", "json", "-o", "-", join(dir, contents, "Info.plist")]))
  for (const [key, value] of Object.entries({ CFBundleExecutable: project.title, CFBundleIdentifier: project.id,
    CFBundleDisplayName: project.display, CFBundleVersion: String(version),
    CFBundleIconFile: project.icon ? "Game.icns" : undefined })) {
    need(plist[key] === value, `Info.plist has ${key} ${plist[key]}, expected ${value}`)
  }
  run("codesign", ["--verify", "--strict", "--deep", join(dir, app)])
  let art, packed = Buffer.alloc(0)
  if (project.art || project.presentation) {
    packed = readFileSync(join(dir, contents, "Resources/game.rpk"))
    art = inflateSync(packed.subarray(4), { maxOutputLength: ART_LIMIT })
    need(art.length === packed.readUInt32LE(0), "the art has another size than it declares")
  }
  return {
    exe, art,
    sizes: { installedBytes: unpacked.reduce((sum, path) => sum + lstatSync(path).size, 0), compressedBytes: data.length,
      shellBytes: data.length - packed.length, contentBytes: packed.length,
      files: [file(project.title, code), ...(art ? [file("game.rpk", packed)] : [])] },
  }
}

/** Opens a finished package and passes `use` its parts. An unpacked app lasts only until `use` returns. */
export function inspect(project, { target, arch, version, artifact, sha256: expected }, run, use) {
  const site = target === "online" && { files: siteFiles(artifact), read: name => readFileSync(join(artifact, name)) }
  const data = readFileSync(site ? join(artifact, "index.html") : artifact), hash = sha256(data)
  need(!expected || hash === expected, `Download changed after export at ${artifact}`)
  const dir = mkdtempSync(join(tmpdir(), "rend-check-"))
  try {
    const page = site || target === "web"
    need(arch === (page ? "wasm32" : "arm64"), `there is no ${target} player for ${arch}`)
    const parts = page ? inspectPage(project, version, data, site) : inspectApp(project, version, data, artifact, dir, run)
    const { initialBytes: bytes = data.length } = parts.sizes
    need(bytes < project.downloadLimit, `the download has ${bytes} bytes and must stay under ${project.downloadLimit}`)
    return use({ ...parts, dir, sizes: { sha256: hash, downloadBytes: data.length, ...parts.sizes } })
  } catch (error) {
    throw Error(`${artifact}: ${error.message}`, { cause: error })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Play. The two loops below must stay the same, one for each kind of player. Every policy plays every
// seed, followed by a run of random input. Seed 1 also draws. Both print "policy seed tick hash" lines.
const fold = (hash, word) => Math.imul(hash ^ word, 16777619) >>> 0

function playModule(project, bytes, art, seeds) {
  const module = new WebAssembly.Module(bytes)
  need(WebAssembly.Module.imports(module).length === 0, "game.wasm must not import anything")
  const { exports: game } = new WebAssembly.Instance(module)
  game.__wasm_call_ctors()
  const { history, width, height, keys: valid, policies, typed } = project, area = width * height
  // A struct counts as one element. Its run waits for a press unless a script plays it.
  const words = project.words ?? game.rend_size() / 4, span = typed ? 1 : words, source = typed ? 3 : 0
  const sizes = [words, history, words, 16, (art?.length ?? 0) / 4, project.backdrop ? area : 0, project.frameWords ?? area]
  const at = sizes.map(size => game.blood_alloc(Math.max(size, 1) * 4, 16) >>> 0)
  need(at.every(pointer => pointer && pointer % 16 === 0), "game.wasm could not allocate its buffers")
  if (art) new Uint8Array(game.memory.buffer).set(art, at[4])
  const [r, h, p, o, a, wall, pixels] = at.map((pointer, i) => [pointer, sizes[i]])
  const session = [r[0], span, ...h, p[0], span]
  const view = ([pointer, size]) => new Uint32Array(game.memory.buffer, pointer, size)
  const must = (name, ...values) => {
    need(game["rend_" + name](...values.flat()) === 1, `rend_${name} refused seed ${seed}, policy ${policy}, tick ${tick}`)
  }
  const open = version => {
    for (const part of [r, h, p, o]) view(part).fill(0)
    return game.rend_open(seed, 0, version, 0, ...session, ...o) === 1
  }
  let seed = 1, policy = 0, tick = 0, version = project.tape.magic.length
  must("prepare", a, wall)
  const places = project.pictures && view(h).subarray(-project.pictures.places)
  const inbox = places && view(h).subarray(34 + project.messages.words)
  const lines = [`version ${version}`]
  for (policy = 0; policy <= policies.length; policy++) for (seed = 1; seed <= seeds; seed++) {
    tick = 0
    need(open(version), `rend_open refused seed ${seed}`)
    let hash = 2166136261, random = (seed * 8191 + policy) >>> 0 || 1, keys = 0, x = 0, y = 0
    for (tick = 1; tick <= TICKS; tick++) {
      if (policy < policies.length) keys = game.rend_agent(r[0], span, policy, ...h) >>> 0
      else if (tick % HOLD === 1) {
        for (const shift of [13, -17, 5]) random = (random ^ (shift > 0 ? random << shift : random >>> -shift)) >>> 0
        keys = random & valid
        x = random % width
        y = (random >>> 8) % height
      }
      if (places) view(h)[32] = pictureMessage(project.pictures.kind, places, inbox)?.length ?? 0
      must("advance", keys, x, y, source, session, o)
      const answer = view(o)
      need((answer[1] & ~valid) === 0 && (!(answer[0] & 512) || answer[4] + words <= history),
        `rend_advance returned invalid keys or a state outside its history at tick ${tick}`)
      for (let i = 0; i < 8; i++) hash = fold(hash, answer[i])
      if (tick % MARK) continue
      for (const part of [r, h]) for (const word of view(part)) hash = fold(hash, word)
      hash = fold(hash, game.rend_profile(r[0], span))
      if (seed === 1) {
        must("draw", session, a, wall, 256, pixels[0], project.frameSpan ?? pixels[1], o)
        const frame = view(pixels)
        if (project.presentation) {
          const used = usedWords(frame)
          need(frame[32] > 0 && used <= frame.length, "Invalid packet count")
          for (const word of frame.subarray(0, used)) hash = fold(hash, word)
        } else {
          for (const pixel of frame) hash = fold(hash, (pixel & 255) << 16 | pixel & 0xff00 | pixel >>> 16 & 255)
        }
      }
      lines.push(`${policy} ${seed} ${tick} ${hash}`)
    }
  }
  return lines
}

const probe = `
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
typedef uint32_t u32;
typedef struct { u32 *at; size_t size; } Part;
static _Noreturn void fail(const char *what) { fprintf(stderr, "%s\\n", what); fflush(stderr); _exit(1); }
static void *find(const char *name) { void *f = dlsym(RTLD_MAIN_ONLY, name); if (!f) fail(name); return f; }
static Part part(size_t size) { u32 *at = aligned_alloc(16, ((size ? size : 1) * 4 + 15) & ~(size_t)15); if (!at) fail("memory"); return (Part){ at, size }; }
static u32 fold(u32 hash, u32 word) { return (hash ^ word) * 16777619u; }
#define P(part) part.at, part.size
#define WORLD(part) part.at, span
__attribute__((constructor)) static void play(int argc, char **argv) {
    if (argc != 15) fail("arguments");
    const u32 packets = (u32)strtoul(argv[11], NULL, 10);
    const size_t span = strtoul(argv[12], NULL, 10); // elements in a world
    const u32 source = (u32)strtoul(argv[13], NULL, 10);
    const size_t list = strtoul(argv[14], NULL, 10); // elements in a frame that holds a list, or 0
    u32 n[8];
    for (int i = 0; i < 8; i++) n[i] = (u32)strtoul(argv[i + 2], NULL, 10);
    const u32 words = n[0] ? n[0] : ((u32 (*)(void))find("rend_size"))() / 4, history = n[1], width = n[2], height = n[3], backdrop = n[4], valid = n[5], policies = n[6], seeds = n[7];
    u32 (*rend_open)(u32, u32, u32, u32, u32 *, size_t, u32 *, size_t, u32 *, size_t, u32 *, size_t) = find("rend_open");
    u32 (*rend_advance)(u32, u32, u32, u32, u32 *, size_t, u32 *, size_t, u32 *, size_t, u32 *, size_t) = find("rend_advance");
    u32 (*rend_prepare)(u32 *, size_t, u32 *, size_t) = find("rend_prepare");
    u32 (*rend_draw)(const u32 *, size_t, const u32 *, size_t, const u32 *, size_t, const u32 *, size_t, u32 *, size_t, u32,
        u32 *, size_t, u32 *, size_t) = find("rend_draw");
    u32 (*rend_agent)(const u32 *, size_t, u32, u32 *, size_t) = find("rend_agent");
    u32 (*rend_profile)(const u32 *, size_t) = find("rend_profile");
    FILE *file = fopen(argv[1], "rb");
    if (!file || fseek(file, 0, SEEK_END)) fail("art");
    const size_t bytes = (size_t)ftell(file), area = (size_t)width * height;
    Part r = part(words), h = part(history), p = part(words), o = part(16), a = part(bytes / 4), wall = part(backdrop ? area : 0), pixels = part(packets ? packets : area);
    memset(wall.at, 0, wall.size * 4);
    memset(pixels.at, 0, pixels.size * 4);
    rewind(file);
    if (fread(a.at, 1, bytes, file) != bytes) fail("art");
    const u32 version = (u32)strtoul(argv[10], NULL, 10);
#define OPEN(seed) (memset(r.at, 0, r.size * 4), memset(h.at, 0, h.size * 4), memset(p.at, 0, p.size * 4), memset(o.at, 0, 64), \\
    rend_open(seed, 0, version, 0, WORLD(r), P(h), WORLD(p), P(o)) == 1)
    if (rend_prepare(P(a), P(wall)) != 1) fail("rend_prepare refused the art");
    printf("version %u\\n", version);
    for (u32 policy = 0; policy <= policies; policy++) for (u32 seed = 1; seed <= seeds; seed++) {
        if (!OPEN(seed)) fail("rend_open refused a seed");
        u32 hash = 2166136261u, random = seed * 8191 + policy, keys = 0, x = 0, y = 0;
        if (!random) random = 1;
        for (u32 tick = 1; tick <= ${TICKS}; tick++) {
            if (policy < policies) keys = rend_agent(WORLD(r), policy, P(h));
            else if (tick % ${HOLD} == 1) {
                random ^= random << 13; random ^= random >> 17; random ^= random << 5;
                keys = random & valid; x = random % width; y = (random >> 8) % height;
            }
            if (rend_advance(keys, x, y, source, WORLD(r), P(h), WORLD(p), P(o)) != 1) fail("rend_advance refused an input");
            for (int i = 0; i < 8; i++) hash = fold(hash, o.at[i]);
            if (tick % ${MARK}) continue;
            for (size_t i = 0; i < r.size; i++) hash = fold(hash, r.at[i]);
            for (size_t i = 0; i < h.size; i++) hash = fold(hash, h.at[i]);
            hash = fold(hash, rend_profile(WORLD(r)));
            if (seed == 1) {
                if (rend_draw(WORLD(r), P(h), WORLD(p), P(a), P(wall), 256, pixels.at, list ? list : pixels.size, P(o)) != 1) fail("rend_draw refused a state");
                if (packets) {
                    const size_t used = 40 + (list ? 8 * (size_t)(pixels.at[32] + pixels.at[33]) + 4 * (size_t)pixels.at[38] : 12 * (size_t)pixels.at[32]);
                    if (!pixels.at[32] || used > packets) fail("invalid packet count");
                    for (size_t i = 0; i < used; i++) hash = fold(hash, pixels.at[i]);
                } else {
                    for (size_t i = 0; i < area; i++) hash = fold(hash, pixels.at[i] & 0xffffff);
                }
            }
            printf("%u %u %u %u\\n", policy, seed, tick, hash);
        }
    }
    fflush(stdout);
    _exit(0);
}`

/** Loads a small library into the packaged app. It plays before main, then exits. */
function playApp(project, exe, art, seeds, dir, run) {
  const library = join(dir, "probe.dylib"), data = join(dir, "art.bin")
  writeFileSync(data, art ?? "")
  run("xcrun", ["clang", "-x", "c", "-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", "-dynamiclib", "-o", library, "-"], { input: probe })
  const { words = 0, history, width, height, backdrop, keys, policies } = project
  const output = run(exe, [data, words, history, width, height, Number(backdrop), keys, policies.length, seeds, project.tape.magic.length, project.frameWords ?? 0, project.typed ? 1 : words, project.typed ? 3 : 0, project.frameSpan ?? 0].map(String),
    { env: { DYLD_INSERT_LIBRARIES: library }, maxBuffer: 256 << 20 })
  return output.trimEnd().split("\n")
}

/** Checks every package in a version folder against its receipt and against the others. */
export async function verify(project, { out, version, runs, json }, run) {
  const folder = join(out, project.name, "v" + version)
  const names = existsSync(folder) ? readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith(".")).map(entry => entry.name).sort() : []
  need(names.length, `No exports in ${folder}. Run ./rend export ${called(project)} --version ${version} first.`)
  const lines = 1 + (project.policies.length + 1) * runs * (TICKS / MARK), results = []
  let reference, assets, packedAssets
  for (const name of names) {
    const dir = join(folder, name), info = JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8"))
    const web = name === "web" || name === "online", portable = info.player === "portable"
    const target = portable ? info.target : web ? name : "macos"
    const arch = portable ? info.arch : web ? "wasm32" : "arm64"
    const key = packageKey(target, arch, portable && target === "macos" && arch === "arm64" ? "portable" : undefined)
    const artifact = join(dir, downloadName(project.title, target))
    const identity = { format: "rend.export.1", id: project.id, version, target, arch,
      renderer: project.renderer, controls: project.controls, file: basename(artifact) }
    need(name === key && /^[0-9a-f]{64}$/.test(info.sha256) && (portable ? !web : info.player === undefined) &&
      Object.entries(identity).every(([key, value]) => isDeepStrictEqual(info[key], value)), `Unexpected receipt in ${dir}`)
    const inspectOne = portable ? (project, info, run, use) => use(inspectPortable(project, info, run)) : inspect
    const raw = inspectOne(project, { ...info, artifact }, run, ({ sizes, module, exe, art, dir }) => {
      for (const [field, value] of Object.entries(sizes)) {
        need(isDeepStrictEqual(info[field], value) || field === "opening" && !info.opening, `${name} ${field} differs from the receipt`) // the first ones had none
      }
      const start = performance.now()
      const play = module ? playModule(project, module, art, runs) : playApp(project, exe, art, runs, dir, run)
      need(play.length === lines, `${name} stopped after ${play.length} of ${lines} marks`)
      const playMs = +(performance.now() - start).toFixed(2), packed = sizes.files.find(file => file.name === "game.rpk")
      reference ??= { name, play }
      if (!portable) {
        packedAssets ??= { packed, art }
        need(isDeepStrictEqual(packed, packedAssets.packed) || project.presentation?.quads && alike(art, packedAssets.art),
          `${name} and ${reference.name} contain different art`)
      }
      const wrong = play.findIndex((line, i) => line !== reference.play[i])
      if (wrong >= 0) {
        const [policy, seed, tick] = play[wrong].split(" ")
        throw Error(`diverged from ${reference.name} by tick ${tick} of seed ${seed}, ${project.policies[policy] ?? "random input"}`)
      }
      results.push({ target: name, artifact, sha256: info.sha256, downloadBytes: info.downloadBytes,
        compressedBytes: info.compressedBytes, playMs })
      if (!json) console.log(`${name} passed in ${playMs} ms of play`)
      return art
    })
    if (raw && names.some(n => n !== "web" && n !== "online" && n !== "macos-arm64")) {
      const art = portable ? raw : await portableArt(project, raw)
      assets ??= art
      need(assets.equals(art) || project.presentation?.quads && alike(assets, art), `${name} and ${reference.name} contain different presentation data`)
    }
  }
  const play = { runs, ticks: (project.policies.length + 1) * runs * TICKS, rules: Number(reference.play[0].split(" ")[1]),
    hash: sha256(reference.play.join("\n")).slice(0, 16) }
  // For ./rend proof. It binds the replay to the exact packages by their digests.
  keep("proof", project.name, { schema: "rend.replay.1", game: project.name, version, at: new Date().toISOString(), host: computer(), revision: revision(), play,
    results: results.map(({ target, sha256 }) => ({ target, sha256 })) })
  if (json) console.log(JSON.stringify({ game: project.name, version, results, play }))
  else console.log(`${play.ticks} ticks per package under rules ${play.rules}. Play hash ${play.hash}.`)
}
