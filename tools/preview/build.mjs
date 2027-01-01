// Builds immutable preview revisions. Every published file is named by a hash of
// what produced it and appears complete, so hosts can load any name they are given.
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { bloodCache } from "../lib/tools.mjs"
import { gameProfile } from "./game-profile.mjs"

const KiB = 1024
const MiB = 1024 * KiB
const MODULE_LIMIT = 8 * MiB
const SHADER_LIMIT = 128 * KiB
const IMAGE_LIMIT = 16 * MiB
const SOURCE_LIMIT = 4 * MiB
const IMAGE_SIDE = 4096

export const PREVIEW_WORKSPACE = gameProfile("wispwake").workspace
// Blood 0.0.19 wrote invalid Wasm for this scene without --opt 1. 0.0.26 writes valid Wasm, but nobody has played it.
// Keep the two compiler stores separate and use the fast valid profile for each.
const NATIVE = ["--dev", "--opt", "1"]
const PORTABLE = ["--dev", "--opt", "1", "--target", "wasm32-unknown-unknown"]

const MATERIAL_RANGES = { water: [0, 4], glow: [0, 4], exposure: [0.2, 2], hue: [-3.142, 3.142] }
const PNG_START = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex")
const WASM_START = Buffer.from("0061736d01000000", "hex")

// Wasm is always built because native sessions replay through it. `web` therefore
// needs no extra output. Games may share `dir`. Each has its own compiler workspaces,
// and its workspace manifest and source paths are part of the game hash.
export function createBuilder({ root, dir, native, interpreter = false, game = "wispwake" }) {
  const profile = gameProfile(game)
  const assetPaths = [profile.vert, profile.frag, profile.lake, profile.atlas, profile.material]
  const rend = join(root, "rend")
  const suffix = native ? librarySuffix() : null
  let toolchain, compiler
  const textures = new Map()

  // A rule or shader edit needn't reread megabytes of scenery. This cache is
  // bounded to the two most recent images, including during a failed build.
  async function texture(input, width, height) {
    const last = textures.get(input.path)
    if (last?.stamp === input.stamp) return last
    const bytes = await read(root, input, IMAGE_LIMIT)
    checkImage(input.path, bytes, width, height)
    const image = { stamp: input.stamp, bytes, name: digest(bytes) }
    textures.set(input.path, image)
    return image
  }

  async function gameInputs() {
    const trees = await Promise.all(profile.trees.map((tree) => listSources(root, tree, true)))
    return [...assetPaths, ...profile.packages, ...trees.flat()]
  }

  return async function build(timing = {}) {
    compiler ??= (await run(rend, ["blood-path", "--prepare"])).trim()
    toolchain ??= await run(compiler, ["--version"])
    return publishing(root, dir, gameInputs, async (inputs, stage) => {
      const assets = new Map(inputs.slice(0, assetPaths.length).map((input) => [input.path, input]))
      const load = (path, limit) => read(root, assets.get(path), limit)
      const [vert, frag, lake, atlas, materialText, sources] = await Promise.all([
        load(profile.vert, SHADER_LIMIT),
        load(profile.frag, SHADER_LIMIT),
        texture(assets.get(profile.lake)),
        texture(assets.get(profile.atlas), 1024, 512),
        load(profile.material, SHADER_LIMIT),
        readSources(root, inputs.slice(assetPaths.length)),
      ])
      const material = parseMaterial(profile.material, materialText)

      const target = `${process.platform}-${process.arch} wasm32-unknown-unknown`
      // Windows and phones use the scalar interpreter. All clients in that session
      // must receive and verify the same module, including the browser.
      const wasmCPU = interpreter ? "-mno-simd128" : process.env.BLOOD_CPU
      const cpu = wasmCPU ? [wasmCPU] : []
      const names = {
        game: digest("game", toolchain, target, profile.workspace, ...NATIVE, ...PORTABLE, ...cpu, ...sources),
        vert: digest(vert),
        frag: digest(frag),
        lake: lake.name,
        atlas: atlas.name,
      }

      const files = []
      const add = async (name, make) => {
        if (files.includes(name) || (await isFile(join(dir, name)))) return
        await make(join(stage, name))
        files.push(name)
      }
      await add(`${names.vert}.vert`, (file) => writeFile(file, vert))
      await add(`${names.frag}.frag`, (file) => writeFile(file, frag))
      await add(`${names.lake}.png`, (file) => writeFile(file, lake.bytes))
      await add(`${names.atlas}.png`, (file) => writeFile(file, atlas.bytes))

      async function compile(target, flags, extension) {
        await add(names.game + extension, async file => {
          const start = performance.now()
          const cwd = join(dir, profile.store, "." + target)
          await syncSources(cwd, profile, sources)
          const env = { ...process.env }
          if (target === "wasm" && wasmCPU) env.BLOOD_CPU = wasmCPU
          const linker = join(root, ".rend/llvm/bin/wasm-ld")
          if (target === "wasm" && !env.BLOOD_WASM_LD && await isFile(linker)) env.BLOOD_WASM_LD = linker
          await run(rend, ["tools", target], { env }).catch(({ message }) => {
            throw new Error(message.replace(/^[^]*?\nrend: /, ""))
          })
          await run(compiler, ["build", "--db", bloodCache, profile.entry, ...flags, "--emit", "cdylib", "-o", file], { cwd, env })
          await checkModule(file, target === "wasm" ? WASM_START : undefined)
          timing[target + 'CompileMs'] = Math.round(performance.now() - start)
        })
      }
      // Wait for both writers before removing the stage, including on a bad edit.
      const jobs = [compile("wasm", PORTABLE, ".wasm")]
      if (native) jobs.push(compile("native", NATIVE, suffix))
      const failed = (await Promise.allSettled(jobs)).find(step => step.status === "rejected")
      if (failed) throw failed.reason

      const revision = digest("revision", ...Object.values(names), JSON.stringify(material))
      return { files, result: { revision, ...names, material } }
    })
  }
}

