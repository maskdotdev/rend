// Put the finished executable in a Mac app and a ZIP. The app needs nothing else from this checkout.
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

/** Check a request before anything is built. The app is signed ad hoc by default, which is enough on this Mac.
 *  REND_MAC_IDENTITY names a Developer ID for other Macs and REND_NOTARY_PROFILE the keychain profile that
 *  notarytool store-credentials made. */
export function appOptions(home, args) {
  if (process.platform !== "darwin") throw Error("The Mac app can only be built on a Mac.")
  const given = { "--version": "1", "--out": home }
  for (let i = 0; i < args.length; i += 2) {
    if (!Object.hasOwn(given, args[i]) || !args[i + 1]) throw Error("Use ./rend studio app [--version N] [--out DIR].")
    given[args[i]] = args[i + 1]
  }
  const version = given["--version"], out = resolve(given["--out"])
  if (!/^[1-9]\d{0,7}$/.test(version)) throw Error("--version must be from 1 to 99999999.")
  const { REND_MAC_IDENTITY: identity, REND_NOTARY_PROFILE: profile } = process.env
  if (profile && !identity) throw Error("Apple only checks apps with a Developer ID. Set REND_MAC_IDENTITY too.")
  return { version, out, identity, profile }
}

export function app(root, binary, { version, out, identity, profile }) {
  const run = (program, ...argv) => execFileSync(program, argv, { stdio: ["ignore", 2, 2] })
  const ask = (program, ...argv) => execFileSync(program, argv, { encoding: "utf8" }).trim()
  // The app goes to other Macs. Catch a library that only this one has.
  const foreign = ask("otool", "-L", binary).split("\n").slice(1).map(line => line.trim().split(" ")[0])
    .filter(path => !/^(\/usr\/lib|\/System\/Library)\//.test(path))
  if (foreign.length) throw Error("The executable needs libraries outside the system: " + foreign.join(", "))
  const minimum = ask("vtool", "-show-build", binary).match(/minos (\S+)/)?.[1]
  if (!minimum) throw Error("The executable does not say which macOS it needs.")

  mkdirSync(out, { recursive: true })
  const work = mkdtempSync(join(out, ".studio-app-"))
  try {
    const bundle = join(work, "Rend Studio.app"), contents = join(bundle, "Contents"), icons = join(work, "Studio.iconset")
    for (const folder of [icons, join(contents, "MacOS"), join(contents, "Resources")]) mkdirSync(folder, { recursive: true })
    writeFileSync(join(contents, "Info.plist"), readFileSync(join(root, "studio/macos.plist"), "utf8")
      .replaceAll("@VERSION@", version).replace("@MINIMUM@", minimum))
    run("plutil", "-lint", "-s", join(contents, "Info.plist"))
    run("xcrun", "swift", join(root, "studio/Icon.swift"), icons)
    run("iconutil", "--convert", "icns", "--output", join(contents, "Resources/Studio.icns"), icons)
    const program = join(contents, "MacOS/rend-studio")
    copyFileSync(binary, program)
    run("strip", "-x", program)
    run("codesign", "--force", "--options", "runtime", "--sign", identity || "-", identity ? "--timestamp" : "--timestamp=none", bundle)
    run("codesign", "--verify", "--strict", "--deep", bundle)

    const zip = join(work, "Rend-Studio-Mac.zip")
    const pack = () => run("ditto", "-c", "-k", "--keepParent", bundle, zip)
    pack()
    if (profile) {
      run("xcrun", "notarytool", "submit", zip, "--keychain-profile", profile, "--wait")
      run("xcrun", "stapler", "staple", bundle)
      run("spctl", "--assess", "--type", "execute", bundle)
      rmSync(zip)
      pack()
    }
    const done = ["Rend Studio.app", "Rend-Studio-Mac.zip"].map(name => {
      rmSync(join(out, name), { recursive: true, force: true })
      renameSync(join(work, name), join(out, name))
      return join(out, name)
    })
    console.error(!identity ? "Signed without a Developer ID, for this Mac. Set REND_MAC_IDENTITY to share the app."
      : !profile ? "Signed, but not checked by Apple. Other Macs refuse it until you set REND_NOTARY_PROFILE."
        : "Signed and checked by Apple.")
    return done
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
