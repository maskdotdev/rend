// The devices that Blood compiles a game to machine code for, besides the computer that runs the compiler. Each entry
// names the compiler's target, the kind of library it can write there and what the build needs from outside.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const here = { "linux-x64": "linux", "linux-arm64": "linux", "darwin-arm64": "macos" }[`${process.platform}-${process.arch}`]

export const natives = {
  "windows-x64": { triple: "x86_64-pc-windows-msvc", emit: "cdylib", file: "game.dll", env: windows },
  "android-arm64": { triple: "aarch64-unknown-linux-android28", emit: "cdylib", file: "libgame.so", env: android },
  "ios-arm64": { triple: "ios-arm64", emit: "staticlib", file: "game.a", env: () => ({}) },
  "ios-simulator-arm64": { triple: "ios-sim-arm64", emit: "staticlib", file: "game.a", env: () => ({}) },
}

/** The name of this computer's own target, which needs no entry above. */
export const own = here && `${here}-${process.arch}`

/** The absolute start of every MinGW tool's name, such as /…/bin/x86_64-w64-mingw32. The first use downloads it. */
export function mingw(cpu = "x86_64") {
  return execFileSync("sh", ["-c", '. ./tools/lib/mingw.sh; rend_mingw_prefix "$1"', "sh", cpu],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] }).trim()
}

// Blood links Windows libraries as Visual Studio would, by these names. They all come from the pinned MinGW here, so any
// computer can build them and the result needs nothing that Windows does not have.
const startup = `int __stdcall DllMainCRTStartup(void *, unsigned long, void *);
int __stdcall _DllMainCRTStartup(void *a, unsigned long b, void *c) { return DllMainCRTStartup(a, b, c); }
int _fltused = 0x9875;
void *__CTOR_LIST__[2] = {(void *)-1, 0}, *__DTOR_LIST__[2] = {(void *)-1, 0};
`

export function windows(cpu = "x86_64") {
  // ARM64 compiler-rt already exports __chkstk by the MSVC name.
  const start = startup + (cpu === "x86_64" ? '__asm__(".globl __chkstk\\n__chkstk: jmp ___chkstk_ms");\n' : "")
  const prefix = mingw(cpu), home = join(prefix, "../.."), version = execFileSync(prefix + "-clang", ["--version"], { encoding: "utf8" })
  const to = join(root, ".rend/windows/blood-" + createHash("sha256").update([home, cpu, version, start].join("\0")).digest("hex").slice(0, 16))
  if (!existsSync(to)) {
    const lib = join(home, cpu + "-w64-mingw32/lib"), clang = join(home, "lib/clang")
    const builtins = join(clang, readdirSync(clang)[0], "lib/windows/libclang_rt.builtins-" + cpu + ".a")
    mkdirSync(join(root, ".rend/windows"), { recursive: true })
    const stage = mkdtempSync(join(root, ".rend/windows/stage."))
    try {
      const archive = (name, lines) => execFileSync(join(home, "bin/llvm-ar"), ["-M"],
        { input: [`create ${join(stage, name)}.lib`, ...lines, "save", "end", ""].join("\n"), stdio: ["pipe", 2, 2] })
      for (const name of ["kernel32", "synchronization", "bcrypt", "ws2_32", "ucrt"]) copyFileSync(join(lib, `lib${name}.a`), join(stage, name + ".lib"))
      for (const name of ["legacy_stdio_definitions", "vcruntime", "oldnames"]) archive(name, [])
      writeFileSync(join(stage, "start.c"), start)
      execFileSync(prefix + "-clang", ["-O2", "-c", join(stage, "start.c"), "-o", join(stage, "start.o")], { stdio: ["ignore", 2, 2] })
      archive("msvcrt", [`addmod ${join(stage, "start.o")}`, `addmod ${join(lib, "dllcrt2.o")}`,
        ...["mingw32", "mingwex", "ucrt"].map(name => `addlib ${join(lib, `lib${name}.a`)}`), `addlib ${builtins}`])
      mkdirSync(join(stage, "bin"))
      symlinkSync(join(home, "bin/lld-link"), join(stage, "bin/lld-link"))
      try { renameSync(stage, to) } catch (error) { if (!existsSync(to)) throw error }
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  // The clang of a Mac brings no linker for Windows. Any other one finds its own first.
  return { LIB: to, PATH: `${process.env.PATH}:${join(to, "bin")}` }
}

/** The newest stable Android NDK on this computer. */
export function ndk(env = process.env) {
  const newest = (dir, pattern) => existsSync(dir) ? readdirSync(dir).filter(name => pattern.test(name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1) : undefined
  const named = env.ANDROID_NDK_HOME || env.ANDROID_NDK_ROOT
  if (named) return named
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, `${env.HOME}/Library/Android/sdk`, `${env.HOME}/Android/Sdk`,
    "/opt/homebrew/share/android-commandlinetools", "/usr/local/share/android-commandlinetools"]) {
    const version = sdk && newest(join(sdk, "ndk"), /^\d+(\.\d+)*$/)
    if (version) return join(sdk, "ndk", version)
  }
  throw Error("No Android NDK found. Install one with Android Studio, or set ANDROID_NDK_HOME.")
}

/** The folder of the NDK's compilers. */
export function ndkTools() {
  const prebuilt = join(ndk(), "toolchains/llvm/prebuilt"), host = existsSync(prebuilt) && readdirSync(prebuilt)[0]
  if (!host) throw Error(`${ndk()} has no compilers`)
  return join(prebuilt, host, "bin")
}

function android() { return { ANDROID_NDK_HOME: ndk() } }
