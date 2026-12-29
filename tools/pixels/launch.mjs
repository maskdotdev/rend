// Opens the players of ./rend siege and ./rend riftfall. launch.blood does it, as for ./rend run and ./rend replay.
import { resolve } from "node:path"
import { building } from "../export/resolver.mjs"

export const defaultTarget = process.platform === "darwin" && process.arch === "arm64" ? "macos" : "web"

/**
 * Builds the players for "macos", "web" or "both", then opens them and returns what it opened.
 * Without options this is ordinary play with the player's save. The caller has already verified
 * `replay`, which holds the recording's file, its bytes and whether to go straight to practice.
 */
export const launch = async (project, target, { seed, demo = false, replay } = {}) => JSON.parse(await building("open", [], {
  project, target, seed, demo,
  ...(replay && { replay: { file: resolve(replay.file), tape: Buffer.from(replay.bytes).toString("base64"), rematch: replay.rematch, at: replay.at } }),
}))
