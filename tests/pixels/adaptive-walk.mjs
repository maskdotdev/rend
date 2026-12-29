// Resolve a real manifest so the compiler and the presenter see the same
// capabilities. Leave the ordinary Walk game and its artwork untouched.
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { root } from "../../tools/pixels/build.mjs"

export function adaptiveWalk(t) {
  mkdirSync(join(root,".rend/qa"),{recursive:true})
  const dir = mkdtempSync(join(root,".rend/qa/adaptive-")), home = join(dir,"walk")
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  cpSync(join(root,"tests/games/walk"),home,{recursive:true})
  // These private game helpers collided with renderer internals when the
  // presenter was injected into the game instead of its own package.
  appendFileSync(join(home,"src/walk.blood"),`
priv fn successor(place: u32) -> u32 { place+1 }
priv fn opening_edge(place: u32) -> u32 { place+1 }
`)
  const manifest = join(home,"export.json"), config = JSON.parse(readFileSync(manifest))
  Object.assign(config.pictures,{blocks:true,bake:true,mipFirst:true,residencyMiB:8})
  writeFileSync(manifest,JSON.stringify(config))
  return { dir, project:readGame(home) }
}
