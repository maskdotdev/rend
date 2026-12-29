// Packs the signed Mac app of a session game, opens one again and plays the code inside it before its window can open.
// ./rend export does everything else in Blood.
import { createHash } from "node:crypto"
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { inflateSync } from "node:zlib"
import { artwork, native } from "./build.mjs"

const ART_LIMIT = 16 << 20
const TICKS = 1200, MARK = 240, HOLD = 8 // a mark hashes the whole state, and a random input lasts HOLD ticks
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")
const file = (name, bytes) => ({ name, bytes: bytes.length, sha256: sha256(bytes) })
const need = (passed, message) => { if (!passed) throw Error(message) }

/** Writes the app as a ZIP to `temp` and returns its measurements. */
export async function packApp(project, version, temp, run) {
  const art = await artwork(project), app = await native(project, { version })
  run("zip", ["-q", "-9", "-X", "-r", temp, basename(app)],
    { cwd: dirname(app), env: { ZIPOPT: "", COPYFILE_DISABLE: "1" } })
  const files = [file(project.title, readFileSync(join(app, "Contents/MacOS", project.title))), ...art ? [file("game.rpk", readFileSync(art))] : []]
  const dir = mkdtempSync(join(tmpdir(), "rend-check-"))
  try {
    const { sizes } = openApp(project, { version, artifact: temp }, dir, run)
    need(isDeepStrictEqual(sizes.files, files), "macos changed the game files during packaging")
    return sizes
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Unpacks a finished app into an empty folder and checks it. Returns its measurements, its program and the file with its
 *  unpacked art. */
export function openApp(project, { version, artifact, sha256: expected }, dir, run) {
  const data = readFileSync(artifact), hash = sha256(data)
  need(!expected || hash === expected, `Download changed after export at ${artifact}`)
  try {
    const { sizes, ...parts } = unpack(project, version, data, artifact, dir, run)
    need(data.length < project.downloadLimit, `the download has ${data.length} bytes and must stay under ${project.downloadLimit}`)
    return { ...parts, sizes: { sha256: hash, downloadBytes: data.length, ...sizes } }
  } catch (error) {
    throw Error(`${artifact}: ${error.message}`, { cause: error })
  }
}

function unpack(project, version, data, artifact, dir, run) {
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
  let packed = Buffer.alloc(0), raw = packed
  if (project.art || project.presentation) {
    packed = readFileSync(join(dir, contents, "Resources/game.rpk"))
    raw = inflateSync(packed.subarray(4), { maxOutputLength: ART_LIMIT })
    need(raw.length === packed.readUInt32LE(0), "the art has another size than it declares")
  }
  const art = join(dir, "art.bin")
  writeFileSync(art, raw)
  return {
    exe, art,
    sizes: { installedBytes: unpacked.reduce((sum, path) => sum + lstatSync(path).size, 0), compressedBytes: data.length,
      shellBytes: data.length - packed.length, contentBytes: packed.length,
      files: [file(project.title, code), ...(packed.length ? [file("game.rpk", packed)] : [])] },
  }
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

/** Loads a small library into the packaged app. It plays before main, then exits. The loop is that of module_play.blood, and
 *  both have to stay the same: every policy plays every seed, followed by a run of random input, and seed 1 also draws. The
 *  lines read "policy seed tick hash". */
export function playApp(project, exe, art, seeds, dir, run) {
  const library = join(dir, "probe.dylib")
  run("xcrun", ["clang", "-x", "c", "-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", "-dynamiclib", "-o", library, "-"], { input: probe })
  const { words = 0, history, width, height, backdrop, keys, policies } = project
  const output = run(exe, [art, words, history, width, height, Number(backdrop), keys, policies.length, seeds, project.tape.magic.length, project.frameWords ?? 0, project.typed ? 1 : words, project.typed ? 3 : 0, project.frameSpan ?? 0].map(String),
    { env: { DYLD_INSERT_LIBRARIES: library }, maxBuffer: 256 << 20 })
  return output.trimEnd().split("\n")
}
