// Opens a game in its real players. Every command that shows a window or a page comes through here.
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, renameSync, rmSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { native, out, web } from "./build.mjs"

const mac = process.platform === "darwin"
export const defaultTarget = mac && process.arch === "arm64" ? "macos" : "web"

// A browser may tie the save to the page's address, so ordinary play keeps one as the source changes. A game with a
// patch that nobody applied gets its own.
function settle(project, page) {
  const stable = join(out(project), basename(page)), staged = `${stable}.${randomUUID()}`
  try {
    copyFileSync(page, staged)
    renameSync(staged, stable)
  } finally { rmSync(staged, { force: true }) }
  return stable
}

/**
 * Builds the players for "macos", "web" or "both", then opens them and returns what it opened.
 * Without options this is ordinary play with the player's save. The caller has already verified
 * `replay`, which holds the recording's file, its bytes and whether to go straight to practice.
 */
export async function launch(project, target, { seed, demo = false, replay } = {}) {
  if (demo && !project.demo) throw Error(`${project.title} has no demo`)
  const opened = {}
  if (target !== "web") opened.macos = await native(project, { rematch: replay?.rematch })
  if (target !== "macos") {
    const page = await web(project, { demo, tape: replay?.bytes, rematch: replay?.rematch, at: replay?.at })
    const url = pathToFileURL(demo || replay || project.edits || seed !== undefined ? page : settle(project, page))
    if (seed !== undefined) url.searchParams.set("seed", String(seed))
    opened.web = url.href
  }
  if (opened.macos) {
    execFileSync("open", ["-n", opened.macos, "--args", ...(demo ? ["--demo"] : []),
      ...(seed === undefined ? [] : ["--seed", String(seed)]),
      ...(replay ? [replay.rematch ? "--rematch" : "--replay", resolve(replay.file)] : []),
      ...(replay?.at === undefined ? [] : ["--at", String(replay.at)])])
  }
  if (opened.web) execFileSync(mac ? "open" : "xdg-open", [opened.web])
  return opened
}
