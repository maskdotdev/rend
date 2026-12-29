// The compilers that the hosts of ./rend devices need. natives.blood finds the same ones for a game itself.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))

/** The absolute start of every MinGW tool's name, such as /…/bin/x86_64-w64-mingw32. The first use downloads it. */
export function mingw(cpu = "x86_64") {
  return execFileSync("sh", ["-c", '. ./tools/lib/mingw.sh; rend_mingw_prefix "$1"', "sh", cpu],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] }).trim()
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