// Build the exact bytes that were hashed. Each persistent preview workspace has
// one writer. Preserve unchanged mtimes so the compiler can reuse its work.
async function syncSources(cwd, profile, sources) {
  const wanted = new Map()
  for (let i = 0; i < sources.length; i += 2) wanted.set(sources[i], sources[i + 1])
  wanted.set("workspace.blood", Buffer.from(profile.workspace))
  for (const tree of profile.trees) {
    await mkdir(join(cwd, tree), { recursive: true })
    for (const name of await listSources(cwd, tree, true)) {
      if (!wanted.has(name)) await rm(join(cwd, name))
    }
  }
  await Promise.all([...wanted].map(async ([name, data]) => {
    const file = join(cwd, name)
    try {
      if (data.equals(await readFile(file))) return
    } catch (e) {
      if (e.code !== "ENOENT") throw e
      await mkdir(dirname(file), { recursive: true })
    }
    await writeFile(file, data)
  }))
}

// Compiles platform/desktop into dir and returns the executable's absolute path.
export async function buildDesktop({ root, dir }) {
  const gl = { darwin: ["-framework", "OpenGL"], linux: ["-lGL", "-ldl"] }[process.platform]
  if (!gl) throw new Error(`The desktop preview does not support ${process.platform}`)
  const [compiler, sdl, sdlFlags, png] = await Promise.all([
    run("cc", ["--version"]),
    run("pkg-config", ["--modversion", "sdl3"]),
    run("pkg-config", ["--cflags", "--libs", "sdl3"]),
    findPNG(),
  ])
  const options = ["-O2", "-std=c11", "-Wall", "-Wextra", "-Werror", "-DGL_SILENCE_DEPRECATION", ...png.options]
  const libraries = [...splitFlags(sdlFlags), ...png.libraries, ...gl]

  const name = await publishing(root, dir, desktopInputs, async (inputs, stage) => {
    const units = inputs.filter(({ path }) => path.endsWith(".c")).map(({ path }) => join(root, path))
    if (!units.length) throw new Error("platform/desktop has no C sources")
    const sources = await readSources(root, inputs)
    const target = `${process.platform}-${process.arch}`
    const name = `desktop-${digest(target, compiler, sdl, png.version, ...options, ...libraries, ...sources)}`
    if (await isFile(join(dir, name))) return { files: [], result: name }
    await run("cc", [...options, ...units, "-o", join(stage, name), ...libraries])
    return { files: [name], result: name }
  })
  return join(dir, name)
}

// libpng 1.6 only makes large screenshots faster, so without it SDL saves them.
async function findPNG() {
  try {
    const [version, flags] = await Promise.all([
      run("pkg-config", ["--modversion", "libpng16"]),
      run("pkg-config", ["--cflags", "--libs", "libpng16"]),
    ])
    return { version, options: ["-DREND_LIBPNG"], libraries: splitFlags(flags) }
  } catch {
    return { version: "", options: [], libraries: [] }
  }
}

