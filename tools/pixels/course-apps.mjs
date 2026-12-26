// Packs the course of devices.mjs into small apps for phones, without SDL, Gradle or an Xcode project.
import { execFileSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ndk, ndkTools } from "../lib/natives.mjs"
import { root } from "./build.mjs"

const from = join(root, "platform/course")
const run = (command, args, options) => execFileSync(command, args, { stdio: ["ignore", 2, 2], ...options })
const say = (command, args) => execFileSync(command, args, { encoding: "utf8" })

/** An Android application ID takes no hyphen and an iPhone's takes no underscore. */
export const appId = (name, apple) => "org.rend.course." + (apple ? name.replaceAll("_", "-") : name)

/** The scheme of the links that start a game's Android app. */
export const appLink = name => "rend-course-" + name.replaceAll("_", "-")

/** Fills `app`, the folder of an iPhone app, from the folder of its program. */
export function packIphone(app, dir, { name, title, simulator, signing }) {
  cpSync(dir, app, { recursive: true })
  const plist = join(app, "Info.plist")
  cpSync(join(from, "ios/Info.plist"), plist)
  for (const [key, value] of [["CFBundleIdentifier", appId(name, true)], ["CFBundleName", title], ["CFBundleDisplayName", title]]) run("plutil", ["-replace", key, "-string", value, plist])
  run("plutil", ["-replace", "CFBundleSupportedPlatforms", "-json", JSON.stringify([simulator ? "iPhoneSimulator" : "iPhoneOS"]), plist])
  if (simulator) run("codesign", ["--force", "--sign", "-", "--timestamp=none", app])
  else if (signing) {
    // The profile says what the app may do, and codesign wants to hear it again.
    cpSync(signing.profile, join(app, "embedded.mobileprovision"))
    const stage = mkdtempSync(app + "-")
    try {
      const profile = join(stage, "profile.plist"), rights = join(stage, "rights.plist")
      writeFileSync(profile, execFileSync("security", ["cms", "-D", "-i", signing.profile]))
      run("plutil", ["-extract", "Entitlements", "xml1", "-o", rights, profile])
      const team = say("plutil", ["-extract", "TeamIdentifier.0", "raw", profile]).trim()
      run("plutil", ["-replace", "application-identifier", "-string", `${team}.${appId(name, true)}`, rights])
      run("codesign", ["--force", "--sign", signing.identity, "--entitlements", rights, app])
    } finally { rmSync(stage, { recursive: true, force: true }) }
  }
}

const newest = (dir, pattern) => existsSync(dir) ? readdirSync(dir).map(name => name.match(pattern)?.[1]).filter(Boolean)
  .sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1) : undefined

/** The Android SDK that has the NDK, or the one the environment names. */
function androidTools(env = process.env) {
  const sdk = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join(homedir(), "Library/Android/sdk"), join(homedir(), "Android/Sdk"), join(ndk(), "../..")]
    .find(dir => dir && existsSync(join(dir, "platforms")))
  const platform = sdk && newest(join(sdk, "platforms"), /^android-(\d+(?:\.\d+)*)$/), tools = sdk && newest(join(sdk, "build-tools"), /^(\d+(?:\.\d+)*)$/)
  // Older tools cannot align libraries for 16 KB pages.
  if (!platform || !tools || parseInt(platform) < 35 || parseInt(tools) < 35) throw Error("No Android SDK with platform 35 and build-tools 35 or newer found. Set ANDROID_HOME.")
  const java = env.JAVA_HOME || "/Applications/Android Studio.app/Contents/jbr/Contents/Home"
  if (!existsSync(join(java, "bin/javac"))) throw Error(`No JDK in ${java}. Set JAVA_HOME.`)
  return { jar: join(sdk, "platforms", "android-" + platform, "android.jar"), tools: join(sdk, "build-tools", tools), java: join(java, "bin"),
    env: { ...env, JAVA_HOME: java, PATH: `${join(java, "bin")}:${env.PATH}` } }
}

