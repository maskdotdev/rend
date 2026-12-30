// Opens a page in a browser that is already on this computer, away from the windows of the person who uses it.
import { execFile, execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { release, tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

const root = fileURLToPath(new URL("../../", import.meta.url)), exec = promisify(execFile)
export const wsl = process.platform === "linux" && /microsoft/i.test(release())
const windowsTools = { chrome: "Google/Chrome/Application/chrome.exe", edge: "Microsoft/Edge/Application/msedge.exe" }

/** Something is missing on this computer. That is no fault of the game. */
export class Skip extends Error {}

/** A folder for temporary files that Windows programs can read, as this side sees it. */
export function windowsFolder() {
  if (!wsl) return tmpdir()
  // cmd.exe needs a working directory that Windows has too.
  const told = execFileSync("/mnt/c/Windows/System32/cmd.exe", ["/c", "echo %TEMP%"], { cwd: "/mnt/c", encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  if (!/^[A-Za-z]:\\/.test(told)) throw Error("Windows named no folder for temporary files")
  return execFileSync("wslpath", ["-u", told], { encoding: "utf8" }).trim()
}

/** Returns open(url), which gives a function that closes the browser again. `kind` is chromium, firefox or webkit.
 *  `flags` go to the browser. */
export async function playwrightBrowser(kind, { context, flags = [] } = {}) {
  let found
  try { found = createRequire(import.meta.url).resolve("playwright", { paths: [join(root, ".rend/qa"), root] }) } catch { throw new Skip("Playwright is not in .rend/qa") }
  const { default: playwright } = await import(pathToFileURL(found).href)
  if (!existsSync(playwright[kind].executablePath())) throw new Skip(`Playwright has not installed ${kind}`)
  return async url => {
    const browser = await playwright[kind].launch({ args: flags }), close = () => browser.close()
    try { await (await browser.newPage(context)).goto(url) } catch (error) { await close(); throw error }
    return close
  }
}

/** The same for an installed `chrome` or `edge`. `flags` go to the browser. With `window` a person can see it, and it
 *  follows a display. */
export function installedBrowser(kind, flags = ["--disable-gpu"], { window = false } = {}) {
  const places = wsl ? ["/mnt/c/Program Files", "/mnt/c/Program Files (x86)"].map(dir => join(dir, windowsTools[kind]))
    : process.platform === "darwin" ? [{ chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", edge: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" }[kind]]
      : (process.env.PATH ?? "").split(":").flatMap(dir => (kind === "chrome" ? ["google-chrome", "google-chrome-stable"] : ["microsoft-edge"]).map(name => join(dir, name)))
  const command = places.find(existsSync)
  if (!command) throw new Skip(`${kind} is not installed`)
  return async url => {
    // A profile of its own keeps this away from the windows of the person at this computer.
    const profile = mkdtempSync(join(windowsFolder(), "rend-browser-"))
    const named = wsl ? execFileSync("wslpath", ["-w", profile], { encoding: "utf8" }).trim() : profile
    const child = spawn(command, [...window ? [] : ["--headless=new"], ...flags, "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + named, url], { stdio: "ignore", cwd: wsl ? "/mnt/c" : undefined })
    return async () => {
      child.kill()
      // From WSL that ends only the link to the browser. Its processes on Windows all name this profile.
      if (wsl) await exec("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", ["-NoProfile", "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='${basename(command)}'" | Where-Object { $_.CommandLine -like '*${basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { cwd: "/mnt/c" })
      if (child.exitCode === null && child.signalCode === null) await once(child, "exit")
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    }
  }
}