// Runs work in a private stage, then publishes its files only if no input changed
// meanwhile. An edit also explains a failure, so staleness wins over other errors.
async function publishing(root, dir, listInputs, work) {
  const before = await snapshot(root, listInputs)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(dir, ".stage-"))
  try {
    let output, failure
    try {
      output = await work(before, stage)
    } catch (error) {
      failure = error
    }
    const after = await snapshot(root, listInputs).catch(() => [])
    if (before.length !== after.length || before.some((input, i) => input.stamp !== after[i].stamp)) {
      const stale = new Error("Sources changed during the build", { cause: failure })
      stale.code = "STALE_BUILD"
      throw stale
    }
    if (failure) throw failure
    for (const file of output.files) await publish(join(stage, file), join(dir, file))
    return output.result
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

// Linking is atomic and never replaces a file that a host may have open.
async function publish(from, to) {
  try {
    await link(from, to)
  } catch (error) {
    if (error.code !== "EEXIST") throw error
  }
}

// ctime catches an edit that is undone before the build finishes.
async function snapshot(root, listInputs) {
  const paths = await listInputs(root)
  return Promise.all(
    paths.map(async (path) => {
      const info = await stat(join(root, path), { bigint: true })
      if (!info.isFile()) throw new Error(`${path} is not a file`)
      return { path, size: Number(info.size), stamp: `${path}:${info.dev}:${info.ino}:${info.size}:${info.ctimeNs}` }
    }),
  )
}

function desktopInputs(root) {
  return listSources(root, "platform/desktop", false)
}

async function listSources(root, tree, recursive) {
  const names = await readdir(join(root, tree), { recursive })
  return names
    .filter((name) => /\.(blood|[chm])$/.test(name) && !name.endsWith("_tests.blood") && !basename(name).startsWith("."))
    .sort()
    .map((name) => join(tree, name))
}

async function readSources(root, inputs) {
  const contents = await Promise.all(inputs.map((input) => read(root, input, SOURCE_LIMIT)))
  return inputs.flatMap((input, i) => [input.path, contents[i]])
}

async function read(root, { path, size }, limit) {
  if (size === 0 || size > limit) throw new Error(`${path} is ${size} bytes, expected 1 to ${limit}`)
  return readFile(join(root, path))
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile()
  } catch (error) {
    if (error.code === "ENOENT") return false
    throw error
  }
}

async function checkModule(file, start) {
  if (!(await isFile(file))) throw new Error(`The compiler did not write ${basename(file)}`)
  const { size } = await stat(file)
  if (size === 0 || size > MODULE_LIMIT) {
    throw new Error(`${basename(file)} is ${size} bytes, expected 1 to ${MODULE_LIMIT}`)
  }
  if (start && !(await readFile(file)).subarray(0, start.length).equals(start)) {
    throw new Error(`${basename(file)} is not a WebAssembly module`)
  }
}

// Requiring the end chunk rejects an image that is still being saved.
function checkImage(path, data, width, height) {
  if (data.length < 45 || !data.subarray(0, 16).equals(PNG_START) || !data.subarray(-12).equals(PNG_END)) {
    throw new Error(`${path} is not a complete PNG`)
  }
  const w = data.readUInt32BE(16)
  const h = data.readUInt32BE(20)
  if (width ? w !== width || h !== height : !w || !h || w > IMAGE_SIDE || h > IMAGE_SIDE) {
    const expected = width ? `${width}x${height}` : `at most ${IMAGE_SIDE}x${IMAGE_SIDE}`
    throw new Error(`${path} is ${w}x${h}, expected ${expected}`)
  }
}

function parseMaterial(path, data) {
  let material
  try {
    material = JSON.parse(data.toString("utf8"))
  } catch (error) {
    throw new Error(`${path}: ${error.message}`, { cause: error })
  }
  if (material === null || typeof material !== "object" || Array.isArray(material)) {
    throw new Error(`${path} must be an object`)
  }
  const unknown = Object.keys(material).find((key) => !Object.hasOwn(MATERIAL_RANGES, key))
  if (unknown !== undefined) throw new Error(`${path}: unknown key ${JSON.stringify(unknown)}`)
  return Object.entries(MATERIAL_RANGES).map(([key, [low, high]]) => {
    const value = material[key]
    if (typeof value !== "number" || !(value >= low && value <= high)) {
      throw new Error(`${path}: ${key} must be a number from ${low} to ${high}`)
    }
    return value
  })
}

// Length prefixes keep neighbouring parts from running together.
function digest(...parts) {
  const hash = createHash("sha256")
  for (const part of parts) hash.update(`${Buffer.byteLength(part)}:`).update(part)
  return hash.digest("hex").slice(0, 16)
}

function librarySuffix() {
  const suffix = { darwin: ".dylib", linux: ".so" }[process.platform]
  if (!suffix) throw new Error(`Native previews do not support ${process.platform}`)
  return suffix
}

// pkg-config escapes spaces inside a flag with a backslash.
function splitFlags(text) {
  return (text.match(/(?:\\.|[^\s\\])+/g) ?? []).map((flag) => flag.replace(/\\(.)/g, "$1"))
}

// Resolves with stdout. Failures carry the tool's full output, and warnings from a
// successful run go to stderr.
function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { ...options, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text))
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text))
    child.on("error", (error) => reject(new Error(`Could not run ${file}: ${error.message}`, { cause: error })))
    child.on("close", (code, signal) => {
      if (code === 0) {
        if (stderr) process.stderr.write(stderr)
        resolve(stdout)
      } else {
        const summary = `${basename(file)} ${args.join(" ")} failed (${signal ?? `exit ${code}`})`
        reject(new Error([summary, stderr.trim(), stdout.trim()].filter(Boolean).join("\n")))
      }
    })
  })
}