/** The local test key of tools/export/android, made here when no export has made it yet. */
function testKey(java) {
  const keys = join(root, ".rend/export/keys"), key = join(keys, "android.keystore")
  if (existsSync(key)) return key
  mkdirSync(keys, { recursive: true })
  chmodSync(keys, 0o700)
  const stage = mkdtempSync(join(keys, "new."))
  try {
    run(join(java, "keytool"), ["-genkeypair", "-keystore", join(stage, "key"), "-storetype", "PKCS12", "-storepass", "android", "-alias", "rend",
      "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=Rend Local Export"])
    chmodSync(join(stage, "key"), 0o600)
    // Linking never overwrites. When two builds race, both go on with the first key.
    try { linkSync(join(stage, "key"), key) } catch (error) { if (error.code !== "EEXIST") throw error }
  } finally { rmSync(stage, { recursive: true, force: true }) }
  return key
}

/** Leaves `course.apk` in the folder `stage`, from the folder of its two libraries. */
export function packAndroid(stage, dir, { name, title }) {
  const { jar, tools, java, env } = androidTools(), tool = file => join(tools, file), work = join(stage, "work"), at = file => join(work, file)
  const options = { env }, libraries = "apk/lib/arm64-v8a"
  for (const folder of [libraries, "assets", "classes", "java", "res/values"]) mkdirSync(at(folder), { recursive: true })
  for (const [file, to] of [["course.exe", "libcourse.so"], ["libgame.so", "libgame.so"]]) {
    const loads = say(join(ndkTools(), "llvm-readelf"), ["-lW", join(dir, file)]).split("\n").filter(line => /^\s*LOAD\s/.test(line))
    if (!loads.length || !loads.every(line => /0x(4|10)000\s*$/.test(line))) throw Error(`${to} is not aligned for 16 KB pages. Use NDK 27 or newer.`)
    run(join(ndkTools(), "llvm-strip"), ["--strip-unneeded", "-o", at(`${libraries}/${to}`), join(dir, file)])
  }
  for (const file of ["course.bin", "art.bin"]) cpSync(join(dir, file), at("assets/" + file))
  const text = value => value.replace(/[&<]/g, c => `&#${c.charCodeAt()};`).replace(/['"\\@?]/g, "\\$&")
  writeFileSync(at("res/values/names.xml"), `<resources><string name="title">${text(title)}</string><string name="game">${name}</string><string name="link">${appLink(name)}</string></resources>\n`)
  run(tool("aapt2"), ["compile", "--dir", at("res"), "-o", at("res.zip")])
  // From 37 on, an app must ask a person before it may talk to a computer nearby. An app that targets 35 need not.
  run(tool("aapt2"), ["link", "-o", at("app.apk"), "-I", jar, "--manifest", join(from, "android/AndroidManifest.xml"), "-A", at("assets"), "--java", at("java"),
    "--rename-manifest-package", appId(name), "--version-code", "1", "--version-name", "1.0", "--min-sdk-version", "28", "--target-sdk-version", "35", at("res.zip")])
  run(join(java, "javac"), ["--release", "11", "-encoding", "UTF-8", "-Xlint:-options", "-classpath", jar, "-d", at("classes"), at("java/org/rend/course/R.java"), join(from, "android/CourseActivity.java")], options)
  run(join(java, "jar"), ["cf", at("classes.jar"), "-C", at("classes"), "org"], options)
  run(tool("d8"), ["--release", "--min-api", "28", "--lib", jar, "--output", at("apk"), at("classes.jar")], options)
  // Android maps uncompressed libraries straight from the package.
  run("zip", ["-q", "-9", "-X", "-D", "../app.apk", "classes.dex"], { cwd: at("apk") })
  run("zip", ["-q", "-0", "-X", "-D", "-r", "../app.apk", "lib"], { cwd: at("apk") })
  run(tool("zipalign"), ["-P", "16", "4", at("app.apk"), at("aligned.apk")])
  run(tool("apksigner"), ["sign", "--ks", testKey(java), "--ks-key-alias", "rend", "--ks-pass", "pass:android", "--v4-signing-enabled", "false",
    "--out", join(stage, "course.apk"), at("aligned.apk")], options)
  run(tool("zipalign"), ["-c", "-P", "16", "4", join(stage, "course.apk")])
  rmSync(work, { recursive: true })
}
