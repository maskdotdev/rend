// Replay a recording through the SDL player, then ask it for the same bytes.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { tools } from "../../tools/lib/tools.mjs"
import { sessionHeader } from "../../tools/export/resolver.mjs"
import { tapeHeader } from "../../tools/pixels/tape.mjs"

export async function portable(dir, { sized, library, artwork, wasm }, game, bytes) {
  const project = await sized(game), lib = await library(project)
  writeFileSync(join(dir, "pixel_tape_format.h"), tapeHeader(project))
  writeFileSync(join(dir, "cartridge.h"), await sessionHeader(project))
  mkdirSync(join(dir, "game"))
  cpSync(await wasm(project, false, true), join(dir, "game/game.wasm"))
  writeFileSync(join(dir, "game/game.bin"), inflateSync(readFileSync(await artwork(project)).subarray(4)))
  const sdl = execFileSync("pkg-config", ["--libs", "--cflags", "sdl3"], { encoding: "utf8" }).trim().split(/\s+/)
  const gl = process.platform === "darwin" ? ["-DGL_SILENCE_DEPRECATION", "-framework", "OpenGL"] : ["-lGL"]
  const exe = join(dir, "Player")
  const env = { ...process.env, SDL_VIDEO_DRIVER: "dummy" }
  delete env.SDL_MAIN_CALLBACK_RATE // The fixture tests both SDL defaults and an explicit rate.
  for (const android of [false, true]) {
    const flags = android ? ["-DTEST_ANDROID_SURFACE"] : []
    execFileSync(tools("native")[0], ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", ...flags, "-DREND_PLAYER", "-DREND_SESSION",
      "-DREND_QUADS", "-DREND_PACKED", "-Iplatform/desktop", "-I", dir, "-I", lib, "tests/games/screen.c", "platform/desktop/quads.c",
      "platform/portable/native.c", join(lib, "game.a"), ...sdl, ...gl, "-lm", "-lpthread", "-ldl", "-o", exe])
    assert.deepEqual(execFileSync(exe, [], { cwd: android ? dir : undefined, env, input: bytes }), Buffer.from(bytes))
  }
  console.log("Portable player replayed the run and wrote the same recording")
}
